"""Authenticated course and team views for the Academy."""
from copy import deepcopy
from datetime import date
import json
from pathlib import Path

from flask import Blueprint, current_app, jsonify, render_template, request
from google.api_core.exceptions import GoogleAPICallError

from lecture_processor.blueprints.elearning import storage_error_response
from lecture_processor.domains.elearning import model, reporting
from lecture_processor.runtime.container import get_runtime
from lecture_processor.services import academy_editor_updates, academy_trash, academy_versions, elearning_live, elearning_service as studio, elearning_storage

collaboration = Blueprint('academy_collaboration', __name__, url_prefix='/api/academy')
# Every response of the Academy may start the hourly look for courses whose time in the trash is over.
collaboration.after_app_request(academy_trash.sweep_after)


@collaboration.errorhandler(model.ElearningError)
def rejected(error):
    return jsonify(error=str(error)), error.status


@collaboration.errorhandler(GoogleAPICallError)
def unavailable(error):
    response = storage_error_response(error)
    if response[1] == 503:
        return jsonify(error='De gegevens zijn tijdelijk niet beschikbaar.'), 503
    return response


@collaboration.get('/starters/<starter_key>')
def starter_template(starter_key):
    runtime = get_runtime()
    user = studio.identity(runtime, required=True)
    if not studio._can_author(runtime, user):
        raise model.ElearningError('An author invitation is required for this action.', 403)
    if starter_key not in ('wij-teams-live', 'bedrijven-fysiek'):
        raise model.ElearningError('Starter template not found.', 404)
    starter_path = Path(current_app.root_path, 'templates', 'xped_starters', f'{starter_key}.json')
    if not starter_path.is_file():
        raise model.ElearningError('Starter template not found.', 404)
    raw = json.loads(starter_path.read_text(encoding='utf-8'))
    return jsonify(expedition=model.normalize_expedition_payload(raw, academy=True))


def _scale_template(data):
    """Only copy endpoint texts and the range, never a question, its answers or its course ID."""
    name = data.get('name')
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
        raise model.ElearningError('Enter a name of 1 to 80 characters.', 400)
    if (type(data.get('max')) is not int or data['max'] not in (3, 5, 10)
            or type(data.get('min')) is not int or data['min'] != 0):
        raise model.ElearningError('Choose a valid range.', 400)
    preset = {'name': model.safe_text(name.strip(), 80), 'min': 0, 'max': data['max']}
    for key in ('minLabel', 'maxLabel'):
        values = data.get(key)
        if not isinstance(values, dict):
            raise model.ElearningError('Enter the endpoint labels.', 400)
        preset[key] = {}
        for language in ('nl', 'de'):
            value = values.get(language, '')
            if not isinstance(value, str) or len(value) > 200:
                raise model.ElearningError('Use at most 200 characters for a label.', 400)
            preset[key][language] = model.safe_text(value.strip(), 200)
    return preset


@collaboration.route('/courses/<expedition_id>/scale-presets', methods=('GET', 'POST'))
@collaboration.route('/courses/<expedition_id>/scale-presets/<preset_id>', methods=('PUT', 'DELETE'))
def scale_presets(expedition_id, preset_id=None):
    runtime = get_runtime()
    user = studio.identity(runtime, required=True)
    # An editor may work on courses owned by different people. Presets always belong to the editor.
    path = f"academy_users/{user['uid']}/meta/scale-presets"
    reading = request.method in ('GET', 'HEAD')
    body = {} if reading else studio.payload()
    preset = _scale_template(body) if request.method in ('POST', 'PUT') else None
    new_id = model.new_id('scale') if request.method == 'POST' else None

    def apply(unit):
        studio.access(runtime, expedition_id, required='edit', unit=unit, course_fields=())
        items = list((unit.get(path) or {}).get('presets') or [])
        if reading:
            return items
        if preset_id:
            item = next((p for p in items if p['id'] == preset_id), None)
            if not item:
                raise model.ElearningError('This preset is no longer available.', 404)
            if type(body.get('revision')) is not int or item['revision'] != body['revision']:
                raise model.ElearningError('This preset has changed.', 409)
            if request.method == 'DELETE':
                items.remove(item)
            else:
                item.update(preset, revision=item['revision'] + 1)
        else:
            if len(items) >= 100:
                raise model.ElearningError('You can save up to 100 presets.', 422)
            items.append(dict(preset, id=new_id, revision=1))
        if len({item['name'].casefold() for item in items}) != len(items):
            raise model.ElearningError('This name is in use.', 400)
        unit.put(path, {'presets': items})
        return items

    items = studio._store(runtime).atomic(apply)
    response = jsonify(presets=sorted(items, key=lambda p: p['name'].casefold()))
    response.cache_control.no_store = True
    return response, 201 if new_id else 200


