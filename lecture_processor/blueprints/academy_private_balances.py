"""Standalone, untracked scale editor and fixed-path endpoints for encrypted copies."""
from __future__ import annotations

import base64
import re

from flask import Blueprint, current_app, g, jsonify, render_template, request
from google.api_core.exceptions import GoogleAPICallError

from lecture_processor.blueprints.academy_language import LANGUAGES, learner_language
from lecture_processor.domains.elearning.model import ElearningError
from lecture_processor.runtime.container import get_runtime
from lecture_processor.services import academy_limits, academy_private_balances as copies, elearning_service as studio

private_balances = Blueprint('private_balances', __name__)
API = '/api/academy/private-balances'
# A single link can include all the scales in a course plus the participant's
# own items. Allow 1,020,000 encrypted bytes within one storage document.
_MAX_ENVELOPE_CHARS = 1_360_000
_FIELDS = {
    'create': {'grant', 'proof', 'envelope'},
    'read': {'handle', 'proof'},
    'open': {'handle', 'proof', 'revision'},
    'save': {'handle', 'proof', 'revision', 'envelope'},
    'delete': {'handle', 'proof', 'revision'},
}


@private_balances.errorhandler(ElearningError)
def declined(error):
    return jsonify(error='denied'), error.status


@private_balances.errorhandler(GoogleAPICallError)
def unavailable(_error):
    return jsonify(error='unavailable'), 503


@private_balances.app_template_global()
def balance_creation_grant(course):
    if course and any(block.get('type') == 'balance_scale' and block.get('settings', {}).get('saveToSummary') is not False
                      for module in course.get('modules', []) if module.get('visibleToLearners') is not False
                      for step in module.get('steps', []) for block in step.get('blocks', [])):
        return copies.creation_grant()
    return ''


@private_balances.after_request
def private_headers(response):
    response.headers['Cache-Control'] = 'private, no-store'
    response.headers['X-Robots-Tag'] = 'noindex, nofollow, noarchive'
    return response


@private_balances.get('/mijn-weegschaal')
def revisit():
    g.academy_player_language = learner_language(LANGUAGES)
    return render_template('academy/private_balance.html', academy_view='live_join')


@private_balances.route(API + '/settings', methods=['GET', 'POST'])
def settings():
    runtime = get_runtime()
    studio._require_studio_admin(runtime)
    store = studio._store(runtime)
    if request.method == 'GET':
        return jsonify(copies.public_settings(copies.settings(store)))
    request.max_content_length = 1024
    data = studio.payload()
    action = data.get('action')
    if (action not in ('pause', 'resume', 'deleteAll') or type(data.get('revision')) is not int
            or data.get('confirm') is not True):
        return jsonify(error='invalid'), 400
    state = copies.change_settings(store, action, data['revision'])
    if state is None:
        return jsonify(error='conflict'), 409
    if action == 'deleteAll':
        current_app.extensions['private_balance_cleanup'].set()
        # A small deletion finishes in this request, large ones resume across restarts.
        copies.cleanup_batch(store)
        state = copies.settings(store)
    return jsonify(copies.public_settings(state))


def _token(value, length):
    return isinstance(value, str) and len(value) == length and re.fullmatch(r'[a-zA-Z0-9_-]+', value)


def _validate_and_decode(data, action):
    if data.keys() != _FIELDS[action] or not _token(data['proof'], 43):
        return False
    if 'handle' in data and not _token(data['handle'], 22):
        return False
    if 'revision' in data and (type(data['revision']) is not int or data['revision'] < 1):
        return False
    if 'envelope' in data:
        text = data['envelope']
        if not isinstance(text, str) or not 64 <= len(text) <= _MAX_ENVELOPE_CHARS:
            return False
        try:
            data['envelope'] = base64.b64decode(text, validate=True)
        except ValueError:
            return False
    return True


@private_balances.post(API + '/<action>')
def operate(action):
    if action not in _FIELDS:
        return jsonify(error='invalid'), 404
    request.max_content_length = _MAX_ENVELOPE_CHARS + 10_000 if action in ('create', 'save') else 1024
    if not request.is_json or request.headers.get('Sec-Fetch-Site') == 'cross-site':
        return jsonify(error='denied'), 403
    data = studio.payload()
    if not _validate_and_decode(data, action):
        return jsonify(error='invalid'), 400
    store = studio._store(get_runtime())
    if action == 'create':
        grant = data['grant']
        if not isinstance(grant, str) or len(grant) > 256 or not copies.allowed(grant):
            return jsonify(error='denied'), 403
        refused = academy_limits.limit_private_creation()
        if refused is not None:
            return refused
        result, status = copies.create(store, data['proof'], data['envelope'])
    else:
        result, status = copies.access(store, action, **data)
    if 'envelope' in result:
        result['envelope'] = base64.b64encode(result['envelope']).decode('ascii')
    headers = {'Retry-After': str(result['retryAfter'])} if 'retryAfter' in result else {}
    return jsonify(result), status, headers
