"""Permission-checked service layer for xPEDitie Pijn E-Learning Studio."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import logging
import re
import secrets
import time
from collections import Counter, OrderedDict
from itertools import chain, count as numbering, islice
from statistics import median
from threading import Lock
from urllib.parse import quote
from copy import deepcopy

from flask import current_app, g, jsonify, request, send_file, url_for
from google.api_core.exceptions import GoogleAPICallError, InvalidArgument, ResourceExhausted
from google.cloud.firestore_v1.field_path import FieldPath
from itsdangerous import BadData, URLSafeTimedSerializer
from werkzeug.exceptions import RequestEntityTooLarge

from lecture_processor.domains.account import lifecycle
from lecture_processor.domains.books.model import BookError
from lecture_processor.domains.elearning import balance, mini_plan, model, reporting
from lecture_processor.domains.rate_limit import limiter
from lecture_processor.domains.shared import sanitize_csv_cell, sanitize_csv_row
from lecture_processor.repositories.elearning_repo import DOCUMENT_LIMIT, ElearningStore, document_size
from lecture_processor.services import academy_editor_updates, academy_limits, access_service, book_storage, elearning_storage

logger = logging.getLogger(__name__)

# Cache only already-public totals. Access, share settings and visibility are
# checked before looking up a value, including on a cache hit.
_peer_cache = OrderedDict()
_peer_lock = Lock()
_peer_read_locks = [Lock() for _ in range(8)]
# Totals of a busy course are counted again at most this often.
PEER_RESULT_SECONDS = 5
# The shared answers of a course's sessions stay in memory this long. Answers saved by this
# process are added at once, so neither a course edit nor a new answer needs a new scan.
PEER_ROWS_SECONDS = 300
_PEER_ROW_LIMIT = 20_000
_peer_rows = OrderedDict()
_peer_loading = {}
_peer_versions = numbering(1)
# One network may start this many learner sessions per ten minutes: several full
# classrooms, but not an endless stream of made-up sessions.
NEW_SESSIONS_PER_ADDRESS = 300
NEW_SESSION_WINDOW_SECONDS = 600
# More new sessions per hour for one course, from all networks together, is logged for a look.
# Learners are never refused for it: the limit per network already stops a single source.
NEW_SESSIONS_PER_COURSE = 3000
# Reports and downloads hold every session of a course in memory at once.
REPORT_ROW_LIMIT = 20_000
_excel_export = Lock()
MAX_STEP_COMMENTS = 60
RESPONSE_RESET_PAGE = 50
LEASE_SECONDS = 60
MAX_AUDIO_BYTES = 15 * 1024 * 1024
MAX_TRANSLATION_CSV_BYTES = 2 * 1024 * 1024
ALLOWED_AUDIO_MIMES = {
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/ogg': 'ogg',
    'audio/wav': 'wav',
    'audio/webm': 'webm',
}
_SHARE_TOKEN_RE = re.compile(r'^[a-zA-Z0-9_-]{8,96}$')
_SESSION_ID_RE = re.compile(r'^[a-zA-Z0-9_-]{8,80}$')
_COHORT_RE = re.compile(r'^[a-zA-Z0-9_.-]{0,48}$')
# Earlier Studio versions stored this Dutch sentence as every course's pause text.
# It is a default, not an author's message, so learners see their own language instead.
LEGACY_PAUSED_MESSAGE = 'Deze testmodule is tijdelijk gepauzeerd.'

# A learner request resolves its share link and course on every call. The share
# index entry is immutable for a token and the course read re-checks share.token,
# so caching the mapping cannot keep a rotated, paused or deleted link working.
_share_ids = OrderedDict()
_SHARE_ID_ENTRIES = 2048
# Public course copies are derived only from the course stamp below. Every content
# write bumps the revision and updated_at, and sharing writes change the share map.
_public_views = OrderedDict()
_PUBLIC_VIEW_ENTRIES = 48
PUBLIC_VIEW_SECONDS = 30
_public_lock = Lock()
PUBLIC_STAMP_FIELDS = ('id', 'revision', 'updated_at', 'share', 'deleted', 'copying', 'trashedAt', '_statisticsReset',
                       'defaultLanguage', 'deliveryMode')
PEER_STAMP_FIELDS = (*PUBLIC_STAMP_FIELDS, '_peerWithdrawalVersion')
# Academy 4 includes the six preset feedback texts in translation progress on older courses.
# Lecture Processor keeps 1: it counts that note and never refills older summaries.
SUMMARY_VERSION = 4
LP_SUMMARY_VERSION = 1


def _summary_version() -> int:
    return SUMMARY_VERSION if current_app.config.get('XPED_ACADEMY') else LP_SUMMARY_VERSION
SUMMARY_BACKFILLS = 5
# The library, navigation and dashboard read these fields instead of whole courses.
LIBRARY_FIELDS = ('id', 'owner_uid', 'owner_email', 'members', 'copying', 'deleted', 'trashedAt', 'title', 'defaultLanguage',
                  'enabledLanguages', 'deliveryMode', 'archivedAt', 'revision', 'share', 'publicRevisionWeeks', 'updated_at',
                  'created_at', 'folder_id', '_summary', '_statisticsReset', '_translationDates', '_overviewChange')


def now() -> float:
    return time.time()


def _digest(value: object) -> str:
    return hashlib.sha256(str(value).encode('utf-8')).hexdigest()


def _store(runtime) -> ElearningStore:
    return ElearningStore(runtime.db)


def _exp_path(expedition_id: str) -> str:
    return 'elearning_expeditions/' + model.identifier(expedition_id, 'expedition id')


def _invalidate_overview(unit, expedition_id, **changes):
    # Every worker reads this marker with the course card. Change it in the same
    # transaction that removes a comment or deletes a batch of meeting responses.
    unit.update_fields(_exp_path(expedition_id), {**changes, '_overviewChange': secrets.token_hex(16)})


def _grant_path(token: str) -> str:
    endpoint = 'academy.translator' if current_app.config.get('XPED_ACADEMY') else 'elearning.translator_page'
    return url_for(endpoint, grant_token=token)


def _grant_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(current_app.secret_key, salt='elearning-grant-v1')


def request_json():
    """What the request sent as JSON, or None when it sent nothing that can be read.

    A body nested too deep to read counts as unreadable too, so its sender hears that their
    request was wrong instead of a passing storage outage.
    """
    try:
        return request.get_json(silent=True)
    except RecursionError:
        return None


def payload() -> dict:
    raw = request_json()
    if not isinstance(raw, dict):
        raise model.ElearningError('Expected a JSON object body.', 400)
    return raw


def identity(runtime, required: bool = False):
    if hasattr(g, 'elearning_user'):
        user = g.elearning_user
    else:
        user = _request_identity(runtime)
        g.elearning_user = user
    if required and not user:
        raise model.ElearningError('Sign in to open xPEDitie Pijn Studio.', 401)
    return user


def _request_identity(runtime):
    user = None
    if request.headers.get('Authorization'):
        user, error, status = access_service.require_authenticated_user(runtime, request)
        if error is not None:
            raise model.ElearningError('Please sign in again to continue.', status)
    if user and current_app.config.get('XPED_ACADEMY'):
        # The Academy has its own Firebase project and never writes users/{uid}
        # (account deletion only deletes it), so only the deletion marker can block.
        try:
            lifecycle.require_account_access(user['uid'], runtime=runtime)
        except lifecycle.AccountStateUnreadableError:
            raise model.ElearningError('Account status could not be verified. Please try again shortly.', 503) from None
        except lifecycle.AccountUnavailableError:
            raise model.ElearningError('This account is being removed.', 409) from None
    elif user:
        allowed, message = lifecycle.ensure_account_allows_writes(user['uid'], runtime=runtime)
        if not allowed:
            raise model.ElearningError(message, 409)
    return user


def _verified_member_email(user):
    if not user or user.get('email_verified') is not True:
        return ''
    return str(user.get('email') or '').strip().lower()


def _author_key(email):
    return 'academy_authors/' + _digest(email)


def academy_removal_key(email):
    return 'academy_account_removals/' + _digest(email)


def academy_member_profile_key(email):
    return 'academy_member_profiles/' + _digest(email)


def _no_writes():
    return None


def check_invitation(runtime, unit, email):
    """Read whether an invitation may proceed and return a function that stages its writes.

    Firestore transactions must finish every read before their first write, so a
    caller that reads more documents calls the returned function after those reads.
    """
    if not current_app.config.get('XPED_ACADEMY'):
        return _no_writes
    lock = unit.get(academy_removal_key(email))
    if not lock:
        return _no_writes
    # If Firebase removed the account but the response was lost before the
    # database acknowledgment, a later explicit invitation can recover safely.
    marker_path = lifecycle.ACCOUNT_DELETIONS_COLLECTION + '/' + lock['uid']
    marker = unit.get(marker_path) or {}
    if marker.get('status') == 'auth_delete_pending' and runtime.academy_identity_removed(lock['uid']):
        def acknowledge():
            unit.delete(academy_removal_key(email))
            unit.put(marker_path, {'status': 'deleted'})
        return acknowledge
    raise model.ElearningError('This account is being removed.', 409)


def _allow_invitation(runtime, unit, email):
    check_invitation(runtime, unit, email)()


def _can_author(runtime, user, unit=None):
    if not current_app.config.get('XPED_ACADEMY'):
        return True
    email = _verified_member_email(user)
    if not email:
        return False
    if _is_studio_admin(runtime, user):
        return True
    db = unit if unit is not None else _store(runtime)
    invite = db.get(_author_key(email))
    return bool(invite and invite.get('email') == email)


def _require_author(runtime, user, unit=None):
    if not _can_author(runtime, user, unit):
        raise model.ElearningError('An author invitation is required for this action.', 403)


def _role_rank(role: str) -> int:
    return {'owner': 3, 'edit': 2, 'translate': 1}.get(role, 0)


def _check_translation_language(lang):
    if current_app.config.get('XPED_ACADEMY') and lang == 'en':
        raise model.ElearningError('English course text is archived. Choose Dutch or German to edit a translation.', 403)


def _check_translation_target(course, role, lang):
    """An Academy translator changes the other language, never the course's source text."""
    if (current_app.config.get('XPED_ACADEMY') and role == 'translate'
            and lang == model.normalize_lang(course.get('defaultLanguage', 'nl'))):
        raise model.ElearningError('Translators can only change the translation, not the source language.', 403)


def _grant_role(grant):
    # Academy invite links only translate. Treat an older edit link the same way,
    # so an anonymous link holder can never read or export learner responses.
    if current_app.config.get('XPED_ACADEMY'):
        return 'translate'
    return str(grant.get('role') or 'translate')


_ACCESS_FIELDS = ('owner_uid', 'members', 'copying', 'deleted', 'trashedAt')


def _grant_claims():
    """The signed translator token of this request, checked without reading the database."""
    header = str(request.headers.get('X-Elearning-Access', '') or '').strip()
    if not header:
        return None
    try:
        claims = _grant_serializer().loads(header, max_age=86400 * 14)
    except BadData:
        return None
    return claims if isinstance(claims, dict) else None


def check_academy_account_in_transaction(unit, uid):
    marker = unit.get(lifecycle.ACCOUNT_DELETIONS_COLLECTION + '/' + uid)
    if marker and marker.get('status') != 'cancelled':
        raise model.ElearningError('This account is being removed.', 409)


def access(runtime, expedition_id: str, required: str = 'translate', unit=None, *, course_fields=None):
    """Authorize the caller for a course and return (store, course, role, who, translator language).

    Only the fields that decide access are read first; the whole course follows once the caller
    may open it, so an anonymous or unrelated request never loads course content.
    """
    db = unit if unit is not None else _store(runtime)
    path = _exp_path(expedition_id)
    user = identity(runtime, required=False)
    claims = _grant_claims()
    if not user and claims is None:
        raise model.ElearningError('You do not have access to this expedition.', 403)
    exp = db.get(path, fields={*_ACCESS_FIELDS, *(course_fields or ())})
    if model.course_unavailable(exp):
        raise model.ElearningError('This expedition is unavailable.', 404)

    uid = user['uid'] if user else ''
    email = _verified_member_email(user)
    if unit and uid and current_app.config.get('XPED_ACADEMY'):
        check_academy_account_in_transaction(unit, uid)
    role = ''
    grant_lang = ''
    who = {
        'id': uid,
        'email': email,
        'name': model.safe_text((user or {}).get('name') or (email.split('@')[0] if email else 'Collaborator'), 60),
        'grant_id': '',
    }

    if uid and exp.get('owner_uid') == uid:
        _require_author(runtime, user, db)
        role = 'owner'
    elif email and email in (exp.get('members') or {}):
        member_role = str(exp['members'][email])
        if member_role in ('edit', 'translate'):
            role = member_role

    if claims is not None:
        # The signed token expires after 14 days; revoking the link stops it at once.
        try:
            grant = db.get('elearning_grants/' + model.identifier(claims['grant'], 'grant'))
        except (KeyError, ValueError, model.ElearningError):
            grant = None
        if grant and grant.get('expedition_id') == expedition_id and not grant.get('revoked'):
            grant_role = _grant_role(grant)
            if _role_rank(grant_role) > _role_rank(role):
                role = grant_role
                grant_lang = str(grant.get('target_language') or '')
                _check_translation_language(grant_lang)
                who['grant_id'] = grant['id']
            if not uid:
                who['id'] = str(claims.get('guest') or grant['id'])
                who['name'] = model.safe_text(claims.get('name') or grant.get('label') or 'Translator', 60)

    if not role:
        raise model.ElearningError('You do not have access to this expedition.', 403)
    if required == 'owner' and role != 'owner':
        raise model.ElearningError('Only the expedition owner can change this setting.', 403)
    if required == 'edit' and role not in ('owner', 'edit'):
        raise model.ElearningError('Translator access only allows editing translations.', 403)
    if required == 'translate' and role not in ('owner', 'edit', 'translate'):
        raise model.ElearningError('You do not have permission to view this expedition.', 403)
    if course_fields is None:
        exp = db.get(path)
        if model.course_unavailable(exp):
            raise model.ElearningError('This expedition is unavailable.', 404)
        if current_app.config.get('XPED_ACADEMY'):
            exp = model.with_feedback_defaults(exp)
    return db, exp, role, who, grant_lang


def _public_studio_view(exp: dict, role: str, grant_lang: str = '') -> dict:
    view = {
        k: v
        for k, v in model.with_localized_notes(exp).items()
        if k not in ('lease', 'member_emails', '_id') and not k.startswith('_')
    }
    if role != 'owner':
        for key in ('members', 'owner_uid', 'owner_email', 'folder_id'):
            view.pop(key, None)
    if role == 'translate':
        if current_app.config.get('XPED_ACADEMY'):
            content = ('id', 'schemaVersion', 'title', 'localizedTitle', 'defaultLanguage', 'enabledLanguages',
                       'deliveryMode', 'theme', 'startPage', 'modules', 'glossary', 'revision', 'updated_at')
            view = {key: view[key] for key in content if key in view}
            view['modules'] = deepcopy(view.get('modules', []))
            for module in view['modules']:
                for step in module.get('steps', []):
                    # Translators translate the speaker notes; the notes for colleagues stay with the authors.
                    step.pop('authorNotes', None)
                    for block in step.get('blocks', []):
                        if block.get('type') == 'custom_visual':
                            block['data'].pop('agentBrief', None)
                            block['data'].pop('slotId', None)
        else:
            view.pop('share', None)
    elif 'share' in view:
        share = view['share'] or {}
        view['share'] = {**share, 'collectResponses': model.collects_responses(share)}
    lease = exp.get('lease') or {}
    view['editor'] = (
        {'name': lease.get('name', ''), 'expires_at': lease.get('expires_at', 0), 'user_id': lease.get('user_id', '')}
        if lease.get('expires_at', 0) > now()
        else None
    )
    if role == 'translate' and view['editor']:
        # A translator sees who is editing, never that person's account id.
        view['editor'].pop('user_id')
    view['role'] = role
    if grant_lang:
        view['grantTargetLanguage'] = grant_lang
    return view


def _outline(modules) -> list:
    return [{
        'id': module.get('id'),
        'title': module.get('title') or {},
        'visibleToLearners': module.get('visibleToLearners', True),
        'estimatedMinutes': module.get('estimatedMinutes'),
        'steps': [{'id': step.get('id'), 'title': step.get('title') or {}} for step in module.get('steps') or []],
    } for module in modules or []]


def _coverage(exp, *, extra_languages=(), include_repeated_choices=False) -> dict:
    academy = bool(current_app.config.get('XPED_ACADEMY'))
    if academy:
        exp = model.with_feedback_defaults(exp)
    coverage = model.compute_language_coverage(exp, canonical_source=academy, extra_languages=extra_languages,
                                               include_repeated_choices=include_repeated_choices)
    if academy:
        from lecture_processor.services import academy_drawing_library
        for lang, stats in coverage.items():
            ready, total = academy_drawing_library.drawing_progress(exp, lang)
            if total:
                stats.update(drawingsTranslated=ready, drawingTotal=total)
                stats['translated'] += ready
                stats['total'] += total
    return coverage


def course_summary(exp: dict) -> dict:
    """Card values derived from the whole course, stored so lists can skip its content."""
    return {
        'v': _summary_version(),
        'revision': exp.get('revision', 1),
        'coverMedia': model.course_cover(exp),
        'languageCoverage': _coverage(exp),
        'outline': _outline(exp.get('modules')),
    }


def with_summary(exp: dict) -> dict:
    exp['_summary'] = course_summary(exp)
    return exp