@collaboration.get('/courses/<expedition_id>/workspace')
def workspace(expedition_id):
    runtime = get_runtime()
    db, course, role, who, target = studio.access(runtime, expedition_id, required='translate')
    user = studio.identity(runtime)
    language = target or ('nl' if course.get('defaultLanguage') == 'de' else 'de')
    rows = model.extract_translation_rows(course, course.get('defaultLanguage', 'nl'), language, canonical_source=True)
    stations = []
    for station in course.get('modules') or []:
        steps = station.get('steps') or []
        stations.append({'id': station['id'], 'title': station.get('title', {}), 'steps': len(steps),
                         'firstStepId': steps[0]['id'] if steps else ''})
    overview = {'title': course.get('title', ''), 'role': role, 'modules': stations,
                'updated_at': course.get('updated_at'), 'defaultLanguage': course.get('defaultLanguage', 'nl'),
                'deliveryMode': course.get('deliveryMode', 'elearning'), 'archived': bool(course.get('archivedAt'))}
    if role != 'translate':
        share = course.get('share') or {}
        overview['share'] = {'enabled': bool(share.get('enabled')), 'collectResponses': model.collects_responses(share)}
        overview['hasPublished'] = bool(share.get('enabled') or course.get('publicRevisionWeeks'))
    # A cleared original is meaningful. Dutch may be the previous translation.
    contexts = {}
    takeaway = (course.get('startPage') or {}).get('takeaway') or {}
    for kind in ('points', 'help'):
        for index, item in enumerate(takeaway.get(kind, []), 1):
            for field in ('label', 'detail'):
                contexts[f"startPage.takeaway.{item['id']}.{field}"] = {'cardKind': kind, 'number': index}
    for station in course.get('modules') or []:
        for step in station.get('steps') or []:
            for block in step.get('blocks') or []:
                for question in block.get('data', {}).get('followUps', []):
                    key = f"mod.{station['id']}.stp.{step['id']}.blk.{block['id']}.followUps.{question['id']}.label"
                    contexts[key] = {'actionId': question.get('actionId', '')}
    translations = [{'key': row['key'], 'source': row['source'], 'target': row['target'],
                     'status': row['status'], **contexts.get(row['key'], {}),
                     **({'notes': True} if row.get('notes') else {})} for row in rows]
    extra = {}
    if role in ('owner', 'edit'):
        # Use the same participant-facing release checks as the projector and phones.
        overview['presentableLanguages'] = elearning_live._audience_course(course)['enabledLanguages']
        # The hero shows a running presentation in its first paint, so no button moves after it.
        try:
            extra['live'] = elearning_live.live_status(db, expedition_id, who['id'])
        except (model.ElearningError, GoogleAPICallError):
            pass  # The page asks for it by itself.
    return jsonify(
        **extra,
        # The translation tab counts its language also before it is switched on, as the translator view does.
        course=overview, coverage=studio._coverage(course, extra_languages=(language,)),
        cover=model.course_cover(course),
        target=language, dueDate=(course.get('_translationDates') or {}).get(language), translations=translations,
        # The owner role already proved the author invitation inside access().
        canCreate=bool(user and (role == 'owner' or studio._can_author(runtime, user))),
        studioAdmin=bool(user and studio._is_studio_admin(runtime, user)),
        html=render_template('academy/course_controls.html', role=role, expedition_id=expedition_id,
                             undescribed=model.steps_without_descriptions(course)),
    )


def _signed_in_body():
    """Check who is asking before reading what they sent: a JSON object, or None for anything else."""
    studio.identity(get_runtime(), required=True)
    body = studio.request_json()
    return body if isinstance(body, dict) else None


