"""Version history of Academy courses: one kept version per course per edit day.

The first content save of a new edit day stores the course as it was before that save, which is how the
previous edit day ended. The course remembers when its content last changed (`_editedAt`) and which day was
kept last (`_versionDay`), so an ordinary autosave reads nothing extra. A day without edits saves nothing,
so it gets no version. Erasing a course erases its versions; the trash keeps them.
"""
from __future__ import annotations

import logging
import re
import secrets
from datetime import datetime

from flask import after_this_request, current_app, g, has_request_context, jsonify

from lecture_processor.domains.elearning import model, versions
from lecture_processor.domains.elearning.reporting import ZONE
from lecture_processor.repositories.elearning_repo import DOCUMENT_LIMIT
from lecture_processor.runtime.container import get_runtime
from lecture_processor.services import elearning_storage

logger = logging.getLogger(__name__)

COLLECTION = 'elearning_versions'
MAX_VERSIONS = 100
CURRENT = 'current'
# A course document stays below 1 MiB, so its compressed content fits a version document with room to spare.
# Should it ever not fit, the save still goes through and only that day's version is skipped.
_MAX_CONTENT_BYTES = DOCUMENT_LIMIT - 64 * 1024
_DAY = re.compile(r'^\d{4}-\d{2}-\d{2}$')
_MONTHS = {
    'nl': ('jan.', 'feb.', 'mrt.', 'apr.', 'mei', 'jun.', 'jul.', 'aug.', 'sep.', 'okt.', 'nov.', 'dec.'),
    'de': ('Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.'),
}


def _studio():
    # The course service imports this module inside its save transactions.
    from lecture_processor.services import elearning_service
    return elearning_service


def _path(expedition_id, day):
    return f'{COLLECTION}/{expedition_id}_{day}'


def _last_edit(course):
    return course.get('_editedAt') or course.get('updated_at') or course.get('created_at')


# The fields `version_due` reads, for a transaction that reads only part of the course.
DUE_FIELDS = ('_editedAt', '_versionDay', 'updated_at', 'created_at')


def kept_day(course, ts):
    """The day and last edit time of the version a content save at `ts` keeps, or None when it keeps none.

    Every Academy course has `_editedAt` from its creation on. A course from before version history does not:
    sharing and team changes also moved its `updated_at`, so its first content change always keeps a version,
    dated by `updated_at` when that lies on an earlier day, else as the day before (time unknown).
    """
    today = versions.edit_day(ts)
    edited = course.get('_editedAt')
    if edited:
        day = versions.edit_day(edited)
        return (day, edited) if day != today and course.get('_versionDay') != day else None
    created, updated = course.get('created_at'), course.get('updated_at') or course.get('created_at')
    if not updated or (created and versions.edit_day(created) == today):
        return None
    day = versions.edit_day(updated)
    kept = (day, updated) if day < today else (versions.previous_day(today), None)
    return kept if course.get('_versionDay') != kept[0] else None


def version_due(course, ts) -> bool:
    """Whether a content save at `ts` keeps a version. Reads only DUE_FIELDS."""
    return kept_day(course, ts) is not None


def keep(unit, expedition_id, before, after, *, changed=None):
    """Inside a transaction that saves course content, before the course is written.

    `before` is the stored course, `after` the course or the fields about to be written; `after` must hold
    `updated_at`. When the content changes on a new edit day, `before` is kept as the version of the day it
    was last edited. `before` must be the whole course whenever `version_due` is true.
    """
    if not current_app.config.get('XPED_ACADEMY'):
        return
    if changed is None:
        changed = versions.content(before) != versions.content(after)
    if not changed:
        return
    ts = after['updated_at']
    due = kept_day(before, ts)
    if due:
        day, last = due
        blob = versions.pack(versions.content(before))
        if len(blob) <= _MAX_CONTENT_BYTES:
            unit.put(_path(expedition_id, day), {
                'expedition_id': expedition_id, 'day': day, 'savedAt': last, 'keptAt': ts,
                'revision': int(before.get('revision', 1)), 'title': str(before.get('title') or ''), 'content': blob,
            })
            _after_commit(expedition_id, day)
        else:
            logger.warning('The version of course %s for %s is too large to keep.', expedition_id, day)
        after['_versionDay'] = day
    after['_editedAt'] = ts