def _remember_summary(db, expedition_id, exp):
    """Store the card values of a course saved before they existed. A listing never fails on this."""
    path, summary = _exp_path(expedition_id), course_summary(exp)

    def store(tx):
        current = tx.get(path, fields=['revision', 'updated_at', 'deleted', 'copying'])
        if (current is None or current.get('deleted') or current.get('copying')
                or (current.get('revision'), current.get('updated_at')) != (exp.get('revision'), exp.get('updated_at'))):
            return
        tx.update_fields(path, {'_summary': summary})

    try:
        db.atomic(store)
    except (GoogleAPICallError, ValueError, model.ElearningError):
        pass


def current_summary(exp: dict):
    summary = exp.get('_summary')
    if isinstance(summary, dict) and summary.get('v') == _summary_version() and summary.get('revision') == exp.get('revision', 1):
        return summary
    return None


def quick_edit_summary(course: dict, changes: dict):
    """Derive the stored summary after a field-level edit, or None if these fields cannot."""
    previous = current_summary(course)
    if previous is None:
        return None
    updated = {**course, **changes}
    summary = deepcopy(previous)
    summary['revision'] = updated.get('revision', 1)
    summary['coverMedia'] = model.course_cover(updated)
    if 'modules' in changes:
        summary['outline'] = _outline(changes['modules'])
    if 'startPage' in changes:
        # Coverage sums independent fields. Replace the start page's contribution only.
        def start_page(source):
            return _coverage({'defaultLanguage': course.get('defaultLanguage', 'nl'),
                              'enabledLanguages': course.get('enabledLanguages'),
                              'startPage': source.get('startPage') or {}, 'modules': []})
        before, after = start_page(course), start_page(updated)
        if set(before) != set(summary['languageCoverage']):
            return None
        for lang, stats in summary['languageCoverage'].items():
            for key in before[lang]:
                stats[key] += after[lang][key] - before[lang][key]
    return summary


def _summary_card(exp: dict, role: str) -> dict:
    modules = exp.get('modules') or []
    step_count = sum(len(m.get('steps') or []) for m in modules)
    share = exp.get('share') or {}
    summary = current_summary(exp)
    return {
        'id': exp['id'],
        'title': exp.get('title', 'Untitled Expedition'),
        'defaultLanguage': exp.get('defaultLanguage', 'nl'),
        'enabledLanguages': exp.get('enabledLanguages', ['nl']),
        'deliveryMode': exp.get('deliveryMode', 'elearning') if exp.get('deliveryMode') in model.VALID_DELIVERY_MODES else 'elearning',
        **({'archived': bool(exp.get('archivedAt'))} if current_app.config.get('XPED_ACADEMY') else {}),
        'moduleCount': len(modules),
        'stepCount': step_count,
        'revision': exp.get('revision', 1),
        'role': role,
        'deletionPending': bool(exp.get('deleted')),
        'collectResponses': model.collects_responses(share),
        'shareEnabled': bool(share.get('enabled') and not exp.get('deleted')),
        **({'hasPublished': bool(share.get('enabled') or exp.get('publicRevisionWeeks'))}
           if current_app.config.get('XPED_ACADEMY') else {}),
        'shareToken': share.get('token', '') if role in ('owner', 'edit') else '',
        'coverMedia': deepcopy(summary['coverMedia']) if summary else model.course_cover(exp),
        'languageCoverage': deepcopy(summary['languageCoverage']) if summary else _coverage(exp),
        'updatedAt': exp.get('updated_at', 0),
        'createdAt': exp.get('created_at', 0),
    }


def _assert_lease(exp: dict, who: dict, body: dict) -> None:
    if not exp or exp.get('deleted') or exp.get('trashedAt'):
        raise model.ElearningError('This expedition is no longer available.', 409)
    lease = exp.get('lease') or {}
    session_hdr = str(request.headers.get('X-Elearning-Session', '') or '')
    lease_token = str(body.get('lease_token', '') or '')
    if (
        lease.get('expires_at', 0) <= now()
        or lease.get('user_id') != who['id']
        or not secrets.compare_digest(str(lease.get('token_hash', '')), _digest(lease_token))
        or lease.get('session') != session_hdr
    ):
        raise model.ElearningError('Your editing turn has expired. Click Resume Editing to continue.', 409)
    revision = body.get('base_revision')
    if type(revision) is not int or revision != exp.get('revision', 1):
        raise model.ElearningError('A newer version was saved by a collaborator. Reload before saving.', 409)


def accessible_expeditions(runtime, *, trash=None):
    """Every course this account may open. Its owner's trashed courses go to the `trash` list instead."""
    user = identity(runtime, required=True)
    db = _store(runtime)
    email = _verified_member_email(user)
    academy = current_app.config.get('XPED_ACADEMY')
    can_create = _can_author(runtime, user, db)
    # The Academy folder selector includes the owner's whole library, including transfers.
    limit = None if academy else 200
    # Read only the card fields. A course whose stored summary matches its revision
    # stands in with its outline; any other course is read in full once.
    owned = (db.stream('elearning_expeditions', 'owner_uid', user['uid'], limit=limit, fields=LIBRARY_FIELDS)
             if can_create else ())
    shared = (db.stream('elearning_expeditions', 'member_emails', email, 'array_contains', limit=limit,
                        fields=LIBRARY_FIELDS) if email else ())

    def role_for(exp):
        if exp.get('copying') or exp.get('trashedAt') or (exp.get('deleted') and exp.get('owner_uid') != user['uid']):
            return None
        role = 'owner' if exp.get('owner_uid') == user['uid'] else (exp.get('members') or {}).get(email)
        if role not in ('owner', 'edit', 'translate') or (role == 'owner' and not can_create):
            return None
        return role

    def permitted():
        seen = set()
        # Each request completes a few older courses, so every library catches up without a migration.
        backfills = SUMMARY_BACKFILLS if academy else 0
        for exp in chain(owned, shared):
            eid = exp.get('id') or exp.get('_id')
            # A course whose erasing was interrupted stays in the trash until it is gone.
            if trash is not None and exp.get('trashedAt') and exp.get('owner_uid') == user['uid']:
                trash.append(exp)
            if not eid or eid in seen or not role_for(exp):
                continue
            summary = current_summary(exp)
            if summary is not None:
                exp = {**exp, 'modules': summary['outline']}
            else:
                full = db.get(_exp_path(eid))
                if not full:
                    continue
                exp = dict(full, _id=eid)
                if backfills and role_for(exp):
                    backfills -= 1
                    _remember_summary(db, eid, exp)
            role = role_for(exp)
            if not role:
                continue
            seen.add(eid)
            yield eid, exp, role

    return user, db, can_create, permitted()


def list_expeditions(runtime):
    academy = current_app.config.get('XPED_ACADEMY')
    trashed = []
    user, db, can_create, courses = accessible_expeditions(runtime, trash=trashed)
    items = []
    for _, exp, role in courses:
        card = _summary_card(exp, role)
        if role == 'owner' and academy:
            card['folderId'] = exp.get('folder_id', '')
        items.append(card)
    items.sort(key=lambda x: x.get('updatedAt', 0), reverse=True)
    capabilities = {'canCreate': can_create} if academy else {}
    if academy and can_create and trashed:
        from lecture_processor.services import academy_trash
        academy_trash.erase_expired(db, user['uid'], trashed)
        capabilities['trash'] = sorted(map(academy_trash.summary, trashed), key=lambda c: c['trashedAt'], reverse=True)
    if academy and can_create:
        folders = db.list(f"academy_users/{user['uid']}/folders", limit=None)
        capabilities['folders'] = sorted((
            {'id': folder['_id'], 'name': folder['name'], 'deleting': bool(folder.get('deleting')), 'pinned': bool(folder.get('pinned'))}
            for folder in folders
        ), key=lambda folder: (folder['name'].casefold(), folder['id']))
    return jsonify(expeditions=items, storageAvailable=book_storage.configured(),
                   studioAdmin=_is_studio_admin(runtime, user), **capabilities)


def _insert_expedition(runtime, user, db, doc, *, source_id=None):
    if not doc.get('copying') and model.media_ids(doc):
        raise model.ElearningError('Create the expedition before attaching uploaded media.', 400)
    if current_app.config.get('XPED_ACADEMY'):
        # Version history counts edits from here; sharing and team changes later are no edits.
        doc['_editedAt'] = doc['created_at']

    with_summary(doc)

    def insert(tx):
        academy = current_app.config.get('XPED_ACADEMY')
        _require_author(runtime, user, tx)
        if source_id and academy:
            # The caller already read the source content. Recheck only its permission.
            access(runtime, source_id, 'edit', unit=tx, course_fields=())
        owner = doc['owner_uid']
        # The Academy never writes users/{uid}; its deletion marker is authoritative.
        profile = {} if academy else tx.get('users/' + owner) or {}
        deleting = tx.get(lifecycle.ACCOUNT_DELETIONS_COLLECTION + '/' + owner) or {}
        if profile.get('account_status') in ('deleting', 'deleted') or (deleting and deleting.get('status') != 'cancelled'):
            raise model.ElearningError('This account is being removed.', 409)
        tx.put(_exp_path(doc['id']), doc)
        tx.put('elearning_share_index/' + doc['share']['token'], {
            'expedition_id': doc['id'], 'updated_at': doc['updated_at'],
        })
    db.atomic(insert)


def preview_import(runtime):
    _require_author(runtime, identity(runtime, required=True))
    raw = payload()
    if not isinstance(raw.get('modules'), list):
        raise model.ElearningError('Choose an expedition JSON file containing a list of stations.', 400)
    for module in raw['modules']:
        if not isinstance(module, dict) or not isinstance(module.get('steps'), list):
            raise model.ElearningError('Each imported station must contain a list of steps.', 400)
        for step in module['steps']:
            if not isinstance(step, dict) or not isinstance(step.get('blocks'), list):
                raise model.ElearningError('Each imported step must contain a list of blocks.', 400)
    course = model.validate_authored_expedition(raw, unique_ids=True, academy=current_app.config.get('XPED_ACADEMY'))
    if model.media_ids(course):
        raise model.ElearningError('This JSON references uploaded files. Duplicate the original expedition to include its media, or remove these references before importing.', 400)
    return jsonify(title=course['title'], enabledLanguages=course['enabledLanguages'],
                   stationCount=len(course['modules']), stepCount=sum(len(module['steps']) for module in course['modules']))


def create_expedition(runtime):
    user = identity(runtime, required=True)
    _require_author(runtime, user)
    raw = payload()
    if raw.get('modules') is not None or raw.get('startPage') is not None:
        academy = current_app.config.get('XPED_ACADEMY')
        normalized = model.validate_authored_expedition(raw, unique_ids=academy, keep_title=academy, academy=academy)
    else:
        title = str(raw.get('title') or 'xPEDitie Pijn — Nieuw ontwerp')
        if len(title.strip()) > 200:
            raise model.ElearningError('Use at most 200 characters for the expedition title.', 400)
        normalized = model.build_default_expedition(
            title=title,
            default_lang=str(raw.get('defaultLanguage') or 'nl'),
        )
        if raw.get('deliveryMode') in model.VALID_DELIVERY_MODES:
            normalized['deliveryMode'] = raw['deliveryMode']
        if current_app.config.get('XPED_ACADEMY'):
            normalized['defaultLanguage'] = 'de' if raw.get('defaultLanguage') == 'de' else 'nl'
            normalized['enabledLanguages'] = ['nl', 'de']
            normalized = model.with_feedback_defaults(normalized)
    eid = model.new_id('exp')
    share_token = 'xped-' + secrets.token_urlsafe(12).replace('-', '').replace('_', '')[:14]
    ts = now()
    doc = {
        **normalized,
        'id': eid,
        'owner_uid': user['uid'],
        'owner_email': str(user.get('email', '') or '').strip().lower(),
        'members': {},
        'member_emails': [],
        'share': {
            'enabled': False,
            'token': share_token,
            'collectResponses': False,
            'showPeerResults': False,
            'collectPilotFeedback': False,
            'pausedMessage': _default_paused_message(),
        },
        'revision': 1,
        'created_at': ts,
        'updated_at': ts,
        'deleted': False,
        'lease': {},
    }
    db = _store(runtime)
    _insert_expedition(runtime, user, db, doc)
    drawings = _keep_drawings(db, doc, None)
    return jsonify(expedition=_public_studio_view(doc, 'owner'), **drawings), 201


def _keep_drawings(db, course, before):
    """An Academy course's new and changed drawings also go to the shared library. Never fails the request."""
    if current_app.config.get('XPED_ACADEMY'):
        from lecture_processor.services import academy_drawing_library
        result = academy_drawing_library.keep_saved(db, course, before)
        if result:
            return {'drawingRetention': result}
    return {}


def _keep_version(unit, expedition_id, before, after):
    """Academy only: keep the last autosave of each edited hour before the next change."""
    if current_app.config.get('XPED_ACADEMY'):
        from lecture_processor.services import academy_versions
        academy_versions.keep(unit, expedition_id, before, after)


def _erase_with_drawings(db):
    """Academy only: a course's drawings go to the shared library before the course is erased."""
    if not current_app.config.get('XPED_ACADEMY'):
        return None
    from lecture_processor.services import academy_drawing_library
    return lambda course: academy_drawing_library.keep_before_erase(db, course)


def _default_paused_message():
    # Academy learners see their own language's pause notice unless an author writes one.
    return '' if current_app.config.get('XPED_ACADEMY') else LEGACY_PAUSED_MESSAGE


def get_expedition(runtime, expedition_id: str):
    _, exp, role, _, grant_lang = access(runtime, expedition_id, required='translate')
    return jsonify(expedition=_public_studio_view(exp, role, grant_lang), storageAvailable=book_storage.configured())


def revision(runtime, expedition_id: str):
    updates = current_app.extensions.get('academy_editor_updates')
    mode = request.headers.get('X-Xped-Follow')
    if updates and request.method == 'GET' and mode in ('read', 'hold') and request.headers.get('X-Elearning-Session'):
        reply = updates.follow(expedition_id, mode, lambda: _editor_revision(runtime, expedition_id, mode))
        reply['checkAfterMs'] = academy_limits.editor_poll_delay(reply['checkAfterMs'])
        return jsonify(reply)
    _, exp, _, _, _ = access(runtime, expedition_id, required='translate',
                             course_fields=('revision', 'updated_at', 'lease'))
    return jsonify(_revision_view(exp))


def _editor_revision(runtime, expedition_id, mode):
    db, exp, role, who, grant_lang = access(runtime, expedition_id, required='edit',
                                            course_fields=('revision', 'updated_at', 'lease'))
    # As in get_expedition, load the whole document only after authorisation.
    # Return it in this response to save a round trip, and only to a reader behind the saved version.
    known = request.headers.get('X-Xped-Revision')
    behind = mode == 'read' and known and known != str(exp.get('revision', 1))
    if behind:
        latest = db.get(_exp_path(expedition_id))
        if model.course_unavailable(latest):
            raise model.ElearningError('This expedition is unavailable.', 404)
        # A sharing or ownership change can race the projected read. Let the next check
        # authorize again before returning content under a possibly different role.
        if any(latest.get(key) != exp.get(key) for key in _ACCESS_FIELDS):
            raise model.ElearningError('You do not have access to this expedition.', 403)
        exp = model.with_feedback_defaults(latest)
    result = _revision_view(exp)
    if behind:
        result['expedition'] = _public_studio_view(exp, role, grant_lang)
    lease = exp.get('lease') or {}
    result['same_account'] = bool(result['editor'] and lease.get('user_id') == who['id'])
    result['held_here'] = result['same_account'] and lease.get('session') == request.headers.get('X-Elearning-Session')
    shared = role == 'edit' or 'edit' in (exp.get('members') or {}).values()
    return result, shared


def _revision_view(exp):
    lease = exp.get('lease') or {}
    editor = {
        'name': lease.get('name', ''),
        'expires_at': lease.get('expires_at', 0),
        'updated_at': lease.get('updated_at', 0),
    } if lease.get('expires_at', 0) > now() else None
    return dict(revision=exp.get('revision', 1), updatedAt=exp.get('updated_at', 0), editor=editor)


def lease(runtime, expedition_id: str):
    token = secrets.token_urlsafe(24)
    path = _exp_path(expedition_id)

    def txn(unit):
        # One projected read authorizes the caller and reads the lease; the write
        # replaces only the lease field instead of the whole course.
        _, current, _, who, _ = access(runtime, expedition_id, 'edit', unit=unit,
                                       course_fields=('lease', 'revision'))
        body = payload()
        action = str(body.get('action') or 'acquire').strip()
        session_hdr = str(request.headers.get('X-Elearning-Session', '') or '').strip()
        if not session_hdr or len(session_hdr) > 120:
            raise model.ElearningError('Missing editing session header.', 400)
        cur_lease = current.get('lease') or {}
        active = cur_lease.get('expires_at', 0) > now()
        is_mine = active and cur_lease.get('user_id') == who['id'] and cur_lease.get('session') == session_hdr
        if action == 'release':
            # A page that names the turn it held gives back only that one, not a later turn of the same tab.
            given = body.get('lease_token')
            if is_mine and (given is None or secrets.compare_digest(
                    str(cur_lease.get('token_hash', '')), _digest(str(given)))):
                unit.update_fields(path, {'lease': {}})
                return {'released': True, '_changed': True, 'revision': current.get('revision', 1)}
            return {'released': True, 'revision': current.get('revision', 1)}
        if active and not is_mine and not body.get('takeover'):
            return {
                'granted': False,
                'same_account': cur_lease.get('user_id') == who['id'],
                'editor': {
                    'name': cur_lease.get('name', 'Collaborator'),
                    'expires_at': cur_lease.get('expires_at', 0),
                    'updated_at': cur_lease.get('updated_at', 0),
                },
                'revision': current.get('revision', 1),
            }
        ts_now = now()
        expires_at = ts_now + LEASE_SECONDS
        unit.update_fields(path, {'lease': {
            'user_id': who['id'],
            'name': who['name'],
            'session': session_hdr,
            'token_hash': _digest(token),
            'updated_at': ts_now,
            'expires_at': expires_at,
        }})
        return {
            'granted': True,
            '_changed': not is_mine,
            'lease_token': token,
            'expires_at': expires_at,
            'revision': current.get('revision', 1),
        }

    result = _store(runtime).atomic(txn)
    if result.pop('_changed', False):
        academy_editor_updates.changed(expedition_id, turn=True)
    return jsonify(result)