@collaboration.post('/courses/<expedition_id>/translation-date')
def set_translation_date(expedition_id):
    runtime = get_runtime()
    body = _signed_in_body()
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


def _quick_edit(expedition_id, build_changes, *, cover_asset=None, extra_fields=()):
    runtime = get_runtime()

    def save(unit):
        fields = {'title', 'localizedTitle', 'defaultLanguage', 'enabledLanguages', 'startPage', 'revision', 'lease',
                  'share', 'publicRevisionWeeks', '_summary', *academy_versions.DUE_FIELDS}
        fields.update(extra_fields)
        _, course, _, _, _ = studio.access(
            runtime, expedition_id, required='edit', unit=unit,
            course_fields=fields,
        )
        changes = build_changes(course)
        if not changes:
            return
        ts = studio.now()
        if (course.get('lease') or {}).get('expires_at', 0) > ts:
            raise model.ElearningError('Another collaborator is currently editing.', 409)
        # Keep the previous edited hour’s last autosave. Read the course before any write.
        before = unit.get(studio._exp_path(expedition_id)) if academy_versions.version_due(course, ts) else course
        if cover_asset:
            elearning_storage.attach_media(unit, expedition_id, [cover_asset], required_kind='image')
        changes.update(updated_at=ts, revision=course.get('revision', 1) + 1)
        if (course.get('share') or {}).get('enabled'):
            revised = {**course, **changes}
            reporting.record_public_revision(revised, ts)
            changes['publicRevisionWeeks'] = revised['publicRevisionWeeks']
        # Keep the library's stored card current; otherwise the new revision retires it.
        summary = studio.quick_edit_summary(course, changes)
        if summary is not None:
            changes['_summary'] = summary
        academy_versions.keep(unit, expedition_id, before, changes, changed=True)
        unit.update_fields(studio._exp_path(expedition_id), changes)
        return True

    if studio._store(runtime).atomic(save):
        academy_editor_updates.changed(expedition_id)


_AVATAR_TONES = ('mint', 'blue', 'amber', 'coral', 'navy')


def _profile_key(email):
    return studio.academy_member_profile_key(email)


def _team_membership_updates(runtime, unit, admin, email, selected=(), member_role=None):
    """Prepare the admin's membership changes before the first transaction write."""
    studio.check_academy_account_in_transaction(unit, admin['uid'])
    # The owner's query also includes trashed courses and courses with only a pending undo.
    # Only revocation may use these rows. Every requested grant checks normal owner access.
    courses = {
        row['_id']: row for row in unit.list('elearning_expeditions', 'owner_uid', admin['uid'], limit=None,
                                            fields=['members', '_memberUndo', 'deleted', 'copying'])
        if not row.get('deleted') and not row.get('copying')
    }
    for cid in selected:
        _, course, _, _, _ = studio.access(runtime, cid, required='owner', unit=unit, course_fields=('_memberUndo',))
        courses[cid] = course

    writes = []
    selected_ids = set(selected)
    for cid, course in courses.items():
        members = dict(course.get('members') or {})
        if cid in selected_ids:
            if email not in members and len(members) >= 20:
                raise model.ElearningError('Een expeditie heeft al 20 teamleden.', 409)
            members[email] = member_role
        else:
            members.pop(email, None)

        old_undo = course.get('_memberUndo')
        cancelled = studio._take_member_undo(course, email) if old_undo else None
        if members == (course.get('members') or {}) and not cancelled:
            continue
        changes = {'members': members, 'member_emails': sorted(members), 'updated_at': studio.now()}
        remove = ()
        if old_undo and old_undo != course.get('_memberUndo'):
            if '_memberUndo' in course:
                changes['_memberUndo'] = course['_memberUndo']
            else:
                remove = ('_memberUndo',)
        writes.append((studio._exp_path(cid), changes, remove))
    return writes


@collaboration.route('/courses/<expedition_id>/trash', methods=('GET', 'POST', 'DELETE'))
def course_trash(expedition_id):
    runtime = get_runtime()
    if request.method == 'GET':
        return jsonify(academy_trash.contents(runtime, expedition_id))
    if request.method == 'POST':
        academy_trash.move_to_trash(runtime, expedition_id)
    else:
        academy_trash.restore(runtime, expedition_id)
    return jsonify(ok=True)


