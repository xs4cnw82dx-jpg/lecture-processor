"""Authenticated course and team views for the Academy."""
from datetime import date

from flask import Blueprint, jsonify, render_template, request
from google.api_core.exceptions import GoogleAPICallError

from lecture_processor.domains.elearning import model
from lecture_processor.runtime.container import get_runtime
from lecture_processor.services import elearning_service as studio

collaboration = Blueprint('academy_collaboration', __name__, url_prefix='/api/academy')


@collaboration.errorhandler(model.ElearningError)
def rejected(error):
    return jsonify(error=str(error)), error.status


@collaboration.errorhandler(GoogleAPICallError)
def unavailable(_error):
    return jsonify(error='De gegevens zijn tijdelijk niet beschikbaar.'), 503


@collaboration.get('/courses/<expedition_id>/workspace')
def workspace(expedition_id):
    runtime = get_runtime()
    _, course, role, _, target = studio.access(runtime, expedition_id, required='translate')
    user = studio.identity(runtime)
    language = target or ('nl' if course.get('defaultLanguage') == 'de' else 'de')
    rows = model.extract_translation_rows(course, course.get('defaultLanguage', 'nl'), language, canonical_source=True)
    stations = []
    for station in course.get('modules') or []:
        steps = station.get('steps') or []
        stations.append({'id': station['id'], 'title': station.get('title', {}), 'steps': len(steps),
                         'firstStepId': steps[0]['id'] if steps else ''})
    overview = {'title': course.get('title', ''), 'role': role, 'modules': stations,
                'updated_at': course.get('updated_at'), 'defaultLanguage': course.get('defaultLanguage', 'nl')}
    if role != 'translate':
        share = course.get('share') or {}
        overview['share'] = {'enabled': bool(share.get('enabled')), 'collectResponses': model.collects_responses(share)}
        overview['hasPublished'] = bool(share.get('enabled') or course.get('publicRevisionWeeks'))
    translations = [{'key': row['key'], 'source': row['source'] or row['nl'], 'target': row['target'],
                     'status': row['status']} for row in rows]
    return jsonify(
        course=overview, coverage=model.compute_language_coverage(course, canonical_source=True), cover=model.course_cover(course),
        target=language, dueDate=(course.get('_translationDates') or {}).get(language), translations=translations,
        canCreate=bool(user and studio._can_author(runtime, user)),
        studioAdmin=bool(user and studio._is_studio_admin(runtime, user)),
        html=render_template('academy/course_controls.html', role=role, expedition_id=expedition_id),
    )


@collaboration.post('/courses/<expedition_id>/translation-date')
def set_translation_date(expedition_id):
    runtime = get_runtime()
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise model.ElearningError('Choose a valid date.', 400)
    value, language = body.get('date'), body.get('language')
    if value is not None:
        try:
            if date.fromisoformat(value).isoformat() != value:
                raise ValueError
        except (TypeError, ValueError):
            raise model.ElearningError('Choose a valid date.', 400) from None

    def save(unit):
        _, course, _, _, _ = studio.access(runtime, expedition_id, required='owner', unit=unit,
                                            course_fields={'_translationDates', 'defaultLanguage'})
        if language != ('nl' if course.get('defaultLanguage') == 'de' else 'de'):
            raise model.ElearningError('Invalid target language.', 400)
        dates = dict(course.get('_translationDates') or {})
        if value is None:
            dates.pop(language, None)
        else:
            dates[language] = value
        unit.update_fields(studio._exp_path(expedition_id), {'_translationDates': dates})

    studio._store(runtime).atomic(save)
    return jsonify(dueDate=value)


@collaboration.post('/courses/<expedition_id>/title')
def rename_course(expedition_id):
    runtime = get_runtime()
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise model.ElearningError('Geef een geldige titel op.', 400)
    raw = str(body.get('title') or '').strip()
    if not raw or len(raw) > 200:
        raise model.ElearningError('Geef een titel op van 1 tot 200 tekens.', 400)

    def save(unit):
        _, course, _, _, _ = studio.access(
            runtime, expedition_id, required='edit', unit=unit,
            course_fields={'title', 'defaultLanguage', 'startPage'},
        )
        lang = model.normalize_lang(course.get('defaultLanguage', 'nl'))
        start_page = dict(course.get('startPage') or {})
        sp_title = dict(start_page.get('title') or {})
        sp_title[lang] = raw
        start_page['title'] = sp_title
        unit.update_fields(
            studio._exp_path(expedition_id),
            {'title': raw, 'startPage': start_page, 'updated_at': studio.now()},
        )

    studio._store(runtime).atomic(save)
    return jsonify(title=raw)