def _once(cache, compute):
    """Compute a request-derived value once, even if Firestore retries the transaction."""
    if 'value' not in cache:
        cache['value'] = compute()
    return cache['value']


def save_expedition(runtime, expedition_id: str):
    validated = {}

    def txn(unit):
        _, current, role, who, _ = access(runtime, expedition_id, 'edit', unit=unit)
        body = payload()
        academy = current_app.config.get('XPED_ACADEMY')
        normalized = _once(validated, lambda: model.validate_authored_expedition(
            body, current, unique_ids=academy, keep_title=academy, academy=academy))
        edited_lang = model.normalize_lang(body.get('editedLanguage') or normalized['defaultLanguage'])
        _assert_lease(current, who, body)
        next_exp = deepcopy(current)
        next_exp.update(normalized)
        elearning_storage.attach_new_media(unit, current, next_exp)
        model.mark_translations_for_review(
            current, next_exp, edited_lang, canonical_source=current_app.config.get('XPED_ACADEMY'), submitted=body,
        )
        next_exp['revision'] = int(current.get('revision', 1)) + 1
        next_exp['updated_at'] = now()
        if current_app.config.get('XPED_ACADEMY'):
            reporting.record_public_revision(next_exp, next_exp['updated_at'])
        _keep_version(unit, expedition_id, current, next_exp)
        unit.put(_exp_path(expedition_id), with_summary(next_exp))
        # The editor may ask for a short answer when the stored course is exactly what it sent.
        unchanged = body.get('compactReply') is True and all(next_exp[key] == body.get(key) for key in normalized)
        return next_exp, role, unchanged, current

    db = _store(runtime)
    try:
        saved, role, unchanged, before = db.atomic(txn)
    except model.CourseSizeLimit as error:
        # The editor names the field and its limit in the author's language.
        return jsonify(error=str(error), error_code=error.code, field=error.field or [], kind=error.kind,
                       limit=error.limit, length=error.length), error.status
    academy_editor_updates.changed(expedition_id)
    # Only drawings that differ from the stored version are looked up, so an autosave costs nothing extra.
    drawings = _keep_drawings(db, saved, before)
    # How full the stored document is, so the editor can say so before saving stops.
    size = {'documentBytes': document_size(saved), 'documentLimit': DOCUMENT_LIMIT, **drawings}
    if unchanged:
        return jsonify(unchanged=True, revision=saved['revision'], updatedAt=saved['updated_at'], **size)
    return jsonify(expedition=_public_studio_view(saved, role), **size)


def delete_expedition(runtime, expedition_id: str):
    user = identity(runtime, required=True)
    db = _store(runtime)
    erase_if = None
    if current_app.config.get('XPED_ACADEMY'):
        from lecture_processor.services import academy_trash

        body = payload() if request.get_data() else {}
        if 'trashedAt' in body:
            trashed_at = body['trashedAt']
        else:
            # Older library pages confirm without a timestamp. Capture the entry this request started on.
            course = db.get(_exp_path(expedition_id), fields=['owner_uid', 'deleted', 'trashedAt']) or {}
            if course.get('owner_uid') == user['uid'] and not (course.get('deleted') or course.get('trashedAt')):
                raise model.ElearningError('Move this expedition to the trash first.', 409)
            trashed_at = course.get('trashedAt')

        def erase_if(course):
            return academy_trash.same_trash_entry(course, trashed_at)

    erased = elearning_storage.delete_expedition(
        db, model.identifier(expedition_id), user['uid'],
        authorize=lambda unit: _require_author(runtime, user, unit), erase_if=erase_if, before_erase=_erase_with_drawings(db),
    )
    if not erased:
        raise model.ElearningError('This trash entry changed. Reopen the trash before erasing the expedition.', 409)
    return jsonify(deleted=True)


def duplicate_expedition(runtime, expedition_id: str):
    user = identity(runtime, required=True)
    _require_author(runtime, user)
    db, exp, _, _, _ = access(runtime, expedition_id, required='edit')
    academy = current_app.config.get('XPED_ACADEMY')
    copy_payload = model.normalize_expedition_payload(exp, academy=academy)
    if academy:
        model.require_unique_structure(copy_payload)
        options = request_json()
        german = isinstance(options, dict) and options.get('interfaceLanguage') == 'de'
        copy_payload['title'] = (('Kopie von ' if german else 'Kopie van ') + copy_payload['title'])[:200]
    else:
        copy_payload['title'] = (copy_payload['title'] + ' (Copy)')[:200]
    copy_payload['localizedTitle'][copy_payload['defaultLanguage']] = copy_payload['title']
    new_eid = model.new_id('exp')
    share_token = 'xped-' + secrets.token_urlsafe(12).replace('-', '').replace('_', '')[:14]
    ts = now()
    doc = {
        **copy_payload,
        'id': new_eid,
        'owner_uid': user['uid'],
        'owner_email': str(user.get('email', '') or '').strip().lower(),
        'members': {},
        'member_emails': [],
        'share': {
            'enabled': False,
            'token': share_token,
            'collectResponses': False,
            'showPeerResults': False,
            'collectPilotFeedback': False,
            'pausedMessage': _default_paused_message(),
        },
        'revision': 1,
        'created_at': ts,
        'updated_at': ts,
        'deleted': False,
        'lease': {},
    }
    asset_ids = model.media_ids(doc)
    if asset_ids:
        doc['copying'] = True
    _insert_expedition(runtime, user, db, doc, source_id=expedition_id)
    if asset_ids:
        try:
            def authorize_copy(unit):
                access(runtime, expedition_id, 'edit', unit=unit, course_fields=())
                _require_author(runtime, user, unit)

            cloned = {}
            for source_id in asset_ids:
                original = db.get('elearning_assets/' + source_id)
                if not original or original['expedition_id'] != expedition_id:
                    raise model.ElearningError('A referenced media file is unavailable.', 409)
                aid = model.new_id('ast')
                ext = original['path'].rsplit('.', 1)[-1]
                meta = {**original, 'id': aid, 'expedition_id': new_eid, 'uploaded_by': user['uid'],
                        'created_at': ts, 'path': f'elearning/{new_eid}/{aid}.{ext}'}
                elearning_storage.store_asset(db, meta, elearning_storage.read_asset(db, original),
                                             authorize=authorize_copy if current_app.config.get('XPED_ACADEMY') else None)
                cloned[source_id] = aid
            def publish_copy(unit):
                _require_author(runtime, user, unit)
                access(runtime, expedition_id, 'edit', unit=unit, course_fields=())
                copy = unit.get(_exp_path(new_eid))
                if not copy or copy.get('deleted'):
                    raise model.ElearningError('This copy is no longer available.', 409)
                for ref in model.media_refs(copy):
                    if isinstance(ref, dict) and ref.get('kind') == 'asset':
                        ref['assetId'] = cloned[ref['assetId']]
                copy.pop('copying', None)
                unit.put(_exp_path(new_eid), with_summary(copy))
                return copy
            doc = db.atomic(publish_copy)
        except Exception:
            elearning_storage.delete_expedition(db, new_eid, user['uid'])
            raise
    # A copy holds the drawings of its original, whose entries already hold their code.
    result = {'expedition': _public_studio_view(doc, 'owner')}
    if academy:
        result['summary'] = {**_summary_card(doc, 'owner'), 'folderId': doc.get('folder_id', '')}
    return jsonify(result), 201


def _is_studio_admin(runtime, user):
    if not runtime.is_admin_user(user):
        return False
    if runtime.XPED_STUDIO_ADMIN_UID:
        return user['uid'] == runtime.XPED_STUDIO_ADMIN_UID
    if runtime.ADMIN_UIDS:
        return runtime.ADMIN_UIDS == {user['uid']}
    email = _verified_member_email(user)
    return bool(email and runtime.ADMIN_EMAILS == {email})


def _require_studio_admin(runtime):
    user = identity(runtime, required=True)
    if not _is_studio_admin(runtime, user):
        raise model.ElearningError('Studio admin access is required.', 403)
    return user


def academy_authors(runtime):
    admin = _require_studio_admin(runtime)
    db = _store(runtime)
    if request.method == 'GET':
        invites = db.list('academy_authors', limit=None, fields=['email'])
        admin_email = _verified_member_email(admin)
        return jsonify(authors=sorted(row['email'] for row in invites if row['email'] != admin_email))
    request.max_content_length = 4096
    body = payload()
    email = model.safe_email(body.get('email'))
    if email == _verified_member_email(admin):
        raise model.ElearningError('The Studio administrator already has author access.', 400)
    if body.get('action') == 'grant':
        def grant(tx):
            _allow_invitation(runtime, tx, email)
            tx.put(_author_key(email), {'email': email})
        db.atomic(grant)
    elif body.get('action') == 'revoke':
        db.delete(_author_key(email))
    else:
        raise model.ElearningError('Choose grant or revoke.', 400)
    return jsonify(ok=True)


def studio_statistics(runtime):
    user = _require_studio_admin(runtime)
    db = _store(runtime)
    courses = db.list('elearning_expeditions', 'owner_uid', user['uid'], limit=None,
                      fields=['id', 'title', 'deleted', 'copying', 'trashedAt', '_statisticsReset'])
    rows = []
    for course in courses:
        if model.course_unavailable(course):
            continue
        eid = course['_id']
        field, value = reporting.response_scope({**course, 'id': eid})
        course_filter = [(field, '==', value)]
        completed = db.count('elearning_responses', [*course_filter, ('completed', '==', True)])
        sessions = db.count('elearning_responses', course_filter)
        rows.append({'id': eid, 'title': course.get('title') or 'Untitled Expedition',
                     'sessions': sessions, 'completed': completed})
    return jsonify(courses=sorted(rows, key=lambda row: row['title'].casefold()),
                   sessions=sum(row['sessions'] for row in rows), completed=sum(row['completed'] for row in rows))


def export_course_content(runtime, expedition_id: str):
    _, course, _, _, _ = access(runtime, expedition_id, required='edit')
    # The authoring schema is the allowlist, including hidden draft stations and translations.
    titles = dict(course.get('localizedTitle') or {})
    lang = course.get('defaultLanguage', 'nl')
    titles[lang] = course.get('title') or titles.get(lang) or 'Untitled Expedition'
    raw = {**course, 'title': titles}
    academy = current_app.config.get('XPED_ACADEMY')
    try:
        content = model.validate_authored_expedition(raw, academy=academy)
        exceeds_limits = False
    except model.CourseSizeLimit:
        content = model.normalize_stored_for_export(raw, academy=academy)
        exceeds_limits = True
    excluded_uploads = len(model.media_ids(content))
    for ref in model.media_refs(content):
        if isinstance(ref, dict) and ref.get('kind') == 'asset':
            ref.update(model.safe_media_ref(None))
    for module in content['modules']:
        for step in module['steps']:
            step.pop('authorNotes', None)
            for block in step['blocks']:
                if block['type'] == 'custom_visual':
                    block['data'].pop('agentBrief', None)
                    block['data'].pop('slotId', None)
    # A localized title is accepted by the import API. Avoid dropping translated course titles.
    content['title'] = content.pop('localizedTitle')
    if exceeds_limits:
        # An oversized author note or design brief was removed from this download.
        # Only flag the material if its portable fields still exceed an import limit.
        try:
            model.validate_authored_expedition(content, academy=academy)
            exceeds_limits = False
        except model.CourseSizeLimit:
            pass
    return jsonify(course=content, excludedUploads=excluded_uploads, exceedsImportLimits=exceeds_limits)


def _take_member_undo(course, email):
    """Pop only this member's undo and expire old undo records on the same write."""
    entries = course.get('_memberUndo') or {}
    if 'nonce' in entries:  # Accept a short-lived marker issued by the previous format.
        entries = {entries['email']: entries}
    current = now()
    active = {key: value for key, value in entries.items() if value['until'] >= current}
    marker = active.pop(_digest(email), {})
    if active:
        course['_memberUndo'] = active
    else:
        course.pop('_memberUndo', None)
    return marker