def _after_commit(expedition_id, day):
    """Prune and count once the save has committed and its answer is sent, so the author does not wait.

    A retried transaction registers this only once. A failure is logged; the save stands, the next
    kept version prunes again, and the list shows the day without its count.
    """
    if not has_request_context():
        return
    pending = g.setdefault('academy_versions_kept', set())
    if not pending:
        @after_this_request
        def finish(response):
            db, kept = _studio()._store(get_runtime()), sorted(g.get('academy_versions_kept') or ())
            response.call_on_close(lambda: _finish_quietly(db, kept))
            return response
    pending.add((expedition_id, day))


def _finish_quietly(db, kept):
    for course_id, version_day in kept:
        try:
            finish_kept(db, course_id, version_day)
        except Exception:  # The save already succeeded.
            logger.warning('Finishing the version of course %s for %s failed.', course_id, version_day, exc_info=True)


def _days(db, expedition_id, fields=('day',)):
    rows = db.list(COLLECTION, 'expedition_id', expedition_id, limit=None, fields=list(fields))
    return sorted((row for row in rows if _DAY.fullmatch(str(row.get('day') or ''))), key=lambda row: row['day'])


def finish_kept(db, expedition_id, day):
    """Keep at most MAX_VERSIONS versions and store how much the new version changed."""
    rows = _days(db, expedition_id, ('day', 'summary'))
    extra = len(rows) - MAX_VERSIONS
    if extra > 0:
        db.delete_many([_path(expedition_id, row['day']) for row in rows[:extra]])
        rows = rows[extra:]
    index = next((i for i, row in enumerate(rows) if row['day'] == day), None)
    if index is None or 'summary' in rows[index]:
        return
    path = _path(expedition_id, day)
    kept = db.get(path)
    if not kept:
        return
    if index == 0:
        totals = {'changes': 0, 'steps': 0}
    else:
        previous = db.get(_path(expedition_id, rows[index - 1]['day']))
        if not previous:
            return
        totals = versions.compare(versions.unpack(previous['content']), versions.unpack(kept['content']))['totals']

    def count(unit):
        # Only the count is written, and only while the version exists: a course erased meanwhile stays erased.
        if unit.get(path, fields=['day']) is not None:
            unit.update_fields(path, {'summary': totals})

    db.atomic(count)


# Reading ------------------------------------------------------------------------------------------------


def _entry(row, *, first=False):
    return {'id': row['day'], 'day': row['day'], 'savedAt': row.get('savedAt'), 'first': first,
            **({'summary': row['summary']} if isinstance(row.get('summary'), dict) else {})}


def _current_entry(course, newest_content, now):
    changes = versions.compare(newest_content, versions.content(course))
    if not changes['totals']['changes']:
        return None, changes
    edited = _last_edit(course) or now
    day = versions.edit_day(edited)
    return {'id': CURRENT, 'day': day, 'savedAt': edited, 'current': True, 'today': day == versions.edit_day(now),
            'summary': changes['totals'], 'first': False}, changes


def list_versions(runtime, expedition_id):
    studio = _studio()
    db, course, _, _, _ = studio.access(runtime, expedition_id, required='edit')
    rows = _days(db, expedition_id, ('day', 'savedAt', 'summary'))
    items = [_entry(row, first=index == 0) for index, row in enumerate(rows)][::-1]
    if rows:
        newest = db.get(_path(expedition_id, rows[-1]['day']))
        try:
            current, _ = _current_entry(course, versions.unpack(newest['content']), studio.now()) if newest else (None, None)
        except Exception:  # The kept days still show; only the comparison with now is left out.
            logger.warning('Comparing course %s with its newest version failed.', expedition_id, exc_info=True)
            current = None
        if current:
            items.insert(0, current)
    return jsonify(versions=items, limit=MAX_VERSIONS)