@collaboration.post('/courses/<expedition_id>/archive')
def archive_course(expedition_id):
    """An archived course leaves the active list. Its link, content and results keep working."""
    runtime = get_runtime()
    body = _signed_in_body() or {}
    if type(body.get('archived')) is not bool:
        raise model.ElearningError('Choose a valid setting.', 400)

    def save(unit):
        studio.access(runtime, expedition_id, required='owner', unit=unit, course_fields={'archivedAt'})
        if body['archived']:
            unit.update_fields(studio._exp_path(expedition_id), {'archivedAt': studio.now()})
        else:
            unit.update_fields(studio._exp_path(expedition_id), {}, remove=('archivedAt',))

    studio._store(runtime).atomic(save)
    return jsonify(archived=body['archived'])


@collaboration.post('/courses/<expedition_id>/kind')
def set_course_kind(expedition_id):
    """Whether people follow a course on their own, live with a group, or both."""
    kind = (_signed_in_body() or {}).get('deliveryMode')
    if kind not in model.VALID_DELIVERY_MODES:
        raise model.ElearningError('Choose a valid setting.', 400)
    _quick_edit(expedition_id, lambda course: None if course.get('deliveryMode', 'elearning') == kind else {'deliveryMode': kind}, extra_fields=('deliveryMode',))
    return jsonify(deliveryMode=kind)


@collaboration.post('/courses/<expedition_id>/title')
def rename_course(expedition_id):
    body = _signed_in_body()
    if not isinstance(body, dict) or not isinstance(body.get('title'), str):
        raise model.ElearningError('Geef een geldige titel op.', 400)
    title = body['title'].strip()
    if not title or len(title) > 200:
        raise model.ElearningError('Geef een titel op van 1 tot 200 tekens.', 400)

    def changes(course):
        if course.get('title') == title:
            return {}
        if 'previousTitle' in body and body['previousTitle'] != course.get('title'):
            raise model.ElearningError('A newer version was saved by a collaborator. Reload before saving.', 409)
        lang = model.normalize_lang(course.get('defaultLanguage'))
        localized = deepcopy(course.get('localizedTitle') or {})
        model.set_localized_text(localized, lang, title, source_lang=lang)
        changed = {'title': title, 'localizedTitle': localized}
        start = course.get('startPage') or {}
        heading = deepcopy(start.get('title'))
        if isinstance(heading, str):
            heading = {lang: heading}
        # The editor can give the learner's welcome page a separate heading.
        if isinstance(heading, dict) and heading.get(lang) == course.get('title'):
            model.set_localized_text(heading, lang, title, source_lang=lang)
            changed['startPage'] = {**start, 'title': heading}
        return changed

    _quick_edit(expedition_id, changes)
    return jsonify(title=title)


@collaboration.post('/courses/<expedition_id>/cover')
def update_course_cover(expedition_id):
    body = _signed_in_body()
    raw = body.get('cover') if isinstance(body, dict) else None
    cover = model.safe_media_ref(raw)
    if not isinstance(raw, dict) or raw.get('kind') != cover['kind']:
        raise model.ElearningError('Kies een geldige afbeelding.', 400)
    if cover['kind'] == 'xped':
        image = Path(current_app.static_folder, cover['staticPath'].removeprefix('/static/'))
        if not image.is_file():
            raise model.ElearningError('Kies een geldige afbeelding.', 400)

    def changes(course):
        current = model.course_cover(course)
        if current == cover:
            return {}
        if 'previousCover' in body and model.safe_media_ref(body['previousCover']) != current:
            raise model.ElearningError('A newer version was saved by a collaborator. Reload before saving.', 409)
        start = deepcopy(course.get('startPage') or {})
        start['heroMedia'] = cover
        lang = model.normalize_lang(course.get('defaultLanguage'))
        overrides = start.get('heroMediaOverrides') or {}
        overrides.pop(lang, None)
        if not overrides:
            start.pop('heroMediaOverrides', None)
        return {'startPage': start}

    _quick_edit(expedition_id, changes, cover_asset=cover.get('assetId'))
    return jsonify(cover=cover)