def sharing(runtime, expedition_id: str, *, admin=False):
    if admin:
        _require_studio_admin(runtime)
    if request.method != 'POST':
        db, exp, role, _, _ = access(runtime, expedition_id, required='owner' if admin else 'edit',
                                     course_fields=('id', 'share', 'deliveryMode', '_statisticsReset'))
        academy = current_app.config.get('XPED_ACADEMY')
        if academy and request.args.get('groupCounts') == '1':
            if role != 'owner':
                raise model.ElearningError('You do not have access to this expedition.', 403)
            # One projection for all groups. Use the report's current statistics generation,
            # legacy meeting detection and merges, without reading any participant answers.
            counts = Counter()
            slugs = {group['slug'] for group in model.normalize_cohort_groups((exp.get('share') or {}).get('groups'))
                     if not group.get('mergedInto') and not group.get('archived')}
            if exp.get('deliveryMode') != 'presentation' and slugs:
                rows = db.stream('elearning_responses', *reporting.response_scope(exp), limit=None,
                                 fields=_MEETING_FIELDS)
                counts.update(row['cohort'] for row in reporting.iter_placed_rows(exp, rows)
                              if not row['meeting'] and row['cohort'] in slugs)
            return jsonify(groupCounts=dict(counts))
        if academy:
            # Revoked links are kept for Undo. Stream past them so every active link stays manageable.
            links = db.stream('elearning_grants', 'expedition_id', expedition_id, limit=None) if role == 'owner' else ()
        else:
            links = db.list('elearning_grants', 'expedition_id', expedition_id)
        grants = [
            {
                'id': g['id'],
                'role': _grant_role(g),
                'targetLanguage': g.get('target_language', 'de'),
                'label': g.get('label', ''),
                'revoked': bool(g.get('revoked')),
                'createdAt': g.get('created_at', 0),
                'lastOpenedAt': g.get('last_opened_at', 0),
                'urlPath': _grant_path(g['token']) if not g.get('revoked') else '',
            }
            for g in links
            if not g.get('revoked') and not (academy and g.get('target_language') == 'en')
        ]
        members = [{'email': em, 'role': r} for em, r in sorted((exp.get('members') or {}).items())]
        share = dict(exp.get('share') or {})
        share['collectResponses'] = model.collects_responses(share)
        share['groups'] = model.normalize_cohort_groups(share.get('groups'))
        return jsonify(share=share, members=members if role == 'owner' else [], grants=grants if role == 'owner' else [])

    def change(unit):
        _, exp, _, _, _ = access(runtime, expedition_id, 'owner', unit=unit)
        body = payload()
        action = str(body.get('action') or 'update_public').strip()
        if action == 'update_public':
            share = dict(exp.get('share') or {})
            previous = model.response_collection_options(share)
            share['collectResponses'] = previous['collectResponses']
            if 'collectResponses' in body:
                if type(body['collectResponses']) is not bool:
                    raise model.ElearningError('Choose a response collection setting.', 400)
                share['collectResponses'] = body['collectResponses']
            if 'enabled' in body:
                share['enabled'] = bool(body['enabled'])
            if 'showPeerResults' in body:
                share['showPeerResults'] = bool(body['showPeerResults'])
            if 'collectPilotFeedback' in body:
                share['collectPilotFeedback'] = bool(body['collectPilotFeedback'])
            if 'allowStepComments' in body:
                share['allowStepComments'] = bool(body['allowStepComments'])
            if current_app.config.get('XPED_ACADEMY') and ('groupChange' in body or 'groups' in body):
                group_changes = body.get('groupChange', {'groups': body.get('groups')})
                changes, _ = _apply_group_changes(unit, exp, expedition_id, group_changes,
                                                  allow_pause=exp.get('deliveryMode') != 'presentation')
                share.update(changes)
            elif 'groups' in body:
                share['groups'] = model.normalize_cohort_groups(body['groups'], strict=True)
            # Group names and links only label sessions. Changing them must not
            # invalidate the consent of learners who are already responding.
            current = model.response_collection_options(share)
            if {**current, 'groups': None} != {**previous, 'groups': None}:
                share['collectionVersion'] = secrets.token_urlsafe(12)
            if 'pausedMessage' in body:
                share['pausedMessage'] = model.safe_text(body['pausedMessage'], 400)
            if body.get('rotateToken'):
                if current_app.config.get('XPED_ACADEMY') and body.get('confirmTitle') != exp.get('title'):
                    raise model.ElearningError('Typ de huidige titel van de expeditie om de link te vernieuwen.', 409)
                old_token = share.get('token', '')
                new_token = 'xped-' + secrets.token_urlsafe(12).replace('-', '').replace('_', '')[:14]
                share['token'] = new_token
                if old_token:
                    unit.delete('elearning_share_index/' + old_token)
                unit.put('elearning_share_index/' + new_token, {'expedition_id': expedition_id, 'updated_at': now()})
            first_publication = share.get('enabled') and not (exp.get('share') or {}).get('enabled')
            exp['share'] = share
            if current_app.config.get('XPED_ACADEMY') and first_publication:
                reporting.record_public_revision(exp, now())
            exp['updated_at'] = now()
            unit.put(_exp_path(expedition_id), exp)
            return jsonify(share=share)

        if action == 'restore_member':
            email = model.safe_email(body.get('email'))
            marker = _take_member_undo(exp, email)
            if not marker or marker['nonce'] != body.get('undo'):
                raise model.ElearningError('Deze wijziging kan niet meer ongedaan worden gemaakt.', 409)
            _allow_invitation(runtime, unit, email)
            members = dict(exp.get('members') or {})
            if email in members or len(members) >= 20:
                raise model.ElearningError('De toegangsrechten zijn gewijzigd.', 409)
            members[email] = marker['role']
            exp.update(members=members, member_emails=sorted(members), updated_at=now())
            unit.put(_exp_path(expedition_id), exp)
            return jsonify(restored=True)

        if action == 'add_member':
            email = model.safe_email(body.get('email'))
            _allow_invitation(runtime, unit, email)
            member_role = str(body.get('role') or 'edit').strip()
            if member_role not in ('edit', 'translate'):
                raise model.ElearningError('Role must be edit or translate.', 400)
            members = dict(exp.get('members') or {})
            if len(members) >= 20 and email not in members:
                raise model.ElearningError('Maximum 20 collaborators per expedition.', 400)
            _take_member_undo(exp, email)
            members[email] = member_role
            exp['members'] = members
            exp['member_emails'] = sorted(members.keys())
            exp['updated_at'] = now()
            unit.put(_exp_path(expedition_id), exp)
            return jsonify(members=[{'email': em, 'role': r} for em, r in sorted(members.items())])

        if action == 'remove_member':
            email = model.safe_email(body.get('email'))
            members = dict(exp.get('members') or {})
            previous_role = members.pop(email, None)
            marker = _take_member_undo(exp, email)
            if previous_role and current_app.config.get('XPED_ACADEMY'):
                marker = {'role': previous_role, 'nonce': secrets.token_urlsafe(16), 'until': now() + 12}
            if marker:
                exp.setdefault('_memberUndo', {})[_digest(email)] = marker
            exp['members'] = members
            exp['member_emails'] = sorted(members.keys())
            exp['updated_at'] = now()
            unit.put(_exp_path(expedition_id), exp)
            return jsonify(members=[{'email': em, 'role': r} for em, r in sorted(members.items())], undo=marker.get('nonce', ''))

        if action == 'create_grant':
            grant_role = str(body.get('role') or 'translate').strip()
            if current_app.config.get('XPED_ACADEMY') and grant_role != 'translate':
                # An anonymous link must never open the learner responses an editor can export.
                raise model.ElearningError('Invite links can only grant translation access.', 400)
            if grant_role not in ('translate', 'edit'):
                raise model.ElearningError('Grant role must be translate or edit.', 400)
            academy = current_app.config.get('XPED_ACADEMY')
            source_lang = model.normalize_lang(exp.get('defaultLanguage', 'nl'))
            target_lang = model.normalize_lang(
                body.get('targetLanguage') or ('nl' if academy and source_lang == 'de' else 'de'))
            _check_translation_language(target_lang)
            if academy and target_lang == source_lang:
                # Such a link could never save anything.
                raise model.ElearningError('Translators can only change the translation, not the source language.', 400)
            label = model.safe_text(body.get('label') or f'{target_lang.upper()} Editor', 80).strip()
            gid = model.new_id('grt')
            raw_token = secrets.token_urlsafe(24)
            grant_doc = {
                'id': gid,
                'expedition_id': expedition_id,
                'role': grant_role,
                'target_language': target_lang,
                'label': label,
                'token': raw_token,
                'token_hash': _digest(raw_token),
                'revoked': False,
                'created_at': now(),
            }
            unit.put('elearning_grants/' + gid, grant_doc)
            unit.put('elearning_grant_tokens/' + _digest(raw_token), {'grant_id': gid, 'expedition_id': expedition_id})
            return jsonify(grant={
                'id': gid,
                'role': grant_role,
                'targetLanguage': target_lang,
                'label': label,
                'urlPath': _grant_path(raw_token),
            }), 201

        if action in ('revoke_grant', 'restore_grant'):
            gid = model.identifier(body.get('grantId'), 'grant id')
            grant = unit.get('elearning_grants/' + gid)
            if not grant or grant.get('expedition_id') != expedition_id:
                raise model.ElearningError('Invite link not found.', 404)
            if action == 'restore_grant':
                if not grant.get('revoked') or not grant.get('undo') or grant['undo'] != body.get('undo') or grant.get('undo_until', 0) < now():
                    raise model.ElearningError('Deze wijziging kan niet meer ongedaan worden gemaakt.', 409)
                grant.update(revoked=False)
                grant.pop('undo', None)
                grant.pop('undo_until', None)
                unit.put('elearning_grants/' + gid, grant)
                unit.put('elearning_grant_tokens/' + grant['token_hash'], {'grant_id': gid, 'expedition_id': expedition_id})
                return jsonify(restored=True)
            nonce = ''
            grant.pop('undo', None)
            grant.pop('undo_until', None)
            if current_app.config.get('XPED_ACADEMY') and not grant.get('revoked'):
                nonce = secrets.token_urlsafe(16)
                grant.update(undo=nonce, undo_until=now() + 12)
            grant['revoked'] = True
            unit.put('elearning_grants/' + gid, grant)
            if grant.get('token_hash'):
                unit.delete('elearning_grant_tokens/' + grant['token_hash'])
            return jsonify(revoked=True, undo=nonce)

        raise model.ElearningError('Unsupported sharing action.', 400)

    result = _store(runtime).atomic(change)
    if payload().get('action') in ('remove_member', 'add_member', 'restore_member'):
        academy_editor_updates.changed(expedition_id, turn=True)
    return result


def exchange_grant(runtime):
    body = payload()
    raw_token = str(body.get('token') or '').strip()
    if len(raw_token) < 16 or len(raw_token) > 128:
        raise model.ElearningError('This translator link is invalid.', 404)
    db = _store(runtime)
    idx = db.get('elearning_grant_tokens/' + _digest(raw_token))
    if not idx:
        raise model.ElearningError('This translator link is invalid or has been revoked.', 404)
    grant = db.get('elearning_grants/' + model.identifier(idx['grant_id'], 'grant'))
    if not grant or grant.get('revoked'):
        raise model.ElearningError('This translator link has been revoked.', 410)
    _check_translation_language(grant.get('target_language'))
    if current_app.config.get('XPED_ACADEMY') and now() - grant.get('last_opened_at', 0) >= 3600:
        def stamp(unit):
            path = 'elearning_grants/' + grant['id']
            latest = unit.get(path)
            if not latest or latest.get('revoked'):
                raise model.ElearningError('This translator link has been revoked.', 410)
            if now() - latest.get('last_opened_at', 0) >= 3600:
                latest['last_opened_at'] = now()
                unit.put(path, latest)
        db.atomic(stamp)
    guest_name = model.safe_text(body.get('name') or grant.get('label') or 'Translator', 60)
    signed = _grant_serializer().dumps({
        'grant': grant['id'],
        'guest': 'guest_' + secrets.token_hex(6),
        'name': guest_name,
    })
    return jsonify(
        accessToken=signed,
        expeditionId=grant['expedition_id'],
        role=_grant_role(grant),
        targetLanguage=grant.get('target_language', 'de'),
    )


def save_translations(runtime, expedition_id: str):
    before = []

    def txn(unit):
        _, current, role, _, grant_lang = access(runtime, expedition_id, 'translate', unit=unit)
        body = payload()
        target_lang = model.normalize_lang(body.get('targetLanguage') or grant_lang or 'de', '')
        if not target_lang:
            raise model.ElearningError('Choose a valid target language (nl, en, or de).', 400)
        _check_translation_language(target_lang)
        if grant_lang and target_lang != grant_lang:
            raise model.ElearningError(f'This translator link is scoped to {grant_lang.upper()}.', 403)
        if body.get('modules') is not None or body.get('startPage') is not None:
            raise model.ElearningError('Translation saves only accept textUpdates and mediaUpdates.', 403)
        _check_translation_target(current, role, target_lang)
        text_updates = body.get('textUpdates') if isinstance(body.get('textUpdates'), dict) else {}
        media_updates = body.get('mediaUpdates') if isinstance(body.get('mediaUpdates'), dict) else {}
        academy = current_app.config.get('XPED_ACADEMY')
        reviews = body.get('reviewUpdates') if academy else None
        if academy:
            conflicts = model.translation_conflicts(current, target_lang, text_updates, media_updates, body.get('originals'),
                                                    reviews=reviews)
            if any(conflicts.values()):
                return current, role, grant_lang, conflicts, False
        patched = model.apply_translation_patch(
            current, target_lang, text_updates, media_updates, canonical_source=academy, reviews=reviews,
        )
        before.append(current)
        if current_app.config.get('XPED_ACADEMY') and patched == current:
            return current, role, grant_lang, None, True
        elearning_storage.attach_new_media(unit, current, patched)
        patched['revision'] = int(current.get('revision', 1)) + 1
        patched['updated_at'] = now()
        if current_app.config.get('XPED_ACADEMY'):
            reporting.record_public_revision(patched, patched['updated_at'])
        _keep_version(unit, expedition_id, current, patched)
        unit.put(_exp_path(expedition_id), with_summary(patched))
        return patched, role, grant_lang, None, False

    saved, role, grant_lang, conflicts, unchanged = _store(runtime).atomic(txn)
    if not conflicts and not unchanged:
        academy_editor_updates.changed(expedition_id)
    drawings = {}
    if not conflicts and not unchanged and not grant_lang and media_updates_of(payload()):
        # A drawing an author chose for a language also goes to the shared library. Someone with a translator link
        # is no author: the authors keep such a drawing themselves.
        drawings = _keep_drawings(_store(runtime), {**saved, 'id': expedition_id}, before[-1])
    if conflicts:
        # Tabs without drawing baselines cannot compare drawings. Let them show the reload warning and keep their draft.
        legacy_drawing = 'legacyDrawing' in conflicts
        details = {} if legacy_drawing else {'conflicts': conflicts, 'expedition': _public_studio_view(saved, role, grant_lang)}
        if legacy_drawing or payload().get('originals') is None:
            from lecture_processor.blueprints.academy_language import translate as academy_translate
            return jsonify(error=academy_translate('builder.legacyTranslationReload'), **details), 409
        return jsonify(error='Another editor changed this translation. Compare both versions before saving.', **details), 409
    return jsonify(expedition=_public_studio_view(saved, role, grant_lang), **({'unchanged': True} if unchanged else {}), **drawings)


def media_updates_of(body):
    return body.get('mediaUpdates') if isinstance(body, dict) and isinstance(body.get('mediaUpdates'), dict) else {}


def _sheet_reference(exp, target_lang, academy):
    primary = exp.get('defaultLanguage', 'nl')
    if academy and target_lang == primary:
        # A reversed sheet must compare the reference the author actually saw.
        return 'de' if primary == 'nl' else 'nl'
    return primary


def export_translations_csv(runtime, expedition_id: str):
    _, exp, _, _, grant_lang = access(runtime, expedition_id, required='translate')
    source_lang = model.normalize_lang(request.args.get('source', exp.get('defaultLanguage', 'nl')))
    academy = current_app.config.get('XPED_ACADEMY')
    target_lang = model.normalize_lang(request.args.get('target', grant_lang or 'de'))
    if academy:
        source_lang = _sheet_reference(exp, target_lang, academy)
    rows = model.extract_translation_rows(exp, source_lang=source_lang, target_lang=target_lang, canonical_source=academy)
    if academy:
        # Keep the older text for reuse and the two versions for conflict detection.
        for row in rows:
            if row['status'] == 'needs_review':
                row['status'] = 'untranslated'
    csv_data = model.translation_rows_to_csv(rows, target_lang=target_lang, with_versions=academy,
                                              include_german_source=academy and source_lang == 'de')
    filename = f"xped-translations-{expedition_id}-{target_lang}.csv"
    return send_file(
        io.BytesIO(csv_data.encode('utf-8-sig')),
        mimetype='text/csv; charset=utf-8',
        as_attachment=True,
        download_name=filename,
    )


def _uploaded_csv_text():
    if 'file' not in request.files:
        return str(payload().get('csv') or '')
    uploaded_file = request.files['file']
    raw = uploaded_file.read(MAX_TRANSLATION_CSV_BYTES + 1)
    if len(raw) > MAX_TRANSLATION_CSV_BYTES:
        raise RequestEntityTooLarge()
    academy = current_app.config.get('XPED_ACADEMY')
    chosen = (request.form.get('encoding') or uploaded_file.mimetype_params.get('charset') or '').lower()
    codecs = {'utf-8': 'utf-8-sig', 'windows-1252': 'cp1252', 'macintosh': 'mac_roman'}
    has_bom = raw.startswith(b'\xef\xbb\xbf')
    if has_bom:
        encodings = ('utf-8-sig',)  # A UTF-8 declaration takes precedence over a legacy choice.
    elif academy and chosen:
        encodings = ('utf-8', codecs[chosen]) if chosen in codecs else ()
    else:
        encodings = ('utf-8',) if academy else ('utf-8', 'cp1252')
    for encoding in encodings:
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    if academy and not chosen and not has_bom:
        # Older tabs cannot ask which legacy Excel format produced these bytes.
        from lecture_processor.blueprints.academy_language import translate as academy_translate
        raise model.ElearningError(academy_translate('builder.legacyCsvEncoding'), 400)
    raise model.ElearningError('This CSV file could not be read. Export a fresh translation file and try again.', 400)


def import_translations_csv(runtime, expedition_id: str):
    uploaded = {}

    def txn(unit):
        _, current, role, _, grant_lang = access(runtime, expedition_id, 'translate', unit=unit)
        target_lang = model.normalize_lang(request.args.get('target') or (request.form.get('targetLanguage') if request.form else '') or grant_lang or 'de', '')
        _check_translation_language(target_lang)
        if grant_lang and target_lang != grant_lang:
            raise model.ElearningError(f'This translator link is scoped to {grant_lang.upper()}.', 403)
        _check_translation_target(current, role, target_lang)
        # The upload stream can be read only once; keep its rows for a retried transaction.
        academy = current_app.config.get('XPED_ACADEMY')
        updates = _once(uploaded, lambda: model.csv_to_translation_updates(
            _uploaded_csv_text(), target_lang, require_matching_target=academy))
        if not updates:
            raise model.ElearningError('No translation rows found for the target language.', 400)
        current_rows = {}
        ambiguous = set()
        source_lang = _sheet_reference(current, target_lang, academy)
        for row in model.extract_translation_rows(current, source_lang=source_lang, target_lang=target_lang):
            if row['key'] in current_rows:
                ambiguous.add(row['key'])
            current_rows[row['key']] = row
        filtered = {}
        for key, (value, source_version, target_version) in updates.items():
            if academy and target_version and model.csv_field_version(value) == target_version:
                continue  # The spreadsheet did not edit this row.
            if academy and key in ambiguous:
                raise model.ElearningError('This translation refers to more than one course item. Ask an author to correct the duplicated items.', 409)
            row = current_rows.get(key)
            if row is None and not (academy and target_version):
                continue
            saved_cell = sanitize_csv_cell(row['target']) if row else None
            if academy:
                if saved_cell == value and not target_version:
                    continue  # Older exports cannot distinguish a review from a round trip.
                source_changed = source_version and row and source_version != model.csv_field_version(row['source'])
                target_changed = (target_version != model.csv_field_version(saved_cell) if target_version and row else bool(saved_cell))
                if not row or source_changed or (target_changed and saved_cell != value):
                    raise model.ElearningError('A translation in this file changed. Export a fresh CSV and copy your edited cells into it.', 409)
            filtered[key] = row['target'] if value == saved_cell else value
        if not current_rows.keys() & updates.keys():
            raise model.ElearningError('No matching translation keys found in this CSV.', 400)
        if not filtered:
            return current, [], role, grant_lang
        if academy:
            # A second item may still be blank in every language and absent from exported rows.
            model.selected_translation_fields(current, filtered)
        patched = model.apply_translation_patch(
            current, target_lang, filtered, canonical_source=academy,
        )
        patched['revision'] = int(current.get('revision', 1)) + 1
        patched['updated_at'] = now()
        if current_app.config.get('XPED_ACADEMY'):
            reporting.record_public_revision(patched, patched['updated_at'])
        _keep_version(unit, expedition_id, current, patched)
        unit.put(_exp_path(expedition_id), with_summary(patched))
        return patched, list(filtered), role, grant_lang

    saved, applied_keys, role, grant_lang = _store(runtime).atomic(txn)
    if applied_keys:
        academy_editor_updates.changed(expedition_id)
    # Older clients use the count. Academy can also refresh just these fields in undo history.
    details = {'appliedKeys': applied_keys} if current_app.config.get('XPED_ACADEMY') else {}
    return jsonify(expedition=_public_studio_view(saved, role, grant_lang), appliedCount=len(applied_keys), **details)