def _version_id(value):
    if value != CURRENT and not _DAY.fullmatch(value or ''):
        raise model.ElearningError('This version is no longer available.', 404)
    return value


def version_changes(runtime, expedition_id, version_id):
    studio = _studio()
    version_id = _version_id(version_id)
    db, course, _, _, _ = studio.access(runtime, expedition_id, required='edit')
    rows = _days(db, expedition_id, ('day', 'savedAt'))
    if version_id == CURRENT:
        newest = db.get(_path(expedition_id, rows[-1]['day'])) if rows else None
        if not newest:
            raise model.ElearningError('This version is no longer available.', 404)
        entry, changes = _current_entry(course, versions.unpack(newest['content']), studio.now())
        if entry is None:
            raise model.ElearningError('This version is no longer available.', 404)
        return jsonify(version=entry, previous=_entry(newest), outline=versions.outline(course), **changes)
    index = next((i for i, row in enumerate(rows) if row['day'] == version_id), None)
    kept = db.get(_path(expedition_id, version_id)) if index is not None else None
    if not kept or kept.get('expedition_id') != expedition_id:
        raise model.ElearningError('This version is no longer available.', 404)
    content = versions.unpack(kept['content'])
    if index == 0:
        return jsonify(version=_entry(kept, first=True), previous=None, outline=versions.outline(content),
                       groups=[], totals={'changes': 0, 'steps': 0})
    previous = db.get(_path(expedition_id, rows[index - 1]['day']))
    if not previous:
        raise model.ElearningError('This version is no longer available.', 404)
    changes = versions.compare(versions.unpack(previous['content']), content)
    return jsonify(version=_entry(kept), previous=_entry(previous), outline=versions.outline(content), **changes)


# Copying ------------------------------------------------------------------------------------------------


def copy_stamp(ts, language, day=None):
    """'10 dec. 2026, 17:42' or '10. Dez. 2026, 17:42', in Amsterdam time; without a time, the day only."""
    language = 'de' if language == 'de' else 'nl'
    local = datetime.fromtimestamp(ts, ZONE) if ts else datetime.fromisoformat(day)
    stamp = f"{local.day}{'.' if language == 'de' else ''} {_MONTHS[language][local.month - 1]} {local.year}"
    return f'{stamp}, {local:%H:%M}' if ts else stamp


def copy_title(title, ts, language, day=None):
    suffix = f' ({copy_stamp(ts, language, day)})'
    return (title[:200 - len(suffix)].rstrip() + suffix).strip()


def _usable_asset(meta, expedition_id):
    return bool(meta) and meta.get('expedition_id') == expedition_id and meta.get('ready', True) and not meta.get('removing')


