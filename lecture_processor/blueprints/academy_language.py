"""Interface language and isolated Studio catalogs for xPED Academy."""
from __future__ import annotations

from functools import lru_cache
import hashlib
import json
import re

from flask import Blueprint, Response, abort, g, jsonify, request, url_for
from google.api_core.exceptions import GoogleAPICallError

from lecture_processor.locales.academy import LANGUAGES, catalog
from lecture_processor.services import elearning_service
from lecture_processor.runtime.container import get_runtime

academy_language_bp = Blueprint('academy_language', __name__)


@lru_cache(maxsize=2)
def _all_messages(language):
    return {key: value for messages in catalog(language).values() for key, value in messages.items()}


_PLURAL = re.compile(r'^\{(\w+),\s*plural,\s*(.*)\}$', re.DOTALL)
_VARIANT = re.compile(r'\s*(one|other|=-?\d+)\s*\{((?:[^{}]|\{\w+\})*)\}\s*')
_FIELD = re.compile(r'\{(\w+)\}')


@lru_cache(maxsize=2048)
def compile_message(text):
    """Compile the catalog's ICU cardinal messages once for both renderers.

    The Academy supports integer counters in NL and DE, exact matches, and
    named arguments inside each branch. Other messages remain simple strings.
    """
    if not re.search(r'\{\w+,\s*plural,', text):
        return text
    match = _PLURAL.fullmatch(text)
    if not match:
        raise ValueError(f'Invalid cardinal message: {text}')
    field, body = match.groups()
    choices = {}
    pos = 0
    while pos < len(body):
        variant = _VARIANT.match(body, pos)
        if not variant or variant[1] in choices:
            raise ValueError(f'Invalid cardinal variants: {text}')
        choices[variant[1]] = variant[2]
        pos = variant.end()
    if 'other' not in choices:
        raise ValueError(f'Missing other cardinal variant: {text}')
    return {'plural': field, 'choices': choices}


def format_message(message, values):
    compiled = compile_message(message)
    if isinstance(compiled, str):
        return _FIELD.sub(lambda match: str(values.get(match[1], match[0])), compiled)
    count = values[compiled['plural']]
    if type(count) is not int:
        raise ValueError('Academy plural counts must be integers')
    choices = compiled['choices']
    # NL and DE both use "one" for the integer 1 and its negative counterpart.
    phrase = choices.get(f'={count}', choices.get('one' if abs(count) == 1 else 'other', choices['other']))
    localized = f'{count:,}'.replace(',', '.')
    return re.sub(r'#|\{(\w+)\}', lambda m: localized if m[0] == '#' else str(values.get(m[1], m[0])), phrase)


def language():
    chosen = getattr(g, 'academy_player_language', None) or request.cookies.get('xped-language')
    return chosen if chosen in LANGUAGES else 'nl'


def translate(key, **values):
    return format_message(_all_messages(language())[key], values)


SECTIONS = ('account', 'signin', 'library', 'builder', 'report', 'player',
            'shared', 'overview', 'workspace', 'indexes', 'presenter', 'live', 'drawings')
# The editor previews cards in all course languages.
_CARD_WORDS = ('balance.', 'takeHome.')


def _participant_messages(groups, section):
    """Include just the participant UI so a language change never reloads a draft or rejoins a room."""
    messages = {**groups['activity'], **groups[section]}
    messages.update((key, value) for key, value in groups['shared'].items()
                    if key.startswith(('participation.', 'statement.', 'validation.'))
                    or key in ('Cancel', 'motion.play', 'motion.stop', 'motion.replay'))
    for key in ('Privacy', 'Voortgang', 'xPEDitie Route'):
        messages[key] = groups['templates'][key]
    if section == 'live':
        messages['presenter.brandTitle'] = groups['slide']['presenter.brandTitle']
    return messages