def upload_asset(runtime, expedition_id: str):
    db, _, _, who, _ = access(runtime, expedition_id, required='translate', course_fields=())
    uploaded = request.files.get('file')
    if not uploaded:
        raise model.ElearningError('Choose an image or audio file to upload.', 400)
    data = uploaded.read(MAX_AUDIO_BYTES + 1)
    content_type = str(uploaded.mimetype or '').lower().split(';')[0].strip()
    aid = model.new_id('ast')
    filename = (uploaded.filename or '').replace('\\', '/').rsplit('/', 1)[-1]
    meta = {'id': aid, 'expedition_id': expedition_id, 'uploaded_by': who['id'], 'created_at': now(),
            'filename': model.safe_text(filename, 120), 'pending_session': _media_session(who)}
    if content_type in ALLOWED_AUDIO_MIMES:
        if not data or len(data) > MAX_AUDIO_BYTES:
            raise model.ElearningError('Choose a non-empty audio file of at most 15 MB.', 413)
        ext = ALLOWED_AUDIO_MIMES[content_type]
        meta.update(kind='audio', content_type=content_type)
    else:
        size_xy, data, _ = book_storage.validate_image(data)
        ext = 'webp'
        meta.update(kind='image', content_type='image/webp', width=size_xy[0], height=size_xy[1])
    meta['path'] = f'elearning/{expedition_id}/{aid}.{ext}'
    # Check course membership and the author's invitation in the same transactions
    # that reserve and publish media, including when access changes mid-upload.
    def authorize_upload(unit):
        if current_app.config.get('XPED_ACADEMY'):
            access(runtime, expedition_id, required='translate', unit=unit, course_fields=())
    elearning_storage.store_asset(db, meta, data, authorize=authorize_upload)
    return jsonify(asset={
        'id': aid,
        'kind': meta['kind'],
        'contentType': meta['content_type'],
        'url': f'/api/elearning/expeditions/{expedition_id}/assets/{aid}',
    }), 201


PUBLIC_ASSET_CACHE_CONTROL = 'private, max-age=31536000, immutable'
# Draft media asks the server on every use: the browser cache must not open it after
# sign-out, for another account on the same computer or for a removed collaborator.
AUTHOR_ASSET_CACHE_CONTROL = 'private, no-cache'


def _cacheable_asset(response, meta, aid, author_metadata):
    # Each upload receives a new asset id and storage never overwrites a path,
    # so the bytes behind an id never change and the id is a strong validator.
    response.set_etag(aid)
    response.headers['Cache-Control'] = AUTHOR_ASSET_CACHE_CONTROL if author_metadata else PUBLIC_ASSET_CACHE_CONTROL
    if author_metadata and meta.get('filename'):
        # The editor reads the file name with a HEAD request that the cached response may answer.
        response.headers['Content-Disposition'] = "inline; filename*=UTF-8''" + quote(meta['filename'], safe='')
    return response


def _serve_asset(db: ElearningStore, expedition_id: str, asset_id: str, *, author_metadata=False):
    aid = model.identifier(asset_id, 'asset id')
    meta = db.get('elearning_assets/' + aid)
    if not meta or meta.get('expedition_id') != expedition_id or not meta.get('ready', True):
        raise model.ElearningError('Asset not found.', 404)
    if request.if_none_match.contains_weak(aid):
        # The browser already holds these bytes: skip the transfer budget and storage read.
        return _cacheable_asset(current_app.response_class(status=304), meta, aid, author_metadata)
    if request.method == 'HEAD':
        response = current_app.response_class(mimetype=meta.get('content_type', 'application/octet-stream'))
        if 'size' in meta:
            response.content_length = meta['size']
        return _cacheable_asset(response, meta, aid, author_metadata)
    try:
        raw = elearning_storage.serve_asset(db, meta, limited=bool(current_app.config.get('XPED_ACADEMY')))
    except elearning_storage.MediaBusy as busy:
        # Storage is slow: the screen asks again in a moment, while live sessions keep their request threads.
        return jsonify(error=str(busy)), busy.status, {'Retry-After': str(elearning_storage.BUSY_RETRY_SECONDS)}
    except BookError as err:
        raise model.ElearningError(str(err), err.status) from err
    response = send_file(io.BytesIO(raw), mimetype=meta.get('content_type', 'application/octet-stream'))
    return _cacheable_asset(response, meta, aid, author_metadata)


def get_asset(runtime, expedition_id: str, asset_id: str):
    db, _, _, _, _ = access(runtime, expedition_id, required='translate', course_fields=())
    return _serve_asset(db, expedition_id, asset_id, author_metadata=True)


def _media_session(who):
    return _digest(who['id'] + '|' + request.headers.get('X-Elearning-Session', ''))


def unused_assets(runtime, expedition_id):
    db, course, _, who, _ = access(runtime, expedition_id, required='edit')
    used = model.media_ids(course)
    session = _media_session(who)
    candidates = []
    for asset in db.list('elearning_assets', 'expedition_id', expedition_id, limit=None):
        if asset['id'] not in used and elearning_storage.can_reclaim(asset, session):
            candidates.append({key: asset[key] for key in ('id', 'kind', 'size', 'filename') if key in asset})
    return jsonify(unused=candidates, revision=course['revision'])


def delete_asset(runtime, expedition_id: str, asset_id: str):
    db = _store(runtime)
    aid = model.identifier(asset_id, 'asset id')
    key = 'elearning_assets/' + aid

    def claim(unit):
        _, course, _, who, _ = access(runtime, expedition_id, 'edit', unit=unit)
        _assert_lease(course, who, payload())
        meta = unit.get(key)
        if not meta or meta.get('expedition_id') != expedition_id:
            raise model.ElearningError('Asset not found.', 404)
        if aid in model.media_ids(course):
            raise model.ElearningError('This file is still used by the expedition.', 409)
        if not elearning_storage.can_reclaim(meta, _media_session(who)):
            raise model.ElearningError('Another upload is still finishing. Try again in a moment.', 409)
        # Prevent a concurrent save from reattaching bytes while the external
        # deletion is in flight. Keep the path and reservation through retries.
        meta.update(ready=False, removing=True, upload_until=0)
        unit.put(key, meta)
        return meta

    meta = db.atomic(claim)
    try:
        elearning_storage.erase_asset(db, meta)
    except BookError as err:
        return jsonify(error='File removal is pending. Retry to free the space.', removalPending=True), err.status
    return jsonify(deleted=True)


def _remember_share(token, expedition_id):
    guard = academy_limits.share_link_guard()
    if guard:
        guard.found(token)
    with _public_lock:
        _share_ids[token] = expedition_id
        _share_ids.move_to_end(token)
        while len(_share_ids) > _SHARE_ID_ENTRIES:
            _share_ids.popitem(last=False)


def _forget_share(token):
    with _public_lock:
        _share_ids.pop(token, None)


def clear_public_caches():
    """Drop every cached share link, public course, peer total and media file in this process."""
    with _public_lock:
        _share_ids.clear()
        _public_views.clear()
    with _peer_lock:
        _peer_cache.clear()
        _peer_rows.clear()
    elearning_storage.media_cache.clear()


def _check_public_course(exp, token):
    if model.course_unavailable(exp):
        raise model.ElearningError('This expedition is no longer available.', 404)
    share = exp.get('share') or {}
    if share.get('token') != token:
        raise model.ElearningError('This expedition link has expired.', 410, code='link_expired')
    if not share.get('enabled'):
        message = str(share.get('pausedMessage') or '').strip()
        if current_app.config.get('XPED_ACADEMY') and message == LEGACY_PAUSED_MESSAGE:
            message = ''
        raise model.ElearningError(
            message or 'This learning module is temporarily paused.',
            410, code='author_message' if message else 'link_paused',
        )


def _resolve_public_expedition(runtime, share_token: str, unit=None, *, fields=None):
    """Return the store and the course behind a share link, re-checking its sharing state.

    With fields, the course is a projection (use PUBLIC_STAMP_FIELDS with _public_view).
    """
    safe_token = str(share_token or '').strip()
    if not _SHARE_TOKEN_RE.fullmatch(safe_token):
        raise model.ElearningError('Invalid share link.', 404)
    db = unit if unit is not None else _store(runtime)
    with _public_lock:
        eid = _share_ids.get(safe_token)
    exp = None
    if eid:
        exp = db.get(_exp_path(eid), fields=fields)
        if not exp or (exp.get('share') or {}).get('token') != safe_token:
            # A rotated or removed link resolves through its index again.
            _forget_share(safe_token)
            eid = exp = None
    if not eid:
        eid = _look_up_share(db, safe_token)
        exp = db.get(_exp_path(eid), fields=fields)
    _check_public_course(exp, safe_token)
    exp.setdefault('id', eid)
    _remember_share(safe_token, eid)
    return db, exp


def _look_up_share(db, token):
    """The course id behind a link that this process has not resolved yet.

    In the Academy an unknown link is remembered for a minute, and an address that keeps
    trying unknown links waits, so guessing links costs no database reads.
    """
    guard = academy_limits.share_link_guard()
    refusal, _ = guard.refusal(token, academy_limits.address()) if guard else ('', 0)
    if refusal == 'wait':
        raise model.ElearningError('Please wait a moment before trying again.', 429)
    idx = None if refusal == 'missing' else db.get('elearning_share_index/' + token)
    if not idx or not idx.get('expedition_id'):
        if guard and not refusal:
            guard.missed(token, academy_limits.address())
        raise model.ElearningError('This expedition link was not found.', 404)
    return idx['expedition_id']


def _public_stamp(exp):
    share = json.dumps(exp.get('share') or {}, sort_keys=True, separators=(',', ':'), default=str)
    return exp['id'], exp.get('revision'), exp.get('updated_at'), share, reporting.response_generation(exp) or ''


def _public_view(db, exp, kind):
    """Return the learner copy ('public') or sanitized course ('sanitized') for a resolved course.

    Callers share the returned object and must not modify it. A miss reads the
    whole course once; inside a transaction that read happens before any write.
    """
    key = (kind, _public_stamp(exp))
    with _public_lock:
        entry = _public_views.get(key)
        if entry and entry[0] > time.monotonic():
            _public_views.move_to_end(key)
            return entry[1]
    full = db.get(_exp_path(exp['id']))
    _check_public_course(full, (exp.get('share') or {}).get('token'))
    full.setdefault('id', exp['id'])
    value = _public_course(full) if kind == 'public' else model.sanitize_public_expedition(full)
    with _public_lock:
        stored = (kind, _public_stamp(full))
        moment = time.monotonic()
        # Expired copies go at once instead of waiting until the cache is full.
        for old in [old for old, (until, _) in _public_views.items() if until <= moment]:
            del _public_views[old]
        _public_views[stored] = (moment + PUBLIC_VIEW_SECONDS, value)
        _public_views.move_to_end(stored)
        while len(_public_views) > _PUBLIC_VIEW_ENTRIES:
            _public_views.popitem(last=False)
    return value


def _public_course(exp):
    public = model.sanitize_public_expedition(exp)
    if not current_app.config.get('XPED_ACADEMY'):
        return public
    public = model.with_feedback_defaults(public)
    # Learners need the names of current groups only; archived and merged groups stay with the author.
    options = public.get('shareOptions') or {}
    options['groups'] = [{'slug': group['slug'], 'name': group['name']} for group in options.get('groups') or []
                         if not group.get('archived') and not group.get('mergedInto')]

    # Check every visible choice, even when the original question belongs to a hidden station.
    coverage = _coverage(public, include_repeated_choices=True)
    available = [lang for lang in ('nl', 'de') if lang in coverage and coverage[lang]['total']
                 and coverage[lang]['translated'] == coverage[lang]['total'] and not coverage[lang]['needsReview']]
    if not available:
        raise model.ElearningError('There is no reviewed course language available yet.', 410)
    public['enabledLanguages'] = available
    if public['defaultLanguage'] not in available:
        public['defaultLanguage'] = available[0]
    # A drawing that comes with the Academy shows its version in each offered language.
    from lecture_processor.services import academy_drawing_library
    academy_drawing_library.localize(public, available)

    # The public copy also omits unoffered text and language-specific media.
    # The stored expedition and its author export preserve the full historical document.
    excluded = (set(model.SUPPORTED_LANGUAGES) - set(available)) | {'_review'}

    def remove_unoffered(value):
        if isinstance(value, list):
            for item in value:
                remove_unoffered(item)
        elif isinstance(value, dict):
            for key in excluded:
                value.pop(key, None)
            for field in value.values():
                remove_unoffered(field)

    remove_unoffered(public)
    return public


GROUP_RETURN_SECONDS = 365 * 24 * 60 * 60


def _paused_link(slug, by_slug):
    return any(by_slug[key].get('paused') for key in reporting.cohort_path(slug, by_slug))


def _group_pauses(groups):
    """Track both the owner's setting and the effect a merge has on printed links."""
    by_slug = {group['slug']: group for group in groups}
    return {slug: bool(by_slug[slug].get('paused')) for slug in by_slug if _paused_link(slug, by_slug)}


def _check_group_start(exp, token, cohort, *, starting=False):
    """A first-party return marker belongs to this link and group, never to an answer or consent."""
    if not current_app.config.get('XPED_ACADEMY') or exp.get('deliveryMode') == 'presentation' or not cohort:
        return None
    groups = model.normalize_cohort_groups((exp.get('share') or {}).get('groups'))
    by_slug = {group['slug']: group for group in groups}
    if cohort not in by_slug:
        return None
    # A printed link follows its report destination's pause, but its own pause
    # and return marker still belong to the original link after a merge.
    paused = _paused_link(cohort, by_slug)
    if not paused and not starting:
        return None
    # Neither the share token nor a potentially identifying group name belongs in a cookie.
    key = hashlib.sha256(f'{token}:{cohort}'.encode()).hexdigest()[:20]
    name = 'xped_gr_' + key
    signer = URLSafeTimedSerializer(current_app.secret_key, salt='academy-group-start-v1')
    if paused:
        try:
            returning = signer.loads(request.cookies.get(name, ''), max_age=GROUP_RETURN_SECONDS) == key
        except BadData:
            returning = False
        if not returning:
            raise model.ElearningError('This group is paused for new participants.', 410, code='group_paused')
        return None
    return name, signer.dumps(key)


def public_start_group(runtime, share_token: str):
    """Called on Start, never on a page view. Private progress stays entirely on the device."""
    cohort = str(payload().get('cohort') or '').strip()
    if not _COHORT_RE.fullmatch(cohort):
        raise model.ElearningError('Invalid group.', 400)
    _, exp = _resolve_public_expedition(runtime, share_token, fields=PUBLIC_STAMP_FIELDS)
    marker = _check_group_start(exp, share_token, cohort, starting=True)
    response = jsonify(started=True)
    if marker:
        response.set_cookie(*marker, max_age=GROUP_RETURN_SECONDS, httponly=True, samesite='Lax',
                            secure=request.is_secure or current_app.config.get('SESSION_COOKIE_SECURE', False))
    return response


def public_payload(runtime, share_token: str) -> dict:
    db, exp = _resolve_public_expedition(runtime, share_token, fields=PUBLIC_STAMP_FIELDS)
    _check_group_start(exp, share_token, (request.args.get('cohort') or request.args.get('groep') or '').strip())
    return _public_view(db, exp, 'public')


def public_get_expedition(runtime, share_token: str):
    return jsonify(expedition=public_payload(runtime, share_token))


def public_get_asset(runtime, share_token: str, asset_id: str):
    db, exp = _resolve_public_expedition(runtime, share_token, fields=PUBLIC_STAMP_FIELDS)
    public = _public_view(db, exp, 'public')
    if asset_id not in model.media_ids(public):
        raise model.ElearningError('Asset not found.', 404)
    return _serve_asset(db, exp['id'], asset_id)


class _OwnIds:
    """Ids for the items people add themselves: the id the phone sent, or `c_<n>` that no other item of the answer has."""

    def __init__(self, entries, read):
        self.read = read
        self.sent = {read(entry) for entry in entries if isinstance(entry, dict)} - {''}
        self.used = set()

    def __call__(self, entry, position):
        own_id = self.read(entry)
        if not own_id or own_id in self.used:
            while f'c_{position}' in self.sent or f'c_{position}' in self.used:
                position += 1
            own_id = f'c_{position}'
        self.used.add(own_id)
        return own_id


def _balance_answer(data, value):
    """A balance answer with scores from 1 to 5: only factors people can see, and at most six items of their own."""
    cleaned = {'_v': 2}
    for factor in data.get('factors', []):
        score = value.get(factor['id'])
        if not factor.get('hidden') and type(score) is int and 1 <= score <= balance.MAX_SCORE:
            cleaned[factor['id']] = score
    entries = value.get('_custom')[:balance.MAX_OWN] if isinstance(value.get('_custom'), list) else []
    ids = _OwnIds(entries, lambda entry: entry['id'].strip()[:40] if isinstance(entry.get('id'), str) else '')
    # Participants can add an item in a category used by an authored factor of this balance.
    categories = tuple(factor['domain'] for factor in data.get('factors', []) if str(factor.get('domain')).startswith('cat_'))
    own = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        label = entry.get('label').strip()[:80] if isinstance(entry.get('label'), str) else ''
        score = entry.get('score')
        if not label or entry.get('category') not in balance.SIDES or type(score) is not int or not 1 <= score <= balance.MAX_SCORE:
            continue
        own.append({'id': ids(entry, len(own) + 1), 'label': label, 'category': entry['category'],
                    'domain': balance.group_of(entry.get('domain'), categories), 'score': score})
    if own:
        cleaned['_custom'] = own
    return cleaned


