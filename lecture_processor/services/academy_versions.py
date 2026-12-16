"""On the next content change, archive the last autosave of the previous edited hour.

No timer, extra read during ordinary autosaves, or expiry. A day's last saved hour is also its
day-end version. Older day-only snapshots keep their original keys and content.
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
PAGE_SIZE = 48
CURRENT = 'current'
# A course document stays below 1 MiB, so its compressed content fits a version document with room to spare.
# Should it ever not fit, the save still goes through and only that hour's version is skipped.
_MAX_CONTENT_BYTES = DOCUMENT_LIMIT - 64 * 1024
_KEY = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{8})?')
_MONTHS = {
    'nl': ('jan.', 'feb.', 'mrt.', 'apr.', 'mei', 'jun.', 'jul.', 'aug.', 'sep.', 'okt.', 'nov.', 'dec.'),
    'de': ('Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.'),
}


def _studio():
    # The course service imports this module inside its save transactions.
    from lecture_processor.services import elearning_service
    return elearning_service


def _path(expedition_id, key):
    return f'{COLLECTION}/{expedition_id}_{key}'


def _last_edit(course):
    return course.get('_editedAt') or course.get('updated_at') or course.get('created_at')


# The fields `version_due` reads, for a transaction that reads only part of the course.
DUE_FIELDS = ('_editedAt', '_versionDay', 'updated_at', 'created_at')


def _checkpoint(course, ts):
    """The key and last edit time of the version a content save at `ts` keeps, or None when it keeps none.

    Every Academy course has `_editedAt` from its creation on. A course from before version history does not:
    sharing and team changes also moved its `updated_at`, so its first content change always keeps a version,
    dated by `updated_at` when that lies on an earlier day, else as the day before (time unknown).
    """
    edited = course.get('_editedAt')
    if edited:
        if edited // 3600 >= ts // 3600:
            return None
        return versions.hour_key(edited), edited
    today = versions.edit_day(ts)
    created, updated = course.get('created_at'), course.get('updated_at') or course.get('created_at')
    if not updated or (created and versions.edit_day(created) == today):
        return None
    day = versions.edit_day(updated)
    kept = (day, updated) if day < today else (versions.previous_day(today), None)
    return kept if course.get('_versionDay') != kept[0] else None


def version_due(course, ts) -> bool:
    """Whether a content save at `ts` keeps a version. Reads only DUE_FIELDS."""
    return _checkpoint(course, ts) is not None


def keep(unit, expedition_id, before, after, *, changed=None):
    """Inside a transaction that saves course content, before the course is written.

    `before` is the stored course, `after` the course or the fields about to be written; `after` must hold
    `updated_at`. When the content changes in a new hour, `before` is kept as the version of the hour it
    was last edited. `before` must be the whole course whenever `version_due` is true.
    """
    if not current_app.config.get('XPED_ACADEMY'):
        return
    if changed is None:
        changed = versions.content_changed(before, after)
    if not changed:
        return
    ts = after['updated_at']
    due = _checkpoint(before, ts)
    if due:
        key, last = due
        day = key[:10]
        blob = versions.pack(versions.content(before))
        if len(blob) <= _MAX_CONTENT_BYTES:
            unit.put(_path(expedition_id, key), {
                'expedition_id': expedition_id, 'day': day, 'savedAt': last, 'keptAt': ts,
                'revision': int(before.get('revision', 1)), 'title': str(before.get('title') or ''), 'content': blob,
            })
            _after_commit(expedition_id, key)
        else:
            logger.warning('The version of course %s for %s is too large to keep.', expedition_id, day)
        after['_versionDay'] = day
    # Two servers can disagree briefly at the top of an hour. Never reopen a completed hour.
    after['_editedAt'] = max(ts, before.get('_editedAt') or ts)


def _after_commit(expedition_id, key):
    """Count changes after the response. A transaction retry registers each snapshot only once."""
    if not has_request_context():
        return
    pending = g.setdefault('academy_versions_kept', set())
    if not pending:
        @after_this_request
        def finish(response):
            db, kept = _studio()._store(get_runtime()), sorted(g.get('academy_versions_kept') or ())
            response.call_on_close(lambda: _finish_quietly(db, kept))
            return response
    pending.add((expedition_id, key))


def _finish_quietly(db, kept):
    for course_id, version_key in kept:
        try:
            finish_kept(db, course_id, version_key)
        except Exception:  # The save already succeeded.
            logger.warning('Finishing the version of course %s for %s failed.', course_id, version_key, exc_info=True)


def _version_id(value):
    if not _KEY.fullmatch(value or ''):
        raise model.ElearningError('This version is no longer available.', 404)


def _matching(row, expedition_id, key):
    return (row and row.get('expedition_id') == expedition_id and _KEY.fullmatch(key)
            and row.get('day') == key[:10])


def _page(db, expedition_id, *, before=None, limit=1, fields=('content',)):
    rows = db.version_page(expedition_id, before=before, limit=limit,
                           fields=['expedition_id', 'day', 'savedAt', *fields])
    result = []
    for row in rows:
        key = row['_id'].removeprefix(expedition_id + '_')
        if _matching(row, expedition_id, key):
            result.append(dict(row, key=key))
    return result


def _get(db, expedition_id, key, *, exact=False):
    """Old day URLs may also open the day's last saved hour. Deletion always requires an exact key."""
    _version_id(key)
    fields = ['expedition_id', 'day'] if exact else None
    row = db.get(_path(expedition_id, key), fields=fields)
    if _matching(row, expedition_id, key):
        return dict(row, key=key)
    if not exact and not row and len(key) == 10:
        rows = _page(db, expedition_id, before=key + 'Z')
        if rows and rows[0]['day'] == key:
            return rows[0]
    raise model.ElearningError('This version is no longer available.', 404)