@collaboration.post('/courses/<expedition_id>/stations/<module_id>/estimate')
@collaboration.post('/courses/<expedition_id>/stations/<module_id>/steps/<step_id>/estimate')
def update_estimate(expedition_id, module_id, step_id=None):
    body = _signed_in_body() or {}
    # Only an explicit null can remove a step target. Station estimates are required.
    minutes = body.get('estimatedMinutes')
    if step_id is None or 'estimatedMinutes' not in body or minutes is not None:
        model.validated_estimate(minutes)
    if body.get('previousMinutes') is not None:
        model.validated_estimate(body['previousMinutes'])

    def item(items, key):
        matches = [entry for entry in items if entry.get('id') == key]
        if len(matches) > 1:
            raise model.ElearningError('Two items have the same ID. Give each station, step and block its own ID.', 409)
        return matches[0] if matches else None

    def changes(course):
        # A stale e-learning window must not change a presentation's plan.
        if course.get('deliveryMode') == 'presentation' and body.get('planning') is not True:
            raise model.ElearningError('Estimated times apply only to e-learning.', 409)
        modules = deepcopy(course.get('modules') or [])
        target = item(modules, module_id)
        if target is None:
            raise model.ElearningError('Station not found.', 404)
        if step_id is not None:
            target = item(target.get('steps') or [], step_id)
            if target is None:
                raise model.ElearningError('Step not found.', 404)
        current = target.get('estimatedMinutes')
        if current == minutes:
            return {}
        if 'previousMinutes' in body and body['previousMinutes'] != current:
            raise model.ElearningError('A newer version was saved by a collaborator. Reload before saving.', 409)
        if minutes is None:
            target.pop('estimatedMinutes', None)
        else:
            target['estimatedMinutes'] = minutes
        return {'modules': modules}

    _quick_edit(expedition_id, changes, extra_fields=('modules', 'deliveryMode'))
    result = {'moduleId': module_id, 'estimatedMinutes': minutes}
    if step_id is not None:
        result['stepId'] = step_id
    return jsonify(result)


def _team_snapshot(runtime, admin):
    db = studio._store(runtime)
    admin_email = studio._verified_member_email(admin)
    people = {admin_email: {'email': admin_email, 'author': True, 'admin': True, 'courses': []}}
    for invite in db.list('academy_authors', limit=None, fields=['email']):
        email = invite.get('email')
        if email and email != admin_email:
            people[email] = {'email': email, 'author': True, 'courses': []}
    courses = []
    for course in db.stream('elearning_expeditions', 'owner_uid', admin['uid'], limit=None,
                            fields=['id', 'title', 'members', 'deleted', 'copying', 'trashedAt']):
        if model.course_unavailable(course):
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
    stored_profiles = {}
    for doc in db.list('academy_member_profiles', limit=None):
        email = doc.get('email')
        if email:
            stored_profiles[email] = doc
    for email, person in people.items():
        person.update((profiles or {}).get(email, {}))
        custom = stored_profiles.get(email) or {}
        if custom.get('name'):
            person['name'] = custom['name']
        if custom.get('avatarTone') in _AVATAR_TONES:
            person['avatarTone'] = custom['avatarTone']
        if custom.get('avatarInitials'):
            person['avatarInitials'] = custom['avatarInitials']
    return list(people.values()), courses, profiles is not None


@collaboration.get('/team')
def team():
    runtime = get_runtime()
    admin = studio._require_studio_admin(runtime)
    people, courses, profiles_available = _team_snapshot(runtime, admin)
    return jsonify(people=people, courses=courses, profilesAvailable=profiles_available, html=render_template('academy/team_controls.html'))