def _learner_answer(block, value):
    if mini_plan.incompatible(block, value):
        return None
    kind = block['type']
    data = block.get('data') or {}
    if kind == 'reflection' and isinstance(value, str):
        return value[:4000]
    if kind == 'myth_fact' and value in ('myth', 'fact'):
        return value
    if kind == 'scale' and type(value) is int and data['min'] <= value <= data['max']:
        return value
    if kind == 'balance_scale' and isinstance(value, dict) and '_v' in value:
        # Only the whole number 2 marks an answer with scores; any other version is refused.
        return _balance_answer(data, value) if type(value['_v']) is int and value['_v'] == 2 else None
    if kind == 'balance_scale' and isinstance(value, dict):
        # Phones from before scores of 1 to 5 send a level from 0 to 3, kept as it was sent.
        factors = data.get('factors', [])
        factors = [item for item in factors if not item.get('hidden')]
        factor_ids = {item['id'] for item in factors}
        cleaned = {item['id']: value[item['id']] for item in factors
                   if type(value.get(item['id'])) is int and 0 <= value[item['id']] <= 3}
        raw_weights = value.get('_weights')
        if isinstance(raw_weights, dict):
            weights = {k: v for k, v in raw_weights.items() if k in factor_ids and type(v) is int and 1 <= v <= 5}
            if weights:
                cleaned['_weights'] = weights
        raw_custom = value.get('_custom')
        if isinstance(raw_custom, list):
            custom = []
            ids = _OwnIds(raw_custom[:6], lambda entry: str(entry.get('id') or '')[:40])
            for entry in raw_custom[:6]:
                if not isinstance(entry, dict):
                    continue
                lbl = str(entry.get('label') or '').strip()[:80]
                if not lbl:
                    continue
                cat = 'resource' if entry.get('category') == 'resource' else 'load'
                dom = entry.get('domain') if entry.get('domain') in model.VALID_DOMAINS else 'general'
                val = entry.get('value') if type(entry.get('value')) is int and 0 <= entry.get('value') <= 3 else 1
                wt = entry.get('weight') if type(entry.get('weight')) is int and 1 <= entry.get('weight') <= 5 else 1
                cid = ids(entry, len(custom) + 1)
                custom.append({'id': cid, 'label': lbl, 'category': cat, 'domain': dom, 'value': val, 'weight': wt})
            if custom:
                cleaned['_custom'] = custom
        return cleaned
    if kind == 'profile_form' and isinstance(value, dict):
        offered = {}
        for option in data.get('options', []):
            if not option.get('retired'):
                offered.setdefault(option['question'], set()).add(option['id'])
        cleaned = {}
        for question in data.get('questions', []):
            chosen = value.get(question['id'])
            chosen = list(dict.fromkeys(v for v in (chosen if isinstance(chosen, list) else [chosen])
                                        if isinstance(v, str) and v in offered.get(question['id'], ())))
            if chosen:
                cleaned[question['id']] = chosen if question.get('multiple') else chosen[:1]
        return cleaned
    if kind in ('mcq', 'image_choice', 'hotspot', 'ranking'):
        field = {'mcq': 'options', 'image_choice': 'options', 'hotspot': 'pins', 'ranking': 'items'}[kind]
        ids = {item['id'] for item in data.get(field, [])}
        if isinstance(value, str) and value in ids:
            return value
        if isinstance(value, list) and kind != 'hotspot':
            chosen = list(dict.fromkeys(v for v in value if isinstance(v, str) and v in ids))
            single = kind != 'ranking' and not (block.get('settings') or {}).get('allowMultiple')
            return chosen[:1] if single else chosen
    if kind == 'wordcloud' and isinstance(value, list):
        count = data.get('maxWords', 3)
        return [v.strip()[:40] for v in value if isinstance(v, str) and v.strip()][:count]
    if kind == 'mini_plan':
        if data.get('planVersion') == 2:
            return mini_plan.shared_answer(data, value)
        max_select = data.get('maxSelect', 3)
        valid_ids = {item['id'] for item in data.get('suggestions', []) if isinstance(item, dict) and item.get('id')}
        if isinstance(value, dict):
            raw_ids = value.get('ids') if isinstance(value.get('ids'), list) else []
            clean_ids = list(dict.fromkeys(v for v in raw_ids if isinstance(v, str) and v in valid_ids))[:max_select]
            remaining = max(0, max_select - len(clean_ids))
            raw_custom = value.get('custom') if isinstance(value.get('custom'), list) else []
            clean_custom = ([v[:300] for v in raw_custom if isinstance(v, str) and v.strip()][:remaining]
                            if data.get('allowCustom', True) else [])
            return {'ids': clean_ids, 'custom': clean_custom}
        if isinstance(value, list):
            if not data.get('allowCustom', True):
                # Older clients sent the chosen labels as strings.
                labels = {label for item in data.get('suggestions', [])
                          for lang, label in item.get('label', {}).items() if lang in ('nl', 'de', 'en') and label}
                value = [v for v in value if isinstance(v, str) and (v in valid_ids or v in labels)]
            return [v[:300] for v in value[:max_select] if isinstance(v, str)]
    return None


def _no_answer(kind, answer):
    """Nothing chosen or written, for example after unticking every choice: the answer is taken back."""
    if kind == 'mini_plan' and isinstance(answer, dict) and 'shareDetails' in answer:
        return not (answer['ids'] or answer['custom'])
    return (answer == [] and kind in ('mcq', 'image_choice')) or _empty_text_answer(kind, answer)


def _empty_text_answer(kind, value):
    if kind == 'reflection':
        return isinstance(value, str) and not value.strip()
    if kind == 'wordcloud':
        words = value.split(',') if isinstance(value, str) else value
        return isinstance(words, list) and not any(isinstance(word, str) and word.strip() for word in words)
    return False


def _wordcloud_terms(value):
    entries = value if isinstance(value, list) else str(value or '').split(',')
    for entry in entries:
        word = model.safe_text(entry, 40).strip().lower()
        if word:
            yield word


def _shared_answer_withdrawn(previous, current):
    if current is None:
        return True
    if 'wordcloud' not in previous or previous == current:
        return False
    old_words = Counter(_wordcloud_terms(previous['wordcloud']))
    new_words = Counter(_wordcloud_terms(current.get('wordcloud')))
    return not old_words <= new_words


def _clean_report_rows(course, rows):
    """Earlier clients stored withdrawn text and word lists. Numeric zero is still an answer."""
    text_blocks = {block['id']: block['type'] for module in course.get('modules', []) for step in module.get('steps', [])
                   for block in step.get('blocks', []) if block['type'] in ('reflection', 'wordcloud')}
    for row in rows:
        answers = row.get('answers') or {}
        withdrawn = {bid for bid in text_blocks.keys() & answers.keys() if _empty_text_answer(text_blocks[bid], answers[bid])}
        if withdrawn:
            row['answers'] = {bid: value for bid, value in answers.items() if bid not in withdrawn}
        if row.get('pilotFeedback'):
            row['pilotFeedback'] = _pilot_feedback(row['pilotFeedback'])
    return rows


def _rating(value):
    if type(value) in (str, int) and str(value).strip() in ('1', '2', '3', '4', '5'):
        return int(value)
    return None


def _pilot_feedback(pilot):
    if not isinstance(pilot, dict):
        return None
    comment = pilot.get('comment')
    feedback = {'clarity': _rating(pilot.get('clarity')), 'engagement': _rating(pilot.get('engagement')),
                'comment': model.safe_text(comment, 2000).strip() if isinstance(comment, str) else ''}
    return feedback if any(feedback.values()) else None


def _comment_time(reported, started_at, ts):
    """A learner's clock may label a comment, but only within this session's lifetime."""
    if type(reported) is not int:
        return int(ts)
    return int(min(max(reported, started_at), ts))


def _note_busy_course(runtime, course_id):
    """Log, at most once an hour, a course that gains more new sessions than NEW_SESSIONS_PER_COURSE."""
    def within(key, limit):
        return limiter.check_rate_limit(key=key + course_id, limit=limit, window_seconds=3600,
                                        runtime=runtime, local_only=True)[0]
    if not within('elearning:new-course-sessions:', NEW_SESSIONS_PER_COURSE) and within('elearning:busy-course-noted:', 1):
        logger.warning('Course %s gained more than %s new learner sessions in an hour.', course_id, NEW_SESSIONS_PER_COURSE)


def public_submit_response(runtime, share_token: str):
    body = payload()
    session_id = str(body.get('sessionId') or '').strip()
    if not _SESSION_ID_RE.fullmatch(session_id):
        raise model.ElearningError('Invalid learner session id.', 400)
    cohort = str(body.get('cohort') or '').strip() or 'default'
    if not _COHORT_RE.fullmatch(cohort):
        cohort = 'default'
    ts = now()
    new_session = {}

    def may_start(course_id):
        allowed, _ = limiter.check_rate_limit(
            key='elearning:new-sessions:' + academy_limits.network(request.remote_addr), limit=NEW_SESSIONS_PER_ADDRESS,
            window_seconds=NEW_SESSION_WINDOW_SECONDS, runtime=runtime, local_only=True,
        )
        if allowed:
            _note_busy_course(runtime, course_id)
        return allowed

    def save(tx):
        # Read only the sharing state; reuse the sanitized course while its stamp matches.
        _, exp = _resolve_public_expedition(runtime, share_token, unit=tx, fields=PEER_STAMP_FIELDS)
        options = model.response_collection_options(exp.get('share') or {})
        if not options['collectResponses'] or body.get('consent') is not True:
            raise model.ElearningError('Sharing requires the learner’s permission on an active pilot.', 403)
        if body.get('collectionVersion') != options['collectionVersion']:
            raise model.ElearningError('The response collection settings have changed.', 409)
        course = _public_view(tx, exp, 'sanitized')
        lang = model.normalize_lang(body.get('language'), course['defaultLanguage'])
        steps = {step['id']: (module, step) for module in course['modules'] for step in module['steps']}
        blocks = {blk['id']: blk for _, step in steps.values() for blk in step['blocks']}
        field, scope = reporting.response_scope(exp)
        doc_id = f"{scope}__{session_id}"
        path = 'elearning_responses/' + doc_id
        old = tx.get(path) or {}
        # Older open players may already have a saved session from before return
        # markers were issued. A pause must not interrupt that same submission.
        if not old:
            _check_group_start(exp, share_token, cohort)
        if old and (old.get('cohort') or 'default') != cohort:
            raise model.ElearningError('Start a new response session for this pilot group.', 409)
        if old and old.get('consentVersion') != options['collectionVersion']:
            raise model.ElearningError('Start a new response session for these collection settings.', 409)
        incoming_answers = body.get('answers')
        answer_revision = None
        if current_app.config.get('XPED_ACADEMY'):
            # A background save can arrive out of order. Only replace answers with a newer snapshot
            # from this session. Completion, time and submitted comments still merge independently.
            answer_revision = old.get('answerRevision')
            revision = body.get('answerRevision')
            if (isinstance(incoming_answers, dict) and type(revision) is int and 0 <= revision < 2 ** 53
                    and (answer_revision is None or revision > answer_revision)):
                # Another tab may have lost its latest local snapshot. A deliberate edit to
                # one question must not restore older answers elsewhere in the course.
                edits = body.get('answerEdits')
                if answer_revision is not None and isinstance(edits, dict):
                    incoming_answers = {bid: value for bid, value in incoming_answers.items()
                                        if type(edits.get(bid)) is int and answer_revision < edits[bid] <= revision}
                answer_revision = revision
            elif answer_revision is not None:
                incoming_answers = None
        answers = dict(old.get('answers') or {})
        peer_answers = dict(old.get('peerAnswers') or {})
        for bid, shared in tuple(peer_answers.items()):
            kind = 'reflection' if 'reflection' in shared else (blocks.get(bid) or {}).get('type')
            if _empty_text_answer(kind, answers.get(bid, '')):
                peer_answers.pop(bid)
                answers.pop(bid, None)
        disclosed = body.get('peerDisclosureTypes')
        if not isinstance(disclosed, dict):
            disclosed = {}
        if isinstance(incoming_answers, dict):
            for bid, value in incoming_answers.items():
                if bid not in blocks:
                    continue
                block = blocks[bid]
                kind = block['type']
                answer = _learner_answer(block, value)
                if _no_answer(kind, answer):
                    answers.pop(bid, None)
                    peer_answers.pop(bid, None)
                    continue
                if answer is None or (bid in answers and answers[bid] == answer):
                    continue
                # A full progress snapshot can include older answers. Only a new answer,
                # or a revision of an already disclosed answer of this type, can be shared.
                eligible = bid not in answers or kind in peer_answers.get(bid, {})
                if (eligible and disclosed.get(bid) == kind and course['shareOptions']['showPeerResults']
                        and (block.get('settings') or {}).get('showPeerResults')):
                    # These types only publish counts. Their free text stays in the author's data.
                    public_value = True if kind in ('reflection', 'mini_plan', 'hotspot') else answer
                    peer_answers[bid] = {kind: public_value}
                else:
                    peer_answers.pop(bid, None)
                answers[bid] = answer
        timing = {}
        if current_app.config.get('XPED_ACADEMY'):
            # Consent belongs to one session. Older response records cannot start measuring
            # without a fresh session after the learner sees and accepts the disclosure.
            existing_disclosure = old.get('activeTimeDisclosure') == 1
            explicit_disclosure = type(body.get('activeTimeDisclosure')) is int and body['activeTimeDisclosure'] == 1
            if existing_disclosure or (not old and explicit_disclosure):
                timing['activeTimeDisclosure'] = 1
                timing['stepSeconds'] = reporting.merge_seconds(old.get('stepSeconds'), body.get('stepSeconds') if explicit_disclosure else None, steps)
        visited = list(old.get('visitedStepIds') or [])
        if isinstance(body.get('visitedStepIds'), list):
            visited.extend(s for s in body['visitedStepIds'] if isinstance(s, str) and s in steps)
        feedback = old.get('pilotFeedback')
        pilot = body.get('pilotFeedback')
        if options['collectPilotFeedback'] and isinstance(pilot, dict):
            feedback = _pilot_feedback(pilot)
            if not feedback:
                raise model.ElearningError('Choose a rating or write a comment.', 422, code='feedback_empty')
        comments = list(old.get('stepComments') or [])
        started_at = old.get('started_at', ts)
        if options['allowStepComments'] and isinstance(body.get('stepComments'), list):
            # The client repeats its saved comments. Preserve notes from another tab, including their timestamps.
            saved = Counter((note.get('stepId'), note.get('comment')) for note in comments if isinstance(note, dict))
            incoming = body['stepComments']
            # Old players sent their entire unbounded list on every progress save.
            legacy_snapshot = (len(incoming) > MAX_STEP_COMMENTS and isinstance(body.get('answers'), dict)
                               and isinstance(body.get('visitedStepIds'), list) and isinstance(body.get('completed'), bool))
            if legacy_snapshot:
                incoming = incoming[:MAX_STEP_COMMENTS]
            for item in incoming:
                if not isinstance(item, dict):
                    continue
                sid = model.safe_text(item.get('stepId'), 80)
                comment = model.safe_text(item.get('comment'), 1200).strip()
                if not comment or sid not in steps:
                    continue
                key = (sid, comment)
                if saved[key]:
                    saved[key] -= 1
                    continue
                if len(comments) >= MAX_STEP_COMMENTS:
                    if legacy_snapshot:
                        break
                    raise model.ElearningError('You can send up to 60 step comments.', 422, code='step_comment_limit')
                module, step = steps[sid]
                comments.append({'moduleId': module['id'], 'stepId': sid, 'comment': comment,
                                 # The group, never what a browser sends, so no name can end up here.
                                 'reviewer': cohort,
                                 'moduleTitle': module['title'].get(lang, ''), 'stepTitle': step['title'].get(lang, ''),
                                 'createdAt': _comment_time(item.get('createdAt'), started_at, ts)})
        if not old and not _once(new_session, lambda: may_start(exp['id'])):
            raise model.ElearningError('Please wait a moment before trying again.', 429)
        if isinstance(pilot, dict) and current_app.config.get('XPED_ACADEMY'):
            old_comment = reporting.pilot_comment(old.get('pilotFeedback'))
            if old_comment and old_comment != reporting.pilot_comment(feedback):
                _invalidate_overview(tx, exp['id'])
        tx.put(path, {'id': doc_id, 'expedition_id': exp['id'], field: scope, 'session_id': session_id,
                      'cohort': cohort, 'language': lang, 'answers': answers, 'peerAnswers': peer_answers, 'peerReflectionsChecked': True,
                      **({'answerRevision': answer_revision} if answer_revision is not None else {}),
                      'consentVersion': options['collectionVersion'], 'consented_at': old.get('consented_at', ts),
                      'visitedStepIds': list(dict.fromkeys(visited)), **timing,
                      'completed': bool(body.get('completed') or old.get('completed')),
                      'pilotFeedback': feedback, 'stepComments': comments, 'started_at': started_at, 'updated_at': ts})
        # All workers stop serving the old words or counts as soon as the withdrawal commits.
        version = exp.get('_peerWithdrawalVersion', 0)
        if any(_shared_answer_withdrawn(previous, peer_answers.get(bid)) for bid, previous in (old.get('peerAnswers') or {}).items()):
            version += 1
            tx.update_fields(_exp_path(exp['id']), {'_peerWithdrawalVersion': version})
        return (exp['id'], (field, scope), version), doc_id, peer_answers, answer_revision

    course_key, doc_id, peer_answers, answer_revision = _store(runtime).atomic(save)
    _remember_peer_answers(course_key, doc_id, ts, peer_answers)
    response = jsonify(saved=True, updatedAt=ts)
    if answer_revision is not None:
        response.headers['X-Xped-Answer-Revision'] = str(answer_revision)
    return response