def copy_version(runtime, expedition_id, version_id):
    """A new course of the caller with the content of a kept version. Pictures deleted since are left out."""
    studio = _studio()
    if _version_id(version_id) == CURRENT:
        raise model.ElearningError('This version is no longer available.', 404)
    user = studio.identity(runtime, required=True)
    studio._require_author(runtime, user)
    db, _, _, _, _ = studio.access(runtime, expedition_id, required='edit', course_fields=())
    kept = db.get(_path(expedition_id, version_id))
    if not kept or kept.get('expedition_id') != expedition_id:
        raise model.ElearningError('This version is no longer available.', 404)
    content = model.normalize_expedition_payload(versions.unpack(kept['content']), step_estimates=True)
    model.require_unique_structure(content)
    options = studio.request_json()
    language = options.get('interfaceLanguage') if isinstance(options, dict) else ''
    content['title'] = copy_title(content['title'], kept.get('savedAt'), language, kept['day'])
    content['localizedTitle'][content['defaultLanguage']] = content['title']

    wanted = sorted(model.media_ids(content))
    found = db.get_many(['elearning_assets/' + aid for aid in wanted]) if wanted else {}
    available = {aid for aid in wanted if _usable_asset(found.get('elearning_assets/' + aid), expedition_id)}
    missing = set(wanted) - available
    # The author is told how many pictures are gone, and whether a sound file is among them.
    missing_audio = missing & _audio_ids(content)
    if missing:
        for ref in model.media_refs(content):
            if isinstance(ref, dict) and ref.get('kind') == 'asset' and ref.get('assetId') not in available:
                ref.update(kind='none', assetId='', staticPath='')
        # Language overrides without a picture fall away.
        content = model.normalize_expedition_payload(content, step_estimates=True)

    new_eid = model.new_id('exp')
    ts = studio.now()
    doc = {
        **content,
        'id': new_eid,
        'owner_uid': user['uid'],
        'owner_email': str(user.get('email', '') or '').strip().lower(),
        'members': {},
        'member_emails': [],
        'share': {
            'enabled': False,
            'token': 'xped-' + secrets.token_urlsafe(12).replace('-', '').replace('_', '')[:14],
            'collectResponses': False,
            'showPeerResults': False,
            'collectPilotFeedback': False,
            'pausedMessage': studio._default_paused_message(),
        },
        'revision': 1,
        'created_at': ts,
        'updated_at': ts,
        'deleted': False,
        'lease': {},
    }
    if available:
        doc['copying'] = True
    studio._insert_expedition(runtime, user, db, doc, source_id=expedition_id)
    if available:
        try:
            doc = _copy_media(runtime, user, db, expedition_id, new_eid, available, found, ts)
        except Exception:
            elearning_storage.delete_expedition(db, new_eid, user['uid'])
            raise
    return jsonify(expedition=studio._public_studio_view(doc, 'owner'),
                   summary={**studio._summary_card(doc, 'owner'), 'folderId': doc.get('folder_id', '')},
                   missingMedia=len(missing), missingAudio=len(missing_audio)), 201


def _audio_ids(content):
    return {ref['assetId'] for module in content.get('modules') or [] for step in module.get('steps') or []
            for block in step.get('blocks') or [] if block.get('type') == 'audio'
            for ref in (block['data'].get('media'), *(block['data'].get('mediaOverrides') or {}).values())
            if isinstance(ref, dict) and ref.get('kind') == 'asset' and ref.get('assetId')}


def _copy_media(runtime, user, db, source_id, new_eid, available, found, ts):
    """Store a copy of each picture for the new course, then point the course at the copies (as Duplicate does)."""
    studio = _studio()

    def authorize(unit):
        studio.access(runtime, source_id, 'edit', unit=unit, course_fields=())
        studio._require_author(runtime, user, unit)

    cloned = {}
    for source_asset in sorted(available):
        original = found['elearning_assets/' + source_asset]
        aid = model.new_id('ast')
        ext = original['path'].rsplit('.', 1)[-1]
        meta = {**original, 'id': aid, 'expedition_id': new_eid, 'uploaded_by': user['uid'],
                'created_at': ts, 'path': f'elearning/{new_eid}/{aid}.{ext}'}
        meta.pop('pending_session', None)
        meta.pop('attach_until', None)
        elearning_storage.store_asset(db, meta, elearning_storage.read_asset(db, original), authorize=authorize)
        cloned[source_asset] = aid

    def publish(unit):
        authorize(unit)
        copy = unit.get(studio._exp_path(new_eid))
        if not copy or copy.get('deleted'):
            raise model.ElearningError('This copy is no longer available.', 409)
        for ref in model.media_refs(copy):
            if isinstance(ref, dict) and ref.get('kind') == 'asset':
                ref['assetId'] = cloned[ref['assetId']]
        copy.pop('copying', None)
        unit.put(studio._exp_path(new_eid), studio.with_summary(copy))
        return copy

    return db.atomic(publish)
