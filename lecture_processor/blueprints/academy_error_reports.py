"""Script errors that authors' browsers send from Studio pages, so problems can be found and fixed.

Only signed-in authors send them, from the Studio and the editor (static/js/academy-error-report.js).
A report holds a short message, the script file with its line and column, the first lines of the stack in
the Studio's own scripts, the page's route name, the interface language and the app version. Every field is
checked again here and anything else in a request is ignored. Reports are written to the log; nothing is stored.
"""
from __future__ import annotations

import json
import logging
import re

from flask import Blueprint, current_app, jsonify, request

from lecture_processor.domains.rate_limit import limiter
from lecture_processor.runtime.container import get_runtime
from lecture_processor.services import academy_limits

academy_error_reports_bp = Blueprint('academy_error_reports', __name__)
logger = logging.getLogger(__name__)

MAX_BODY_BYTES = 4 * 1024
WINDOW_SECONDS = 600
# A page sends at most ten reports, so an author who reloads a broken page a few times stays well inside these.
REPORTS_PER_AUTHOR = 30
REPORTS_PER_NETWORK = 120
MAX_MESSAGE = 300
MAX_FRAMES = 8
MAX_POSITION = 10_000_000

_CONTROL = re.compile(r'[\x00-\x1f\x7f\u2028\u2029]+')
_LINK = re.compile(r'\b[a-z][a-z0-9+.-]*://[^\s"\'<>)]+', re.IGNORECASE)
_PATH = re.compile(r'(^|\s)/\S*')
_EMAIL = re.compile(r'[^\s@"\'<>()]+@[^\s@"\'<>()]+\.[a-z]{2,}', re.IGNORECASE)
_QUOTED = re.compile(r'"[^"]*"')
_LONG_QUOTED = re.compile(r"'[^']{41,}'")
_ID = re.compile(r'\b(?=[\w-]*\d)[\w-]{12,}\b')
_SPACE = re.compile(r'\s+')
_FILE = re.compile(r'[A-Za-z0-9._-]{1,80}\.js')
_FRAME = re.compile(r'(?:[A-Za-z0-9_$.]{1,60} )?[A-Za-z0-9._-]{1,80}\.js:\d{1,8}:\d{1,8}')
_VERSION = re.compile(r'[A-Za-z0-9._-]{1,40}')


def clean_message(text):
    """The message without links, paths, addresses, quoted values or long identifiers, on one line."""
    text = _CONTROL.sub(' ', str(text))
    text = _LINK.sub('[url]', text)
    text = _PATH.sub(lambda match: match[1] + '[path]', text)
    text = _EMAIL.sub('[email]', text)
    text = _QUOTED.sub('"…"', text)
    text = _LONG_QUOTED.sub("'…'", text)
    text = _ID.sub('[id]', text)
    return _SPACE.sub(' ', text).strip()[:MAX_MESSAGE]


def _position(value):
    return value if type(value) is int and 0 <= value <= MAX_POSITION else 0


def _report(body):
    """The allowed fields of a report, each checked; None when there is no message."""
    message = clean_message(body.get('message')) if isinstance(body.get('message'), str) else ''
    if not message:
        return None
    file = body.get('file')
    stack = body.get('stack')
    route = body.get('route')
    language = body.get('language')
    version = body.get('version')
    return {
        'route': route if isinstance(route, str) and route in current_app.view_functions else '',
        'version': version if isinstance(version, str) and _VERSION.fullmatch(version) else '',
        'language': language if language in ('nl', 'de') else '',
        'file': file if isinstance(file, str) and _FILE.fullmatch(file) else '',
        'line': _position(body.get('line')),
        'column': _position(body.get('column')),
        'message': message,
        'stack': [frame for frame in stack if isinstance(frame, str) and _FRAME.fullmatch(frame)][:MAX_FRAMES]
        if isinstance(stack, list) else [],
    }


def _too_many(retry):
    return jsonify(error='Please wait a moment before trying again.'), 429, {'Retry-After': str(retry)}


@academy_error_reports_bp.post('/api/academy/error-reports')
def error_report():
    runtime = get_runtime()
    allowed, retry = limiter.check_rate_limit(
        key='academy:error-reports:network:' + academy_limits.address(), limit=REPORTS_PER_NETWORK,
        window_seconds=WINDOW_SECONDS, runtime=runtime, local_only=True,
    )
    if not allowed:
        return _too_many(retry)
    # A body without a declared length is cut off at the same size while it is read.
    request.max_content_length = MAX_BODY_BYTES
    if request.content_length is not None and request.content_length > MAX_BODY_BYTES:
        return jsonify(error='This report is too large.'), 413
    user = runtime.verify_firebase_token(request)
    if not user:
        return jsonify(error='Sign in required'), 401
    allowed, retry = limiter.check_rate_limit(
        key='academy:error-reports:author:' + user['uid'], limit=REPORTS_PER_AUTHOR,
        window_seconds=WINDOW_SECONDS, runtime=runtime, local_only=True,
    )
    if not allowed:
        return _too_many(retry)
    body = request.get_json(silent=True)
    report = _report(body) if isinstance(body, dict) else None
    if report is None:
        return jsonify(error='A report needs a message.'), 400
    logger.warning(
        'A Studio page reported a script error: route=%s version=%s language=%s file=%s line=%s column=%s '
        'message=%s stack=%s',
        report['route'] or '-', report['version'] or '-', report['language'] or '-', report['file'] or '-',
        report['line'], report['column'], json.dumps(report['message'], ensure_ascii=False),
        ' | '.join(report['stack']) or '-',
    )
    return '', 204