def _aggregate_block(block: dict, values: list) -> dict:
    btype = block['type']
    if btype in ('reflection', 'wordcloud'):
        values = [value for value in values if not _empty_text_answer(btype, value)]
    count = len(values)
    if btype == 'profile_form':
        questions = {question['id']: Counter() for question in (block.get('data') or {}).get('questions', [])}
        for val in values:
            for qid, chosen in (val.items() if isinstance(val, dict) else ()):
                if qid in questions and isinstance(chosen, list):
                    questions[qid].update(item for item in set(chosen) if isinstance(item, str))
        return {'type': btype, 'count': sum(bool(val) for val in values),
                'questions': {qid: dict(counts) for qid, counts in questions.items()}}
    if btype in ('mcq', 'image_choice', 'myth_fact'):
        counts = Counter()
        for val in values:
            if isinstance(val, list):
                counts.update({item for item in val if isinstance(item, str) and item})
            elif isinstance(val, str) and val:
                counts[val] += 1
        respondents = sum(bool(value) for value in values)
        return {'type': btype, 'count': respondents, 'counts': dict(counts)}
    if btype == 'scale':
        nums = []
        buckets = Counter()
        for val in values:
            try:
                num = float(val)
                nums.append(num)
                buckets[str(int(round(num)))] += 1
            except (TypeError, ValueError):
                continue
        avg = round(sum(nums) / len(nums), 2) if nums else None
        return {'type': btype, 'count': len(nums), 'average': avg, 'buckets': dict(buckets)}
    if btype == 'wordcloud':
        words = Counter()
        for val in values:
            words.update(_wordcloud_terms(val))
        return {'type': btype, 'count': count, 'words': [{'word': w, 'count': c} for w, c in words.most_common(40)]}
    if btype == 'ranking':
        rank_totals: Counter = Counter()
        for val in values:
            if isinstance(val, list):
                n = len(val)
                for idx, item_id in enumerate(val):
                    rank_totals[str(item_id)] += max(1, n - idx)
        return {'type': btype, 'count': count, 'scores': dict(rank_totals)}
    if btype == 'balance_scale':
        # Older answers with levels from 0 to 3 are turned into scores first, so both kinds add up the same.
        return balance.aggregate(block, values)
    return {'type': btype, 'count': count}


def _peer_blocks(course):
    return [block for module in course['modules'] for step in module['steps'] for block in step['blocks']
            if (block.get('settings') or {}).get('showPeerResults')]


def _read_peer_answers(db, scope, reflections):
    rows = db.list('elearning_responses', *scope, limit=None, fields=['peerAnswers', 'updated_at', 'peerReflectionsChecked'])
    answers, unchecked = {}, {}
    for row in rows:
        shared = dict(row.get('peerAnswers') or {})
        answers[row['_id']] = (row.get('updated_at') or 0, shared)
        if not row.get('peerReflectionsChecked'):
            legacy = [bid for bid in reflections.intersection(shared) if 'reflection' in shared[bid]]
            if legacy:
                unchecked['elearning_responses/' + row['_id']] = (shared, legacy)
    # Older records may retain a count after the reflection was cleared. Only those
    # markers need a private-field read. The cache keeps counts, never reflection text.
    paths = list(unchecked)
    for start in range(0, len(paths), 100):
        batch = paths[start:start + 100]
        fields = sorted({FieldPath('answers', bid).to_api_repr() for path in batch for bid in unchecked[path][1]})
        records = db.get_many(batch, fields=fields)
        for path in batch:
            private = (records[path] or {}).get('answers') or {}
            shared, legacy = unchecked[path]
            for bid in legacy:
                if _empty_text_answer('reflection', private.get(bid, '')):
                    shared.pop(bid)
    return answers


def _peer_answer_rows(db, course_key, reflections):
    """{response id: (updated_at, shared answers)} for every session of a course, read at most every few minutes."""
    with _peer_read_locks[hash(course_key) % len(_peer_read_locks)]:
        with _peer_lock:
            entry = _peer_rows.get(course_key)
            if entry and entry['until'] > time.monotonic() and reflections <= entry['reflections']:
                _peer_rows.move_to_end(course_key)
                return entry
            _peer_loading[course_key] = {}
        try:
            answers = _read_peer_answers(db, course_key[1], reflections)
        except BaseException:
            with _peer_lock:
                _peer_loading.pop(course_key, None)
            raise
        with _peer_lock:
            # Answers saved while the scan ran are newer than what it found.
            answers.update(_peer_loading.pop(course_key, {}))
            version = next(_peer_versions)
            entry = _peer_rows[course_key] = {'until': time.monotonic() + PEER_ROWS_SECONDS, 'rows': answers,
                                              'version': version, 'scanVersion': version, 'reflections': reflections}
            _peer_rows.move_to_end(course_key)
            while len(_peer_rows) > 1 and sum(len(kept['rows']) for kept in _peer_rows.values()) > _PEER_ROW_LIMIT:
                _peer_rows.popitem(last=False)
        return entry


def _remember_peer_answers(course_key, doc_id, ts, answers):
    """Add an answer this process just saved to the kept rows, so totals include it without a scan."""
    with _peer_lock:
        if course_key in _peer_loading:
            _peer_loading[course_key][doc_id] = (ts, answers)
        entry = _peer_rows.get(course_key)
        if entry is None or entry['rows'].get(doc_id, (0, None))[0] > ts:
            return
        # Readers keep the copy they hold, so a new answer makes a new copy.
        _peer_rows[course_key] = {**entry, 'rows': {**entry['rows'], doc_id: (ts, answers)}, 'version': next(_peer_versions)}


def _peer_totals(db, exp, course):
    """Totals of every peer question of this course revision, counted from the kept rows."""
    course_key = (exp['id'], reporting.response_scope(exp), exp.get('_peerWithdrawalVersion', 0))
    key = (course_key, exp.get('revision'))
    blocks = _peer_blocks(course)
    rows = _peer_answer_rows(db, course_key, {block['id'] for block in blocks if block['type'] == 'reflection'})
    with _peer_lock:
        cached = _peer_cache.get(key)
        if (cached and cached[1] >= rows['scanVersion'] and (cached[1] == rows['version'] or cached[0] > time.monotonic())
                and all(block['id'] in cached[2] for block in blocks)):
            _peer_cache.move_to_end(key)
            return cached[2]
    totals = {}
    for block in blocks:
        kind = block['type']
        values = [shared[block['id']][kind] for _, shared in rows['rows'].values()
                  if kind in (shared.get(block['id']) or {})]
        totals[block['id']] = _aggregate_block(block, values)
    with _peer_lock:
        _peer_cache[key] = (time.monotonic() + PEER_RESULT_SECONDS, rows['version'], totals)
        _peer_cache.move_to_end(key)
        if len(_peer_cache) > 128:
            _peer_cache.popitem(last=False)
    return totals


def public_get_aggregates(runtime, share_token: str, block_id: str):
    db, exp = _resolve_public_expedition(runtime, share_token, fields=PEER_STAMP_FIELDS)
    if not model.response_collection_options(exp.get('share') or {})['showPeerResults']:
        raise model.ElearningError('Peer results are disabled for this expedition.', 403)
    bid = model.identifier(block_id, 'block id')
    course = _public_view(db, exp, 'sanitized')
    if bid not in {block['id'] for block in _peer_blocks(course)}:
        raise model.ElearningError('Peer results are not enabled for this question.', 403)
    return jsonify(aggregate=_peer_totals(db, exp, course)[bid])