def finish_kept(db, expedition_id, key):
    """A count is valid only while these two versions are still neighbours."""
    path = _path(expedition_id, key)
    kept = db.get(path)
    if not _matching(kept, expedition_id, key) or 'summary' in kept:
        return
    previous = _page(db, expedition_id, before=key)
    totals = {'changes': 0, 'steps': 0}
    if previous:
        totals = versions.compare(versions.unpack(previous[0]['content']), versions.unpack(kept['content']))['totals']

    def count(unit):
        # A course or version erased during the comparison stays erased.
        if unit.get(path, fields=['day']) is not None:
            unit.update_fields(path, {'summary': totals, 'comparedTo': previous[0]['key'] if previous else None})

    db.atomic(count)


# Reading ------------------------------------------------------------------------------------------------


def _entry(row, *, first=False):
    return {'id': row['key'], 'day': row['day'], 'week': versions.edit_week(row['day']),
            'savedAt': row.get('savedAt'), 'first': first}


def _current_entry(course, newest_content, now):
    changes = versions.compare(newest_content, versions.content(course))
    if not changes['totals']['changes']:
        return None, changes
    edited = _last_edit(course) or now
    day = versions.edit_day(edited)
    return {'id': CURRENT, 'day': day, 'week': versions.edit_week(day), 'savedAt': edited, 'current': True,
            'today': day == versions.edit_day(now), 'summary': changes['totals'], 'first': False}, changes


def list_versions(runtime, expedition_id, before=None):
    if before:
        _version_id(before)
    studio = _studio()
    db, course, _, _, _ = studio.access(runtime, expedition_id, required='edit', course_fields=() if before else None)
    # One extra metadata row tells us whether an older page exists and verifies the last shown count.
    rows = _page(db, expedition_id, before=before, limit=PAGE_SIZE + 1, fields=('summary', 'comparedTo'))
    # Keep a day's hours together. Even the longest edit day has only 25 hours.
    size = min(PAGE_SIZE, len(rows))
    while 0 < size < len(rows) and rows[size - 1]['day'] == rows[size]['day']:
        size -= 1
    items = []
    for index, row in enumerate(rows[:size]):
        first = index + 1 == len(rows)
        entry = _entry(row, first=first)
        if not first and row.get('comparedTo') == rows[index + 1]['key'] and isinstance(row.get('summary'), dict):
            entry['summary'] = row['summary']
        items.append(entry)
    current_detail = None
    if rows and not before:
        try:
            newest = _get(db, expedition_id, rows[0]['key'])
            current, changes = _current_entry(course, versions.unpack(newest['content']), studio.now())
        except Exception:  # Kept snapshots still show even if we cannot compare the current version.
            logger.warning('Comparing course %s with its newest version failed.', expedition_id, exc_info=True)
            current = None
        if current:
            # The first panel can show this comparison without reading both full documents again.
            current_detail = dict(version=current, previous=_entry(newest), outline=versions.outline(course), **changes)
            items.insert(0, current)
    return jsonify(versions=items, currentDetail=current_detail, before=rows[size - 1]['key'] if size < len(rows) else None)