@collaboration.post('/courses/<expedition_id>/cover')
def update_course_cover(expedition_id):
    runtime = get_runtime()
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise model.ElearningError('Kies een geldige afbeelding.', 400)
    cover_ref = model.safe_media_ref(body.get('cover'))
    if cover_ref['kind'] not in ('xped', 'asset', 'none'):
        raise model.ElearningError('Kies een geldige afbeelding.', 400)

    def save(unit):
        _, course, _, _, _ = studio.access(
            runtime, expedition_id, required='edit', unit=unit,
            course_fields={'defaultLanguage', 'startPage'},
        )
        lang = model.normalize_lang(course.get('defaultLanguage', 'nl'))
        start_page = dict(course.get('startPage') or {})
        start_page['heroMedia'] = cover_ref
        overrides = dict(start_page.get('heroMediaOverrides') or {})
        overrides.pop(lang, None)
        if overrides:
            start_page['heroMediaOverrides'] = overrides
        else:
            start_page.pop('heroMediaOverrides', None)
        unit.update_fields(
            studio._exp_path(expedition_id),
            {'startPage': start_page, 'updated_at': studio.now()},
        )

    studio._store(runtime).atomic(save)
    return jsonify(cover=cover_ref)


@collaboration.get('/team')
def team():
    runtime = get_runtime()
    admin = studio._require_studio_admin(runtime)
    db = studio._store(runtime)
    admin_email = studio._verified_member_email(admin)
    people = {admin_email: {'email': admin_email, 'author': True, 'admin': True, 'courses': []}}
    for invite in db.list('academy_authors', limit=None, fields=['email']):
        email = invite.get('email')
        if email and email != admin_email:
            people[email] = {'email': email, 'author': True, 'courses': []}
    courses = []
    for course in db.stream('elearning_expeditions', 'owner_uid', admin['uid'], limit=None,
                            fields=['id', 'title', 'members', 'deleted', 'copying']):
        if course.get('deleted') or course.get('copying'):
            continue
        item = {'id': course.get('id') or course['_id'], 'title': course.get('title', '')}
        courses.append(item)
        people[admin_email]['courses'].append({**item, 'role': 'owner'})
        for email, role in (course.get('members') or {}).items():
            if email == admin_email or role not in ('edit', 'translate'):
                continue
            person = people.setdefault(email, {'email': email, 'courses': []})
            person['courses'].append({**item, 'role': role})
    profiles = runtime.academy_team_profiles(list(people))
    for email, person in people.items():
        person.update((profiles or {}).get(email, {}))
    return jsonify(people=list(people.values()), courses=courses, profilesAvailable=profiles is not None, html=render_template('academy/team_controls.html'))


@collaboration.post('/team/invitations')
def invite():
    runtime = get_runtime()
    admin = studio._require_studio_admin(runtime)
    request.max_content_length = 12000
    data = studio.payload()
    email = model.safe_email(data.get('email'))
    role = data.get('role')
    if email == studio._verified_member_email(admin) or role not in ('author', 'edit', 'translate'):
        raise model.ElearningError('Kies een geldig e-mailadres en een rol.', 400)
    ids = data.get('courses', [])
    if not isinstance(ids, list) or len(ids) > 100 or (role != 'author' and not ids):
        raise model.ElearningError('Kies ten minste één en maximaal 100 expedities voor deze rol.', 400)
    course_ids = list(dict.fromkeys(model.identifier(value, 'expedition id') for value in ids))

    def apply(unit):
        # Firestore transactions read and validate every course before writing any invitation.
        selected = []
        for course_id in course_ids:
            _, course, _, _, _ = studio.access(
                runtime, course_id, required='owner', unit=unit, course_fields=('_memberUndo',),
            )
            members = dict(course.get('members') or {})
            if len(members) >= 20 and email not in members:
                raise model.ElearningError('Een expeditie heeft al 20 teamleden.', 409)
            members[email] = 'translate' if role == 'translate' else 'edit'
            changes = {'members': members, 'member_emails': sorted(members), 'updated_at': studio.now()}
            remove = ()
            if '_memberUndo' in course:
                studio._take_member_undo(course, email)
                if '_memberUndo' in course:
                    changes['_memberUndo'] = course['_memberUndo']
                else:
                    remove = ('_memberUndo',)
            selected.append((studio._exp_path(course_id), changes, remove))
        studio._allow_invitation(runtime, unit, email)
        if role == 'author':
            unit.put(studio._author_key(email), {'email': email})
        for path, changes, remove in selected:
            unit.update_fields(path, changes, remove=remove)
    studio._store(runtime).atomic(apply)
    return jsonify(ok=True), 201