@lru_cache(maxsize=len(LANGUAGES) * len(SECTIONS))
def _catalog_script(language_code, section):
    """Return the section's script and a hash of its content, built once per process."""
    groups = catalog(language_code)
    selected = dict(groups.get('shared', {}))
    if section in ('overview', 'library', 'builder', 'report', 'player', 'presenter', 'live'):
        selected.update(groups.get('model', {}))
    if section in ('builder', 'player', 'presenter', 'live'):
        selected.update(groups.get('activity', {}))
    if section in ('live', 'player'):
        selected.update(_participant_messages(groups, section))
    if section in ('builder', 'drawings'):
        # The library page and the slide editor share the drawing editor.
        selected.update(groups.get('drawing', {}))
    if section == 'drawings':
        selected.update((key, groups['activity'][key]) for key in ('Text formatting', 'Italic text', 'Underline text'))
    if section in ('builder', 'presenter'):
        # The editor's beamer preview draws the same slides as the presenter.
        selected.update(groups.get('slide', {}))
    if section == 'workspace':
        # History names the feedback questions exactly as they appear in the editor.
        selected.update((key, value) for key, value in groups['builder'].items()
                        if key in ('feedbackEditor.title', 'Completion page', 'builder.trDrawings', 'builder.translationDrawings')
                        or key.startswith(('feedbackEditor.field.', 'endCards.')))
        # So does it name the words of a balance.
        selected.update((key, value) for key, value in groups['model'].items() if key.startswith('balanceTexts.'))
    selected.update(groups.get(section, {}))
    selected = {key: compile_message(value) for key, value in selected.items()}
    body = 'window.XpedMessages=' + json.dumps(selected, ensure_ascii=False, separators=(',', ':')) + ';'
    if section in ('builder', 'player', 'live', 'presenter', 'report'):
        # The language of a statement follows the presented course, even on a phone in another language.
        others = {}
        for code in LANGUAGES:
            if code == language_code:
                continue
            other = catalog(code)
            words = {key: value for key, value in other['shared'].items() if key.startswith('statement.')}
            if section in ('live', 'player'):
                words.update((key, compile_message(value)) for key, value in _participant_messages(other, section).items())
            if section in ('builder', 'presenter'):
                words.update({key: compile_message(value) for key, value in other['activity'].items()
                              if key.startswith(_CARD_WORDS)})
            others[code] = words
        body += 'window.XpedMessagesIn=' + json.dumps(others, ensure_ascii=False, separators=(',', ':')) + ';'
    return body, hashlib.sha256(body.encode('utf-8')).hexdigest()[:16]


def messages_url(section, language_code=None):
    """URL of a catalog script that names its content, so browsers may keep it."""
    language_code = language_code or language()
    _, version = _catalog_script(language_code, section)
    return url_for('academy_language.messages', language_code=language_code, section=section, v=version)


@lru_cache(maxsize=1)
def room_messages():
    """The texts that slides show the room, in every language. A beamer shows them in the language it presents
    in, which need not be the presenter's own."""
    return {code: {key: compile_message(value) for key, value in catalog(code).get('slide', {}).items()} for code in LANGUAGES}


@academy_language_bp.app_context_processor
def locale_context():
    locale = language()
    return dict(academy_locale=locale, xped_t=translate,
                xped_copy=lambda nl, de: de if locale == 'de' else nl,
                xped_messages_url=messages_url, xped_t_all=translations, xped_room_messages=room_messages)


def translations(*keys):
    """The given messages in every Academy language, for a page that shows course content in another language."""
    return {code: {key: _all_messages(code)[key] for key in keys} for code in LANGUAGES}


@academy_language_bp.get('/academy/messages/<language_code>/<section>.js')
def messages(language_code, section):
    if language_code not in LANGUAGES or section not in SECTIONS:
        abort(404)
    body, version = _catalog_script(language_code, section)
    result = Response(body, mimetype='text/javascript')
    if request.args.get('v') == version:
        # A versioned URL changes whenever the catalog does.
        result.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
        return result
    result.cache_control.public = True
    result.cache_control.max_age = 0
    result.add_etag()
    return result.make_conditional(request)


@academy_language_bp.route('/api/academy/preferences', methods=('GET', 'PUT'))
def account_preferences():
    runtime = get_runtime()
    user = runtime.verify_firebase_token(request)
    if not user:
        return jsonify(error='Sign in required'), 401
    uid = user['uid']
    profile_path = 'academy_users/' + uid
    try:
        if request.method == 'GET':
            admin = elearning_service._is_studio_admin(runtime, user)
            if request.args.get('fields') == 'studioAdmin':
                return jsonify(studioAdmin=admin)
            profile = elearning_service._store(runtime).get(profile_path) or {}
            locale = profile.get('language')
            return jsonify(language=locale if locale in LANGUAGES else None, studioAdmin=admin)
        data = elearning_service.request_json()
        locale = data.get('language') if isinstance(data, dict) else None
        if locale not in LANGUAGES:
            return jsonify(error='Unsupported language'), 400

        def save(tx):
            removal = tx.get('account_deletions/' + uid)
            if removal and removal.get('status') != 'cancelled':
                return False
            profile = tx.get(profile_path) or {}
            tx.put(profile_path, {**profile, 'language': locale})
            return True

        if not elearning_service._store(runtime).atomic(save):
            return jsonify(error='This account is being removed.'), 409
        return jsonify(language=locale)
    except GoogleAPICallError:
        return jsonify(error='Preferences are temporarily unavailable.'), 503


def learner_language(available):
    """The first browser language sets the default. Course links may request an offered language."""
    browser = request.headers.get('Accept-Language', '').split(',', 1)[0].split(';', 1)[0].strip().lower()
    first = 'de' if browser.split('-')[0] == 'de' else 'nl'
    requested = request.args.get('lang')
    for option in (requested, request.cookies.get('xped-course-language'), first, 'nl', 'de'):
        if option in available:
            return option
    return first