def version_changes(runtime, expedition_id, version_id):
    studio = _studio()
    current = version_id == CURRENT
    db, course, _, _, _ = studio.access(runtime, expedition_id, required='edit', course_fields=None if current else ())
    if current:
        newest = _page(db, expedition_id)
        if not newest:
            raise model.ElearningError('This version is no longer available.', 404)
        entry, changes = _current_entry(course, versions.unpack(newest[0]['content']), studio.now())
        if entry is None:
            raise model.ElearningError('This version is no longer available.', 404)
        return jsonify(version=entry, previous=_entry(newest[0]), outline=versions.outline(course), **changes)
    kept = _get(db, expedition_id, version_id)
    content = versions.unpack(kept['content'])
    previous = _page(db, expedition_id, before=kept['key'])
    if not previous:
        return jsonify(version=_entry(kept, first=True), previous=None, outline=versions.outline(content),
                       groups=[], totals={'changes': 0, 'steps': 0})
    changes = versions.compare(versions.unpack(previous[0]['content']), content)
    return jsonify(version=_entry(kept), previous=_entry(previous[0]), outline=versions.outline(content), **changes)


def delete_version(runtime, expedition_id, version_id):
    """Only the course owner may remove a single, explicitly selected checkpoint."""
    studio = _studio()
    _version_id(version_id)
    body = studio.request_json()

    def remove(unit):
        studio.access(runtime, expedition_id, required='owner', unit=unit, course_fields=())
        if not isinstance(body, dict) or body.get('versionId') != version_id:
            raise model.ElearningError('This version is no longer available.', 409)
        _get(unit, expedition_id, version_id, exact=True)
        unit.delete(_path(expedition_id, version_id))

    studio._store(runtime).atomic(remove)
    return jsonify(deleted=version_id)


# Copying ------------------------------------------------------------------------------------------------


def copy_stamp(ts, language, day=None):
    """'10 dec. 2026, 17:42' or '10. Dez. 2026, 17:42', in Amsterdam time; without a time, the day only."""
    language = 'de' if language == 'de' else 'nl'
    local = datetime.fromtimestamp(ts, ZONE) if ts else datetime.fromisoformat(day)
    stamp = f"{local.day}{'.' if language == 'de' else ''} {_MONTHS[language][local.month - 1]} {local.year}"
    if not ts:
        return stamp
    # Label both occurrences of a repeated hour unambiguously.
    zone = f' {local:%Z}' if local.replace(fold=0).utcoffset() != local.replace(fold=1).utcoffset() else ''
    return f'{stamp}, {local:%H:%M}{zone}'


def copy_title(title, ts, language, day=None):
    suffix = f' ({copy_stamp(ts, language, day)})'
    return (title[:200 - len(suffix)].rstrip() + suffix).strip()


def _usable_asset(meta, expedition_id):
    return bool(meta) and meta.get('expedition_id') == expedition_id and meta.get('ready', True) and not meta.get('removing')


def copy_version(runtime, expedition_id, version_id):
    """A new course of the caller with the content of a kept version. Pictures deleted since are left out."""
    studio = _studio()
    _version_id(version_id)
    user = studio.identity(runtime, required=True)
    studio._require_author(runtime, user)
    db, _, _, _, _ = studio.access(runtime, expedition_id, required='edit', course_fields=())
    kept = _get(db, expedition_id, version_id)
    content = model.normalize_expedition_payload(versions.unpack(kept['content']), academy=True)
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
        content = model.normalize_expedition_payload(content, academy=True)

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