@collaboration.post('/team/member/update')
def update_team_member():
    runtime = get_runtime()
    admin = studio._require_studio_admin(runtime)
    request.max_content_length = 12000
    data = studio.payload()
    email = model.safe_email(data.get('email'))
    admin_email = studio._verified_member_email(admin)
    update_profile = any(k in data for k in ('name', 'avatarTone', 'avatarInitials'))
    profile_doc = None
    if update_profile:
        name = str(data.get('name') or '').strip()
        if len(name) > 80:
            raise model.ElearningError('Name can be at most 80 characters.', 400)
        avatar_tone = str(data.get('avatarTone') or 'mint').strip()
        if avatar_tone not in _AVATAR_TONES:
            raise model.ElearningError('Choose a valid avatar color.', 400)
        avatar_initials = str(data.get('avatarInitials') or '').strip().upper()
        if len(avatar_initials) > 2 or (avatar_initials and not avatar_initials.isalnum()):
            raise model.ElearningError('Initials can be at most 2 letters or digits.', 400)
        profile_doc = {
            'email': email,
            'name': name,
            'avatarTone': avatar_tone,
            'avatarInitials': avatar_initials,
            'updated_at': studio.now(),
        }
    is_self = email == admin_email
    update_role = (not is_self) and ('role' in data)
    role = data.get('role') if update_role else None
    course_ids = []
    if update_role:
        if role not in ('author', 'edit', 'translate'):
            raise model.ElearningError('Kies een geldig e-mailadres en een rol.', 400)
        ids = data.get('courses', [])
        if not isinstance(ids, list) or len(ids) > 100 or (role != 'author' and not ids):
            raise model.ElearningError('Kies ten minste één en maximaal 100 expedities voor deze rol.', 400)
        course_ids = list(dict.fromkeys(model.identifier(value, 'expedition id') for value in ids))

    def apply(unit):
        writes = []
        recover = studio._no_writes
        if profile_doc is not None or (update_role and (role == 'author' or course_ids)):
            # An account that is being removed must not regain access or a stored profile.
            # Its recovery writes wait until every course below has been read.
            recover = studio.check_invitation(runtime, unit, email)
        if update_role:
            member_role = 'translate' if role == 'translate' else 'edit'
            writes = _team_membership_updates(runtime, unit, admin, email, course_ids, member_role)
        recover()
        if update_role:
            if role == 'author':
                unit.put(studio._author_key(email), {'email': email})
            else:
                unit.delete(studio._author_key(email))
            for path, changes, remove in writes:
                unit.update_fields(path, changes, remove=remove)
        if profile_doc is not None:
            unit.put(_profile_key(email), profile_doc)

    studio._store(runtime).atomic(apply)
    people, courses, profiles_available = _team_snapshot(runtime, admin)
    return jsonify(ok=True, profile=profile_doc, people=people, courses=courses, profilesAvailable=profiles_available)


@collaboration.post('/team/member/delete')
def delete_team_member():
    runtime = get_runtime()
    admin = studio._require_studio_admin(runtime)
    request.max_content_length = 4000
    data = studio.payload()
    email = model.safe_email(data.get('email'))
    if email == studio._verified_member_email(admin):
        raise model.ElearningError('You cannot remove your own admin account here.', 400)
    db = studio._store(runtime)

    def apply(unit):
        writes = _team_membership_updates(runtime, unit, admin, email)
        unit.delete(studio._author_key(email))
        unit.delete(_profile_key(email))
        for path, changes, remove in writes:
            unit.update_fields(path, changes, remove=remove)

    db.atomic(apply)
    people, courses, profiles_available = _team_snapshot(runtime, admin)
    return jsonify(ok=True, people=people, courses=courses, profilesAvailable=profiles_available)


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
        recover = studio.check_invitation(runtime, unit, email)
        name = str(data.get('name') or '').strip()[:80]
        saved = (unit.get(_profile_key(email)) or {}) if name else {}
        # Every read above precedes the first write of this transaction.
        recover()
        if role == 'author':
            unit.put(studio._author_key(email), {'email': email})
        if name:
            # A name given with the invitation replaces only the name, never a chosen avatar.
            tone = saved.get('avatarTone') if saved.get('avatarTone') in _AVATAR_TONES else 'mint'
            unit.put(_profile_key(email), {'email': email, 'name': name, 'avatarTone': tone,
                                           'avatarInitials': str(saved.get('avatarInitials') or ''), 'updated_at': studio.now()})
        for path, changes, remove in selected:
            unit.update_fields(path, changes, remove=remove)
    studio._store(runtime).atomic(apply)
    if data.get('includeSnapshot'):
        people, courses, profiles_available = _team_snapshot(runtime, admin)
        return jsonify(ok=True, people=people, courses=courses, profilesAvailable=profiles_available), 201
    return jsonify(ok=True), 201