def reset_statistics(runtime, expedition_id: str):
    identity(runtime, required=True)
    body = payload()
    expected = body.get('version')
    if not isinstance(expected, str) or not expected or not isinstance(body.get('confirmTitle'), str):
        raise model.ElearningError('Confirm the expedition title and the statistics version.', 400)

    page_limit = RESPONSE_RESET_PAGE
    attempted_size = page_limit

    def clear_page(tx):
        nonlocal attempted_size
        _, course, _, _, _ = access(runtime, expedition_id, required='owner', unit=tx,
                                     course_fields=('id', 'title', 'share', '_statisticsReset'))
        if course.get('title') != body['confirmTitle']:
            raise model.ElearningError('The expedition title has changed.', 409)
        reset = course.get('_statisticsReset') or {}
        changes = {}
        if reset.get('previous') == expected:
            # A lost success response must never reset sessions collected afterwards.
            if not reset['pending']:
                return False
        elif not reset.get('pending') and reporting.response_scope(course)[1] == expected:
            reset = {'version': expedition_id + ':' + secrets.token_urlsafe(12), 'previous': expected}
            changes['share'] = {**course.get('share', {}), 'collectionVersion': secrets.token_urlsafe(12)}
            # Retire only the original assignments. Later pages can run after new answers arrive.
            changes['share'].pop('meetings', None)
        else:
            raise model.ElearningError('The statistics have changed. Open the report again.', 409)

        # Legacy sessions have no generation field. Their course index also includes
        # new sessions; read only identifiers and protect the new generation here.
        old_scope = ('expedition_id' if expected == expedition_id else 'statisticsScope', expected)
        size = attempted_size = min(page_limit, reset.get('pageSize', RESPONSE_RESET_PAGE))
        page = tx.response_page(old_scope, reset.get('after', ''), size + 1)
        pending = len(page) > size
        for row in page[:size]:
            if row.get('expedition_id') == expedition_id and row.get('statisticsScope') != reset['version']:
                tx.delete('elearning_responses/' + row['_id'])
        reset['pending'] = pending
        if pending:
            reset['after'] = page[size - 1]['_id']
            reset['pageSize'] = size
        else:
            reset.pop('after', None)
            reset.pop('pageSize', None)
        changes['_statisticsReset'] = reset
        tx.update_fields(_exp_path(expedition_id), changes)
        return pending

    db = _store(runtime)
    while True:
        try:
            pending = db.atomic(clear_page)
            break
        except (InvalidArgument, ResourceExhausted) as exc:
            # Firestore includes deleted documents and their index entries in the
            # transaction's 10 MiB limit. A failed commit made no changes.
            message = str(exc).lower()
            oversized = any(word in message for word in ('transaction', 'request', 'payload')) and any(
                phrase in message for phrase in ('too large', 'too big', 'maximum request size', 'size limit',
                                                 'size exceeds', '10485760', '10 mib', '10mib'))
            if attempted_size == 1 or not oversized:
                raise
            page_limit = max(1, attempted_size // 2)
    return jsonify(reset=True, pending=pending), 202 if pending else 200


REPORT_FIELDS = ['session_id', 'cohort', 'language', 'answers', 'visitedStepIds', 'completed', 'pilotFeedback',
                 'stepComments', 'stepSeconds', 'activeTimeDisclosure', 'started_at', 'updated_at', 'liveSessionCode', 'meeting']


def _report_rows(db, exp, args, stamp):
    """Academy sessions for a report, with its period applied by the database query.

    A report holds at most REPORT_ROW_LIMIT sessions; a larger one asks for a shorter period.
    """
    start, end = reporting.period_bounds(args, stamp)
    if start is None and end is None:
        rows = db.list('elearning_responses', *reporting.response_scope(exp), limit=REPORT_ROW_LIMIT + 1,
                       fields=REPORT_FIELDS)
    else:
        rows = db.dashboard_sessions(exp['id'], start or 0, end if end is not None else stamp + 86400,
                                     REPORT_FIELDS, generation=reporting.response_generation(exp))
    rows = list(islice(rows, REPORT_ROW_LIMIT + 1))
    if len(rows) > REPORT_ROW_LIMIT:
        raise model.ElearningError('This report has too many sessions to show at once. Choose a shorter period.',
                                   422, code='report_too_large')
    return reporting.place_rows(exp, _clean_report_rows(exp, rows))


def _presentation_times(db, exp, rows):
    if not any(row.get('meeting') for row in rows):
        return {}
    from lecture_processor.services import elearning_live
    return elearning_live.meeting_step_seconds(db, exp, rows)


def get_responses(runtime, expedition_id: str):
    db, exp, role, _, _ = access(runtime, expedition_id, required='edit')
    cohort_filter = str(request.args.get('cohort') or '').strip()
    lang_filter = str(request.args.get('language') or '').strip().lower()
    academy = current_app.config.get('XPED_ACADEMY')
    stamp = now()
    if academy:
        all_rows = _report_rows(db, exp, request.args, stamp)
    else:
        all_rows = _clean_report_rows(exp, db.list('elearning_responses', *reporting.response_scope(exp), limit=None))
    configured_groups = model.normalize_cohort_groups((exp.get('share') or {}).get('groups'))
    configured_slugs = [g['slug'] for g in configured_groups if not g.get('archived') and not g.get('mergedInto')]
    observed_cohorts = sorted({str(r.get('cohort') or 'default') for r in all_rows})
    cohorts = list(dict.fromkeys(configured_slugs + observed_cohorts))
    cohort_meta = {
        g['slug']: {'name': g['name'], 'tone': idx, 'configured': True, 'archived': bool(g.get('archived'))}
        for idx, g in enumerate(configured_groups)
    }
    if academy:
        rows = reporting.filter_responses(all_rows, request.args, stamp)
    else:
        rows = [
            r for r in all_rows
            if (not cohort_filter or r.get('cohort') == cohort_filter)
            and (not lang_filter or r.get('language') == lang_filter)
        ]

    # Someone in a live meeting answers questions but never finishes the course on their own.
    own_pace = [r for r in rows if not r.get('meeting')] if academy else rows
    completed_count = sum(1 for r in own_pace if r.get('completed'))

    funnel = []
    block_stats = {}
    for mod in exp.get('modules', []):
        for step in mod.get('steps', []):
            # Learners cannot reach a hidden station, so it has no line in the route.
            if not academy or mod.get('visibleToLearners', True):
                funnel.append({
                    'moduleId': mod['id'],
                    'moduleTitle': mod.get('title', {}),
                    'stepId': step['id'],
                    'stepTitle': step.get('title', {}),
                })
                # The Academy counts visits once alongside active time and drop-off.
                if not academy:
                    funnel[-1]['reached'] = sum(1 for r in rows if step['id'] in (r.get('visitedStepIds') or []))
            for blk in step.get('blocks', []):
                if blk['type'] in reporting.REPORTED_TYPES:
                    bid = blk['id']
                    values = [r['answers'][bid] for r in rows if bid in (r.get('answers') or {})]
                    if academy and blk['type'] == 'balance_scale':
                        agg = balance.aggregate(blk, values, complete_only=True, distribution=True)
                    elif academy and blk['type'] == 'mini_plan' and blk['data'].get('planVersion') == 2:
                        # The peer route uses _aggregate_block and must never receive written plans.
                        agg = reporting.plan_results(values)
                    else:
                        agg = _aggregate_block(blk, values)
                    if blk['type'] == 'reflection':
                        reflections = [value for value in values if isinstance(value, str) and value.strip()]
                        agg['sampleTotal'] = len(reflections)
                        agg['samples'] = [model.safe_text(value, 600) for value in reflections[:50]]
                    block_stats[blk['id']] = agg

    feedback = []
    clarity_scores = []
    engagement_scores = []
    for r in rows:
        pf = r.get('pilotFeedback')
        if pf:
            if pf.get('clarity'):
                clarity_scores.append(pf['clarity'])
            if pf.get('engagement'):
                engagement_scores.append(pf['engagement'])
            feedback.append({
                'cohort': r.get('cohort', 'default'),
                'language': r.get('language', 'nl'),
                'clarity': pf.get('clarity'),
                'engagement': pf.get('engagement'),
                'comment': pf.get('comment', ''),
                'updatedAt': r.get('updated_at', 0),
            })

    step_comments = []
    for r in rows:
        for sc in (r.get('stepComments') or []):
            if isinstance(sc, dict) and sc.get('comment'):
                step_comments.append({
                    **sc,
                    'cohort': r.get('cohort', 'default'),
                    'language': r.get('language', 'nl'),
                })

    summary_metrics, extra = {}, {}
    if academy:
        summary_metrics, stations, _ = reporting.course_metrics(
            exp, rows, funnel, block_stats, _presentation_times(db, exp, rows))
        median_sec = (summary_metrics['activeSeconds'] or {}).get('median')
        cohort_comparison = reporting.cohort_summary(exp, all_rows, request.args, stamp)
        extra = {
            'stations': stations,
            'weekly': reporting.weekly_activity(
                rows, exp.get('publicRevisionWeeks', []), stamp, *reporting.period_bounds(request.args, stamp)),
            'cohortMeta': cohort_meta,
            'cohortSummary': cohort_comparison,
            'meetings': reporting.meeting_summary(all_rows),
            'groups': configured_groups,
            # The reset token still refers to the previous results while deletion is in progress.
            'resultsVersion': reporting.response_scope(exp)[1],
            'linkedMeetings': model.normalize_meetings((exp.get('share') or {}).get('meetings'), configured_groups),
        }
        if role == 'owner':
            reset = exp.get('_statisticsReset') or {}
            field, value = reporting.response_scope(exp)
            extra['statisticsReset'] = {
                'version': reset['previous'] if reset.get('pending') else value,
                'pending': bool(reset.get('pending')),
                'totalSessions': db.count('elearning_responses', [(field, '==', value)]),
            }
    else:
        durations = [
            max(0, float(r.get('updated_at', 0)) - float(r.get('started_at', 0)))
            for r in rows
            if r.get('started_at') and r.get('updated_at')
        ]
        median_sec = round(median(durations)) if durations else 0
    course = {'id': exp['id'], 'title': exp.get('title', ''), 'defaultLanguage': exp.get('defaultLanguage', 'nl'), 'modules': exp.get('modules', [])}
    if academy:
        share = exp.get('share') or {}
        course.update(role=role, deliveryMode=exp.get('deliveryMode', 'elearning'), coverMedia=model.course_cover(exp),
                      shareEnabled=bool(share.get('enabled')), collectResponses=model.collects_responses(share),
                      hasPublished=bool(share.get('enabled') or exp.get('publicRevisionWeeks')),
                      collectPilotFeedback=model.response_collection_options(share)['collectPilotFeedback'])
    return jsonify(
        expedition=course,
        summary={
            'totalSessions': len(rows),
            'completedSessions': completed_count,
            'completionRate': round((completed_count / len(own_pace)) * 100, 1) if own_pace else 0,
            'ownPaceSessions': len(own_pace),
            'liveSessions': len(rows) - len(own_pace),
            'answeredSessions': sum(bool(r.get('answers')) for r in rows),
            'medianSeconds': median_sec,
            'avgClarity': round(sum(clarity_scores) / len(clarity_scores), 2) if clarity_scores else None,
            'avgEngagement': round(sum(engagement_scores) / len(engagement_scores), 2) if engagement_scores else None,
            **summary_metrics,
        },
        cohorts=cohorts,
        funnel=funnel,
        blockStats=block_stats,
        pilotFeedback=feedback,
        stepComments=step_comments,
        **extra,
    )


def _group_conflict():
    return model.ElearningError('This group or meeting link has changed. Reload the page and try again.', 409)


def _upsert_groups(groups, incoming):
    """Older clients submit a list. Only named rows and supplied fields change."""
    if incoming is None:
        return groups
    if not isinstance(incoming, list):
        raise model.ElearningError('Groups must be a list.', 400)
    result = list(groups)
    positions = {group['slug']: i for i, group in enumerate(groups)}
    names = {group['name'].lower(): group['slug'] for group in groups}
    for incoming_group in incoming:
        if not isinstance(incoming_group, dict):
            raise model.ElearningError('Each group needs a name.', 400)
        slug = str(incoming_group.get('slug') or names.get(str(incoming_group.get('name', '')).strip().lower(), ''))
        index = positions.pop(slug, None)
        if index is None:
            result.append(incoming_group)
        else:
            result[index] = {**result[index], **incoming_group}
    return model.normalize_cohort_groups(result, strict=True)


def _edit_one_group(groups, change):
    if not isinstance(change, dict):
        raise _group_conflict()
    field = change.get('field')
    defaults = {'name': '', 'archived': False, 'mergedInto': '', 'paused': False}
    if not isinstance(field, str) or field not in defaults:
        raise _group_conflict()
    if 'previous' not in change or type(change.get('value')) is not type(defaults[field]):
        raise _group_conflict()
    current = next((g for g in groups if g['slug'] == change.get('slug')), None)
    if current is None:
        raise _group_conflict()
    value = change['value']
    old = current.get(field, defaults[field])
    if old == value:
        return groups
    if old != change['previous']:
        raise _group_conflict()
    if field == 'mergedInto' and value and not any(g['slug'] == value and g != current and not g.get('archived')
                                                   and not g.get('mergedInto') for g in groups):
        raise _group_conflict()
    return model.normalize_cohort_groups([{**g, field: value} if g is current else g for g in groups], strict=True)


def check_meeting_limit(links):
    if len(links) > model.MAX_LINKED_MEETINGS:
        raise model.ElearningError('You can link up to 500 meetings per expedition.', 400)


def _update_meeting_links(current, body, groups):
    links = model.normalize_meetings(current, groups)
    if 'meetings' not in body:
        return links
    changes = body['meetings']
    if not isinstance(changes, dict):
        raise _group_conflict()
    if 'previousMeetings' not in body:
        # A cached full map cannot distinguish the intended edit from another
        # editor's addition, removal or reassignment. Its original UI translates this prompt.
        if changes != links:
            raise model.ElearningError('The statistics have changed. Open the report again.', 409)
        return links
    previous = body['previousMeetings']
    if not isinstance(previous, dict) or previous.keys() != changes.keys():
        raise _group_conflict()
    slugs = {g['slug'] for g in groups}
    for meeting, target in changes.items():
        valid = model.MEETING_ID_RE.fullmatch(meeting) and isinstance(target, str) and (target in slugs or target in ('', 'default'))
        if not valid:
            raise _group_conflict()
        old = links.get(meeting, '')
        if old != previous[meeting] and old != target:
            raise _group_conflict()
        if target:
            links[meeting] = target
        else:
            links.pop(meeting, None)
    check_meeting_limit(links)
    return links


_MEETING_FIELDS = ['cohort', 'liveSessionCode', 'meeting', 'started_at', 'updated_at']


def _meeting_rows(db, course, meeting):
    """Only the chosen meeting, across all dates and all three forms of older live records."""
    match = model.MEETING_ID_RE.fullmatch(meeting)
    if not match:
        return
    scope_field, scope = reporting.response_scope(course)
    fields = [*_MEETING_FIELDS, 'expedition_id', 'statisticsScope']
    seen = set()
    # Each query uses a single field. A current row usually matches both its meeting and its code.
    lookups = [('meeting', '==', meeting), ('cohort', '==', meeting), ('liveSessionCode', 'in', [match[2].upper(), match[2]])]
    for field, operator, value in lookups:
        for row in db.list('elearning_responses', field, value, operator=operator, limit=None, fields=fields):
            if (row['_id'] not in seen and row.get('expedition_id') == course['id'] and row.get(scope_field) == scope
                    and reporting.meeting_id(row) == meeting):
                seen.add(row['_id'])
                yield row


def _remove_group_links(unit, scope, slug, links):
    """Keep groups with results, but allow old links whose meetings are gone to disappear."""
    has_rows = unit.group_has_responses(scope, slug)
    if links and (slug in links.values() or has_rows):
        rows = unit.list('elearning_responses', *scope, limit=None, fields=_MEETING_FIELDS)
        has_rows = False
        for row in rows:
            meeting = reporting.meeting_id(row)
            if links.get(meeting) == slug:
                raise model.ElearningError('Unlink the meetings and split merged groups before removing this group.', 409)
            if meeting not in links and row.get('cohort') == slug:
                has_rows = True
        links = {meeting: target for meeting, target in links.items() if target != slug}
    if has_rows:
        raise model.ElearningError('This group has results. Archive it or merge it with another group.', 409)
    return links


def _apply_group_changes(unit, exp, expedition_id, body, *, allow_pause=False):
    """Apply group and meeting edits to the state currently held by the course."""
    if not isinstance(body, dict):
        raise _group_conflict()
    share = exp.get('share') or {}
    groups = model.normalize_cohort_groups(share.get('groups'))
    added = None
    if 'add' in body:
        known = {g['slug'] for g in groups}
        groups = model.normalize_cohort_groups([*groups, {'name': body['add']}], strict=True)
        added = next(g for g in groups if g['slug'] not in known)
    elif 'update' in body:
        groups = _edit_one_group(groups, body['update'])
    elif 'groups' in body:
        groups = _upsert_groups(groups, body['groups'])
    links = _update_meeting_links(share.get('meetings'), body, groups)
    # A report left open during a reset or erasure cannot put the link back.
    if 'previousMeetings' in body and 'meetings' in body:
        if 'resultsVersion' in body and body['resultsVersion'] != reporting.response_scope(exp)[1]:
            raise _group_conflict()
        for meeting, target in body['meetings'].items():
            rows = _meeting_rows(unit, exp, meeting)
            if 'resultsVersion' not in body and reporting.response_generation(exp):
                # An older tab cannot identify the results it saw. Only accept a selection
                # that leaves all participants in their existing group.
                if not target or {row['cohort'] for row in reporting.iter_placed_rows(exp, rows)} != {target}:
                    raise _group_conflict()
            elif target and not next(rows, None):
                raise _group_conflict()
            elif not target and any(row.get('liveSessionCode') or row.get('cohort') not in (None, '', 'default', meeting)
                                    for row in rows):
                # An older unlink could split this room's existing and future votes or bring
                # a deleted group back. The current report sets an explicit 'default'.
                raise _group_conflict()
    if 'remove' in body:
        slug = body['remove']
        group = next((g for g in groups if g['slug'] == slug), None)
        if group:
            if 'previous' in body and group != body['previous']:
                raise _group_conflict()
            if any(g.get('mergedInto') == slug for g in groups):
                raise model.ElearningError('Unlink the meetings and split merged groups before removing this group.', 409)
            links = _remove_group_links(unit, reporting.response_scope({**exp, 'id': expedition_id}), slug, links)
            groups = [g for g in groups if g['slug'] != slug]
    if not allow_pause:
        # Report editors can manage labels and meetings but cannot change access,
        # even by posting a legacy full group list.
        prior = model.normalize_cohort_groups(share.get('groups'))
        if _group_pauses(prior) != _group_pauses(groups):
            raise model.ElearningError('Only the expedition owner can change this setting.', 403)
    return {'groups': groups, 'meetings': links}, added


def update_groups(runtime, expedition_id: str):
    identity(runtime, required=True)
    body = payload()

    def change(unit):
        _, exp, role, _, _ = access(runtime, expedition_id, 'edit', unit=unit,
                                    course_fields=('id', 'share', '_statisticsReset', 'deliveryMode'))
        changes, added = _apply_group_changes(unit, exp, expedition_id, body,
                                              allow_pause=role == 'owner' and exp.get('deliveryMode') != 'presentation')
        unit.update_fields(_exp_path(expedition_id), {'share': {**(exp.get('share') or {}), **changes}})
        return jsonify(**changes, **({'added': added} if added else {}))

    return _store(runtime).atomic(change)


def meeting_participants(runtime, expedition_id: str, meeting: str):
    """The owner confirms the whole meeting even when the report shows only one day."""
    db, course, _, _, _ = access(runtime, expedition_id, required='owner', course_fields=('id', '_statisticsReset'))
    count = sum(1 for _ in _meeting_rows(db, course, meeting))
    if not count:
        raise model.ElearningError('The statistics have changed. Open the report again.', 409)
    return jsonify(id=meeting, participants=count, version=reporting.response_scope(course)[1])


def erase_meeting(runtime, expedition_id: str):
    """Remove the stored answers of one live meeting for good, for example after a rehearsal."""
    db, course, _, _, _ = access(runtime, expedition_id, required='owner', course_fields=('id', '_statisticsReset'))
    body = payload()
    meeting = str(body.get('meeting') or '')
    if body.get('version', expedition_id) != reporting.response_scope(course)[1]:
        raise model.ElearningError('The statistics have changed. Open the report again.', 409)
    found = list(_meeting_rows(db, course, meeting))
    if not found or body.get('participants') != len(found):
        raise model.ElearningError('The statistics have changed. Open the report again.', 409)
    codes = sorted({str(row['liveSessionCode']) for row in found if row.get('liveSessionCode')})
    if codes:
        from lecture_processor.services import elearning_live
        scope_field, scope = reporting.response_scope(course)
        known = {row['_id'] for row in found}
        for code in codes:
            # A session that still runs ends first, so the room stops showing the answers and adds none.
            elearning_live.close_erased_meeting(db, expedition_id, code, runtime=runtime, scope=(scope_field, scope))
            # Answers that arrived since the report was read belong to the meeting too.
            late = [row for row in db.list('elearning_responses', 'liveSessionCode', code, limit=None,
                                           fields=[*_MEETING_FIELDS, scope_field])
                    if row.get(scope_field) == scope and row['_id'] not in known]
            found += [row for row in late if reporting.meeting_id(row) == meeting]
            known.update(row['_id'] for row in late)
    for start in range(0, len(found), RESPONSE_RESET_PAGE):
        page = found[start:start + RESPONSE_RESET_PAGE]

        def erase(unit, page=page, last=start + len(page) == len(found)):
            _, current, _, _, _ = access(runtime, expedition_id, required='owner', unit=unit,
                                         course_fields=('id', 'share', '_statisticsReset'))
            if reporting.response_scope(current) != reporting.response_scope(course):
                raise model.ElearningError('The statistics have changed. Open the report again.', 409)
            share = current.get('share') or {}
            changes = {}
            if last and meeting in (share.get('meetings') or {}):
                links = dict(share['meetings'])
                del links[meeting]
                changes['share'] = {**share, 'meetings': links}
            _invalidate_overview(unit, expedition_id, **changes)
            for row in page:
                unit.delete('elearning_responses/' + (row.get('_id') or row['id']))

        db.atomic(erase)
    return jsonify(erased=len(found))


def export_responses_csv(runtime, expedition_id: str, extension='csv', *, locale='nl'):
    db, exp, _, _, _ = access(runtime, expedition_id, required='edit')
    cohort_filter = str(request.args.get('cohort') or '').strip()
    lang_filter = str(request.args.get('language') or '').strip().lower()
    if current_app.config.get('XPED_ACADEMY'):
        stamp = now()
        # Building a workbook is the heaviest request; a second one waits its turn in the
        # browser instead of reading every session and taking another of the few request threads.
        if extension == 'xlsx' and not _excel_export.acquire(blocking=False):
            raise model.ElearningError('Another download is being prepared. Try again in a moment.', 429)
        try:
            scoped = reporting.filter_responses(_report_rows(db, exp, request.args, stamp), request.args, stamp)
            presentation_times = _presentation_times(db, exp, scoped) if extension == 'xlsx' else None
            buf, media, filename = reporting.export_file(exp, scoped, extension, stamp, request.args,
                                                         locale=locale, presentation_times=presentation_times)
        finally:
            if extension == 'xlsx':
                _excel_export.release()
        try:
            size = buf.seek(0, io.SEEK_END)
            buf.seek(0)
            response = send_file(buf, mimetype=media, as_attachment=True, download_name=filename, conditional=False)
            response.content_length = size
            return response.make_conditional(request, accept_ranges=True, complete_length=size)
        except BaseException:
            buf.close()
            raise
    all_rows = _clean_report_rows(exp, db.list('elearning_responses', *reporting.response_scope(exp), limit=None))
    rows = [
        r for r in all_rows
        if (not cohort_filter or r.get('cohort') == cohort_filter)
        and (not lang_filter or r.get('language') == lang_filter)
    ]
    block_ids = []
    for mod in exp.get('modules', []):
        for step in mod.get('steps', []):
            for blk in step.get('blocks', []):
                if blk['type'] in reporting.ANSWERED_TYPES:
                    block_ids.append(blk['id'])

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(['session_id', 'cohort', 'language', 'completed', 'clarity', 'engagement', 'pilot_comment'] + block_ids)
    for r in rows:
        pf = r.get('pilotFeedback') or {}
        ans = r.get('answers') or {}
        row_out = [
            r.get('session_id', ''),
            r.get('cohort', 'default'),
            r.get('language', 'nl'),
            'yes' if r.get('completed') else 'no',
            pf.get('clarity', ''),
            pf.get('engagement', ''),
            pf.get('comment', ''),
        ]
        for bid in block_ids:
            val = ans.get(bid, '')
            if isinstance(val, (list, dict)):
                val = json.dumps(val, ensure_ascii=False)
            row_out.append(str(val))
        writer.writerow(sanitize_csv_row(row_out))

    scope_parts = []
    if cohort_filter and _COHORT_RE.fullmatch(cohort_filter):
        scope_parts.append(cohort_filter)
    if lang_filter in model.SUPPORTED_LANGUAGES:
        scope_parts.append(lang_filter)
    scope_suffix = '-' + '-'.join(scope_parts) if scope_parts else ''

    return send_file(
        io.BytesIO(buf.getvalue().encode('utf-8-sig')),
        mimetype='text/csv; charset=utf-8',
        as_attachment=True,
        download_name=f'xped-responses-{expedition_id}{scope_suffix}.csv',
    )


def outline_results(runtime, expedition_id):
    if request.args.get('totalOnly') == '1':
        # The deletion dialog needs only the number of sessions: count them in the index.
        store, course, _, _, _ = access(runtime, expedition_id, required='edit',
                                        course_fields=('id', '_statisticsReset'))
        field, value = reporting.response_scope({**course, 'id': expedition_id})
        return jsonify(totalSessions=store.count('elearning_responses', [(field, '==', value)]))
    store, course, _, _, _ = access(runtime, expedition_id, required='edit')
    block_ids = request.args.getlist('block')
    if block_ids:
        # Asked before questions are deleted: the sessions that answered at least one of them.
        # Older questions can have names that are no longer accepted for new blocks.
        # Treat each name as a literal key, including any dots or spaces.
        fields = sorted({FieldPath('answers', bid).to_api_repr() for bid in block_ids if bid})
        if not fields:
            return jsonify(answers=0)
        rows = store.stream('elearning_responses', *reporting.response_scope(course), limit=None, fields=fields)
        factor_id = request.args.get('factor')
        if factor_id and len(block_ids) == 1:
            # Asked before one item of a balance is removed: the sessions that gave it a score.
            return jsonify(answers=sum(factor_id in balance.scores((row.get('answers') or {}).get(block_ids[0]))['factors']
                                       for row in rows))
        return jsonify(answers=sum(any((row.get('answers') or {}).get(block_id) is not None for block_id in block_ids)
                                   for row in rows))
    ids = [step['id'] for module in course.get('modules', []) for step in module.get('steps', [])]
    rows = store.list('elearning_responses', *reporting.response_scope(course), limit=None,
                      fields=('visitedStepIds', 'activeTimeDisclosure', 'stepSeconds', 'cohort', 'meeting', 'liveSessionCode'))
    visits = Counter()
    samples = {sid: [] for sid in ids}
    for row in rows:
        visits.update(set(row.get('visitedStepIds') or []))
        if reporting.meeting_id(row):
            continue
        for sid, seconds in reporting.measured_seconds(row).items():
            if sid in samples:
                samples[sid].append(seconds)
    return jsonify(totalSessions=len(rows), steps={sid: {'reached': visits[sid], 'time': reporting.quartiles(samples[sid])}
                                                   for sid in ids})
