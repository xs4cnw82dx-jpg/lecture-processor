#!/usr/bin/env python3
"""Run the real Flask app for the iOS app, with synthetic data only.

Routes, validation and credit accounting are the production code. Firestore,
Firebase sign-in, image storage and AI output are in-memory stand-ins, so no
request can reach a real account. Everything is gone when the process stops.

    .venv/bin/python ios/Tools/preview_server.py --port 5199

Sign in with any email address and a password of at least six characters.
The seeded account is `student@example.edu`.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import os
import re
import shutil
import struct
import sys
import tempfile
import time
import uuid
import wave
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from memory_firestore import MemoryFirestore, transactional  # noqa: E402
from preview_assistant import install_assistants  # noqa: E402
from preview_strava import install_strava  # noqa: E402
from scripts.isolated_runtime import force_isolated_provider_environment  # noqa: E402

SEED_EMAIL = 'student@example.edu'
SEED_PASSWORD = 'preview-only'

NOTES = """# Pain and the nervous system

Pain is an **output of the brain**, produced when it concludes that body tissue needs protection. It is not a direct measure of damage.

## From stimulus to experience

1. A stimulus activates *nociceptors* in the tissue.
2. The signal travels through the dorsal horn of the spinal cord.
3. The brain weighs the signal against context, memory and expectation.

> Nociception is neither sufficient nor necessary for pain.

### Fibre types

| Fibre | Speed | Typical sensation |
| --- | --- | --- |
| A-delta | Fast (5–30 m/s) | Sharp, well localised |
| C | Slow (0.5–2 m/s) | Dull, burning |

## Sensitisation

- **Peripheral sensitisation** lowers the threshold at the site of injury.
- **Central sensitisation** amplifies signals inside the central nervous system.
  - Allodynia: pain from a harmless stimulus.
  - Hyperalgesia: increased pain from a painful stimulus.

## Clinical relevance

Education, graded activity and sleep all influence how strongly the system protects. Persistent pain therefore needs a *biopsychosocial* view rather than a search for one damaged structure.
"""

TRANSCRIPT = """00:04 - Onderzoeker - Kun je iets vertellen over hoe je studeert voor een tentamen?
00:12 - Geïnterviewde - Ik begin meestal te laat, en dan probeer ik alles in twee dagen te lezen.
00:31 - Onderzoeker - Wat maakt het lastig om eerder te beginnen?
00:38 - Geïnterviewde - Ik weet vaak niet waar ik moet beginnen. Als iemand een planning voor me maakt, dan lukt het wel.
01:05 - Geïnterviewde - Flashcards helpen me echt, want dan merk ik direct wat ik nog niet weet."""

LONG_NOTES = "# Exercise physiology\n\n" + "\n\n".join(
    f"## Topic {i}: adaptation {i}\n\nTraining load {i} changes the **muscle** and the *tendon* in different ways. See [the guideline](https://example.org/g_{i}) for `load_{i}`.\n\n- First point of topic {i}\n- Second point with **bold text**\n  - A nested remark\n\n1. Warm up\n2. Load\n3. Recover\n\n### Details {i}\n\n> Load must match capacity.\n\nLine one of the paragraph\nLine two of the paragraph"
    for i in range(1, 25)) + "\n\n---\n\n```\ncode block\n  indented\n```\n\n| Phase | Weeks | Load | Goal |\n| --- | --- | --- | --- |\n| Early | 1–2 | Low | Settle symptoms |\n| Middle | 3–8 | Moderate | Build capacity |\n"
SYNCED_NOTES = "# Lecture on load\n<!-- audio:0-2000 -->\n\nIntroduction to load and capacity.\n\n## Tissue response\n<!-- audio:2000-5000 -->\n\nTissue adapts to load over weeks.\n\n- Muscle adapts fast\n- Tendon adapts slowly\n\n## Summary\n<!-- audio:5000-8000 -->\n\nPlan load step by step."

CARDS = [
    ('What is nociception?', 'The neural process of encoding harmful stimuli.'),
    ('Which fibres carry sharp, fast pain?', 'A-delta fibres.'),
    ('Which fibres carry dull, burning pain?', 'C fibres.'),
    ('What is allodynia?', 'Pain caused by a stimulus that is normally harmless.'),
    ('What is hyperalgesia?', 'An increased response to a stimulus that is normally painful.'),
    ('Where does the first synapse of the pain pathway lie?', 'In the dorsal horn of the spinal cord.'),
    ('What does the biopsychosocial model add?', 'It considers biological, psychological and social factors together.'),
    ('What is central sensitisation?', 'Amplified signalling inside the central nervous system.'),
    ('What does the gate control theory describe?', 'Non-painful input can reduce the transmission of pain signals.'),
    ('What is descending inhibition?', 'Brainstem pathways that dampen incoming nociceptive signals.'),
]
QUESTIONS = [
    ('Which structure contains the first synapse for nociceptive input?', ['Dorsal horn', 'Thalamus', 'Motor cortex', 'Cerebellum'], 'Dorsal horn', 'Primary afferents synapse in the dorsal horn.'),
    ('Which fibre type is unmyelinated?', ['A-alpha', 'A-beta', 'A-delta', 'C'], 'C', 'C fibres have no myelin sheath and conduct slowly.'),
    ('Pain from light touch is called…', ['Allodynia', 'Hyperalgesia', 'Analgesia', 'Anaesthesia'], 'Allodynia', 'Light touch is normally harmless.'),
    ('Which statement about pain is correct?', ['It always equals tissue damage', 'It is an output of the brain', 'It only occurs with inflammation', 'It ignores context'], 'It is an output of the brain', 'Context and expectation change the experience.'),
    ('What does graded activity aim to do?', ['Avoid all movement', 'Increase load step by step', 'Remove a structure', 'Test reflexes'], 'Increase load step by step', 'The load increases according to a plan, not according to pain.'),
]


def _tools_payload():
    return {
        'flashcards': [{'front': front, 'back': back} for front, back in CARDS],
        'test_questions': [
            {'question': q, 'options': options, 'answer': answer, 'explanation': why}
            for q, options, answer, why in QUESTIONS
        ],
    }


def _coding_payload(prompt):
    segments = []
    start = prompt.find('Transcript segments:')
    match = re.search(r'\[.*?\]\s*\n\s*\nRequired JSON shape', prompt[start:], re.S)
    if match:
        try:
            segments = json.loads(match.group(0).rsplit(']', 1)[0] + ']')
        except ValueError:
            segments = []
    names = ['Late start', 'Needs structure', 'Learning by testing']
    colors = ['amber', 'teal', 'violet']
    quotations = []
    for index, segment in enumerate(segment for segment in segments if len(str(segment.get('text', ''))) > 40):
        quotations.append({
            'segment_id': segment.get('segment_id') or segment.get('id'), 'quote': str(segment.get('text', ''))[:60].rsplit(' ', 1)[0],
            'code_refs': [f'c{index % 3 + 1}'], 'comment': 'Describes a study habit.',
        })
    return {
        'codes': [
            {'temp_id': f'c{i + 1}', 'name': name, 'description': f'Fragments about: {name.lower()}.',
             'color': colors[i], 'parent_temp_id': '', 'existing_code_id': ''}
            for i, name in enumerate(names)
        ],
        'quotations': quotations,
    }


def scripted_text(prompt):
    if 'qualitative research coding assistant' in prompt:
        return json.dumps(_coding_payload(prompt), ensure_ascii=False)
    if 'tasks and calendar events for their planner' in prompt:
        tomorrow, empty = (date.today() + timedelta(days=1)).isoformat(), dict.fromkeys(('end_date', 'end_time', 'location', 'priority', 'list', 'recurrence', 'notes'))
        return json.dumps({'items': [
            {**empty, 'source': 'overleg', 'kind': 'event', 'title': 'Overleg met Sanne', 'date': tomorrow, 'time': '15:30', 'end_time': '16:15', 'location': 'Coffee Company'},
            {**empty, 'source': 'verslag', 'kind': 'task', 'title': 'Verslag inleveren', 'date': tomorrow, 'time': None, 'priority': 1},
        ]})
    if '"flashcards"' in prompt or 'test_questions' in prompt:
        return json.dumps(_tools_payload())
    if 'Transcribe this voice note' in prompt:
        if os.path.exists(os.getenv('IOS_PREVIEW_VOICE_TEXT', '')):  # lets a test choose what was said
            said = Path(os.environ['IOS_PREVIEW_VOICE_TEXT']).read_text(encoding='utf-8').strip()
            return json.dumps({'title': 'Afspraken', 'tags': ['planning'], 'transcript': said}, ensure_ascii=False)
        return json.dumps({
            'title': 'Reminder about the pain lecture', 'tags': ['pain', 'revision'],
            'transcript': 'Remember to review the difference between nociception and pain.\n\nAlso ask about central sensitisation in the next seminar.',
        })
    if 'Transcribe this interview' in prompt:
        return TRANSCRIPT
    if 'interviewer analyst' in prompt:
        return '## Summary\n\n- The participant starts late and feels lost at the start.\n- A ready-made plan and flashcards help.'
    if 'transcript editor' in prompt:
        return '## Study habits\n\n' + TRANSCRIPT
    if 'transcript' in prompt.lower() and 'segments' in prompt and 'JSON' in prompt:
        return json.dumps({'full_transcript': 'Pain is an output of the brain.', 'segments': [
            {'start_ms': 0, 'end_ms': 4000, 'text': 'Pain is an output of the brain.'}]})
    if 'transcript of the attached audio' in prompt:
        return 'Welcome everyone. Today we look at how the nervous system produces pain.\n\nPain is an output of the brain, not a direct measure of damage.'
    return NOTES


def _generate(*, model, contents, config=None):
    time.sleep(float(os.getenv('IOS_PREVIEW_AI_SECONDS', '1.5')))
    texts = []
    for content in contents if isinstance(contents, list) else [contents]:
        for part in getattr(content, 'parts', None) or []:
            if getattr(part, 'text', None):
                texts.append(part.text)
    text = scripted_text('\n'.join(texts))
    usage = SimpleNamespace(prompt_token_count=1200, candidates_token_count=800, thoughts_token_count=0, total_token_count=2000)
    return SimpleNamespace(text=text, parsed=None, usage_metadata=usage,
                           candidates=[SimpleNamespace(finish_reason='STOP')])


def _error(message, status=400):
    from flask import jsonify
    return jsonify({'error': {'code': status, 'message': message}}), status


def install_identity(app, runtime):
    """The Firebase REST endpoints that the app calls, under the emulator's paths."""
    from flask import jsonify, request

    accounts = {}

    def account(email, password=None):
        key = email.strip().lower()
        if key not in accounts:
            accounts[key] = {'uid': 'seed-user' if key == SEED_EMAIL else 'user-' + uuid.uuid5(uuid.NAMESPACE_DNS, key).hex[:12],
                             'email': key, 'password': password, 'verified': key == SEED_EMAIL, 'auth_time': time.time()}
        return accounts[key]

    account(SEED_EMAIL, SEED_PASSWORD)

    def token_for(user):
        return f"preview-token.{user['uid']}"

    def session(user):
        return jsonify({'localId': user['uid'], 'email': user['email'], 'idToken': token_for(user),
                        'refreshToken': f"preview-refresh.{user['uid']}", 'expiresIn': '3600', 'registered': True})

    def by_token(token, prefix='preview-token.'):
        uid = str(token or '').removeprefix(prefix)
        return next((user for user in accounts.values() if user['uid'] == uid), None)

    root = '/identitytoolkit.googleapis.com/v1/accounts:'

    @app.post(root + 'signInWithPassword')
    def _sign_in():
        body = request.get_json(silent=True) or {}
        user = accounts.get(str(body.get('email', '')).strip().lower())
        if not user or user['password'] != body.get('password'):
            return _error('INVALID_LOGIN_CREDENTIALS')
        user['auth_time'] = time.time()
        return session(user)

    @app.post(root + 'signUp')
    def _sign_up():
        body = request.get_json(silent=True) or {}
        email, password = str(body.get('email', '')).strip().lower(), str(body.get('password', ''))
        if email in accounts:
            return _error('EMAIL_EXISTS')
        if len(password) < 6:
            return _error('WEAK_PASSWORD : Password should be at least 6 characters')
        return session(account(email, password))

    @app.post(root + 'sendOobCode')
    def _send_code():
        body = request.get_json(silent=True) or {}
        user = by_token(body.get('idToken')) or accounts.get(str(body.get('email', '')).lower())
        if body.get('requestType') == 'VERIFY_EMAIL' and user:
            user['verified'] = True
        return jsonify({'email': (user or {}).get('email', body.get('email', ''))})

    @app.post(root + 'lookup')
    def _lookup():
        user = by_token((request.get_json(silent=True) or {}).get('idToken'))
        if not user:
            return _error('INVALID_ID_TOKEN')
        return jsonify({'users': [{'localId': user['uid'], 'email': user['email'], 'emailVerified': user['verified']}]})

    @app.post('/securetoken.googleapis.com/v1/token')
    def _refresh():
        user = by_token(request.form.get('refresh_token') or (request.get_json(silent=True) or {}).get('refresh_token'), 'preview-refresh.')
        if not user:
            return _error('INVALID_REFRESH_TOKEN')
        return jsonify({'id_token': token_for(user), 'refresh_token': f"preview-refresh.{user['uid']}",
                        'expires_in': '3600', 'user_id': user['uid']})

    def decode(token):
        user = by_token(token)
        if user is None:
            raise ValueError('Unknown preview token')
        return {'uid': user['uid'], 'email': user['email'], 'email_verified': user['verified'], 'auth_time': user['auth_time']}

    fake_auth = runtime.auth
    patch.object(fake_auth, 'verify_id_token', lambda token, check_revoked=False, **_kwargs: decode(token)).start()
    patch.object(fake_auth, 'create_session_cookie', lambda token, expires_in=None, **_kwargs: 'cookie:' + token).start()
    patch.object(fake_auth, 'verify_session_cookie',
                 lambda cookie, check_revoked=False, **_kwargs: decode(str(cookie).removeprefix('cookie:'))).start()
    patch.object(fake_auth, 'delete_user', lambda uid, **_kwargs: None).start()
    patch.object(fake_auth, 'revoke_refresh_tokens', lambda uid, **_kwargs: None).start()
    return token_for(accounts[SEED_EMAIL])


def sample_audio(seconds=6):
    rate = 8000
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(rate)
        audio.writeframes(b''.join(
            struct.pack('<h', int(6000 * math.sin(2 * math.pi * (220 + 40 * (i // rate)) * i / rate)))
            for i in range(rate * seconds)))
    return buffer.getvalue()


def sample_pdf():
    from reportlab.pdfgen import canvas
    buffer = io.BytesIO()
    page = canvas.Canvas(buffer)
    page.drawString(72, 760, 'Pain and the nervous system')
    page.showPage()
    page.save()
    return buffer.getvalue()


def seed(app, token, log):
    client = app.test_client()
    headers = {'Authorization': f'Bearer {token}'}

    def call(method, path, body=None, *, data=None, expect=(200, 201, 202)):
        options = {'json': body} if data is None else {'data': data, 'content_type': 'multipart/form-data'}
        response = client.open(path, method=method, headers=headers, **options)
        if response.status_code not in expect:
            log(f'seed: {method} {path} -> {response.status_code} {response.get_data(as_text=True)[:300]}')
        return response.get_json(silent=True) or {}

    call('GET', '/api/auth/user')
    folders = {}
    for name, extra in (('Pain sciences', {'color': 'blue'}), ('Research methods', {'color': 'amber'})):
        folders[name] = call('POST', '/api/study-folders', {'name': name, 'course': 'Physiotherapy', **extra}).get('folder_id', '')
    tools = _tools_payload()
    packs = [
        call('POST', '/api/study-packs', {'title': title, 'folder_id': folders.get(folder, ''), 'notes_markdown': notes,
                                          'flashcards': cards, 'test_questions': questions, 'course': 'Physiotherapy',
                                          'subject': folder}).get('study_pack_id', '')
        for title, folder, notes, cards, questions in (
            ('Pain and the nervous system', 'Pain sciences', NOTES, tools['flashcards'], tools['test_questions']),
            ('Sensitisation and load', 'Pain sciences', NOTES.replace('# Pain and the nervous system', '# Sensitisation and load'), tools['flashcards'][3:], tools['test_questions'][2:]),
            ('Qualitative interviewing', 'Research methods', '# Qualitative interviewing\n\nOpen questions first, then probe.', tools['flashcards'][:4], []),
            ('Anatomy of the shoulder', '', '# Anatomy of the shoulder\n\nThe rotator cuff has four muscles.', tools['flashcards'][:6], tools['test_questions'][:3]),
        )
    ]
    today = date.today()
    progress = {}
    for index in range(len(CARDS)):
        progress[f'fc_{index}'] = {
            'seen': 3, 'correct': 2, 'wrong': 1, 'level': 'familiar', 'interval_days': 3 if index % 2 else 1,
            'last_review_date': (today - timedelta(days=3)).isoformat(), 'next_review_date': today.isoformat(),
        }
    call('PUT', '/api/study-progress', {'card_states': {packs[0]: progress}, 'daily_goal': 20, 'timezone': 'Europe/Amsterdam'})
    call('POST', '/upload', data={'mode': 'interview', 'study_pack_title': 'Student interview 1', 'interview_features': 'summary,sections',
                                  'audio': (io.BytesIO(sample_audio()), 'interview.wav')})
    call('POST', '/api/voice-notes', data={'title': '', 'audio': (io.BytesIO(sample_audio(4)), 'note.wav')})
    call('POST', '/upload', data={'mode': 'lecture-notes', 'study_pack_title': 'Lecture 4: Nociception', 'study_features': 'both',
                                  'pdf': (io.BytesIO(sample_pdf()), 'slides.pdf'), 'audio': (io.BytesIO(sample_audio(8)), 'lecture.wav')})
    preferences = {'timezone': 'Europe/Amsterdam', 'default_session_minutes': 45,
                   'availability': [{'weekday': day, 'start': '18:00', 'end': '20:00'} for day in range(7)]}
    call('PUT', '/api/study-plan/preferences', preferences)
    preview = call('POST', '/api/study-plan/preview', {
        'goal': {'title': 'Pain sciences exam', 'exam_date': (today + timedelta(days=21)).isoformat(), 'pack_ids': packs[:2]},
        'preferences': preferences})
    if preview:
        proposal = preview.get('proposal') or preview
        call('POST', '/api/study-plan/apply', {'proposal_id': proposal.get('proposal_id'), 'idempotency_key': uuid.uuid4().hex})
    seed_library(app, token, log)
    log('seed: finished')


def seed_library(app, token, log):
    """Nested folders, a long pack, pictures on cards and notes that follow the recording."""
    from PIL import Image, ImageDraw
    from lecture_processor.runtime.container import get_runtime
    runtime = get_runtime(app)
    client = app.test_client(); headers = {'Authorization': f'Bearer {token}'}
    def call(method, path, body=None, data=None):
        kw = {'json': body} if data is None else {'data': data, 'content_type': 'multipart/form-data'}
        r = client.open(path, method=method, headers=headers, **kw)
        if r.status_code >= 300: log(f'seed: {method} {path} {r.status_code} {r.get_data(as_text=True)[:200]}')
        return r.get_json(silent=True) or {}
    runtime.db.collection('users').document('seed-user').update({'study_pictures_enabled': True})
    folders = call('GET', '/api/study-folders')['folders']
    pain = next(f['folder_id'] for f in folders if f['name'] == 'Pain sciences')
    sub = call('POST', '/api/study-folders', {'name': 'Week 1 – Basics', 'parent_folder_id': pain, 'course': 'Physiotherapy', 'exam_date': '2027-01-20'})['folder_id']
    call('POST', '/api/study-folders', {'name': 'Interview rounds', 'parent_folder_id': '__interviews__'})
    long = call('POST', '/api/study-packs', {'title': 'Exercise physiology, complete course reader', 'folder_id': sub, 'course': 'Physiotherapy', 'subject': 'Physiology', 'semester': 'Semester 2', 'block': 'Block 3', 'notes_markdown': LONG_NOTES,
        'flashcards': [{'front': f'What is adaptation {i}?', 'back': f'The change after load {i}, which shows in **muscle** and tendon.'} for i in range(1, 60)]})['study_pack_id']
    sync = call('POST', '/api/study-packs', {'title': 'Lecture with synced audio', 'notes_markdown': SYNCED_NOTES, 'flashcards': [{'front': 'What adapts slowly?', 'back': 'Tendon'}]})['study_pack_id']
    for _ in range(60):
        packs = call('GET', '/api/study-packs?limit=100')['study_packs']
        if any(p['mode'] == 'lecture-notes' for p in packs): break
        time.sleep(0.5)
    lecture = next((p['study_pack_id'] for p in packs if p['mode'] == 'lecture-notes'), None)
    if lecture:
        source = runtime.db.collection('study_packs').document(lecture).get().to_dict()
        key = source.get('audio_storage_key', '')
        from lecture_processor.domains.study import audio
        path = audio.resolve_audio_storage_path_from_key(key, runtime=runtime)
        new_key = os.path.dirname(key) + '/sync-sample' + os.path.splitext(key)[1]
        shutil.copy(path, audio.resolve_audio_storage_path_from_key(new_key, runtime=runtime))
        runtime.db.collection('study_packs').document(sync).update({'audio_storage_key': new_key, 'has_audio_sync': True,
            'transcript_segments': [{'start_ms': 0, 'end_ms': 2000, 'text': 'Welcome to this lecture on load.'}, {'start_ms': 2000, 'end_ms': 5000, 'text': 'Tissue responds to what you ask of it.'}, {'start_ms': 5000, 'end_ms': 8000, 'text': 'So plan the load step by step.'}]})
    shoulder = next(p for p in packs if p['title'] == 'Anatomy of the shoulder')['study_pack_id']
    ids = []
    for color, label in (((214, 228, 255), 'Rotator cuff'), ((255, 226, 214), 'Deltoid')):
        image = Image.new('RGB', (900, 600), color); draw = ImageDraw.Draw(image); draw.ellipse((250, 120, 650, 480), outline=(40, 60, 120), width=12); draw.text((400, 290), label, fill=(20, 30, 60))
        buffer = io.BytesIO(); image.save(buffer, 'PNG'); buffer.seek(0)
        ids.append(call('POST', f'/api/study-packs/{shoulder}/images', data={'image': (buffer, label + '.png')}).get('image', {}).get('id'))
    pack = call('GET', f'/api/study-packs/{shoulder}')
    pack['flashcards'][0]['image_ids'] = ids; pack['flashcards'][2]['image_ids'] = ids[:1]
    call('PATCH', f'/api/study-packs/{shoulder}', {'flashcards': pack['flashcards'], 'base_content_revision': pack['content_revision']})
    log('seed: library samples finished')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--port', type=int, default=5199)
    parser.add_argument('--empty', action='store_true', help='start with a new account instead of sample material')
    args = parser.parse_args()

    force_isolated_provider_environment()
    for name in ('FIREBASE_CREDENTIALS', 'GOOGLE_APPLICATION_CREDENTIALS', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
                 'SENTRY_DSN_BACKEND', 'SENTRY_DSN_FRONTEND', 'SENTRY_DSN'):
        os.environ.pop(name, None)
    os.environ.update({
        'APP_ENV': 'test', 'SENTRY_ENVIRONMENT': 'test', 'FLASK_TESTING': '1', 'FLASK_SECRET_KEY': 'ios-preview-only',
        'PUBLIC_BASE_URL': f'http://127.0.0.1:{args.port}', 'ENABLE_RUNTIME_JOB_RECOVERY': '0', 'ENABLE_BATCH_JOB_RECOVERY': '0',
        'ENABLE_LIVE_SESSION_CLEANUP': '0', 'FEATURE_AUDIO_SECTION_SYNC': '1', 'ENABLE_AUDIO_SECTION_SYNC': '1', 'GOOGLE_CALENDAR_ENABLED': '0', 'UNIFIED_CREDITS_ENABLED': '1',
        'ADMIN_EMAILS': SEED_EMAIL, 'BOOK_STORAGE_URL': 'https://storage.invalid', 'BOOK_STORAGE_KEY': 'preview',
        'UPLOAD_RATE_LIMIT_MAX_REQUESTS': '1000', 'TOOLS_RATE_LIMIT_MAX_REQUESTS': '300', 'MAX_ACTIVE_JOBS_PER_USER': '20',
        'VIDEO_IMPORT_RATE_LIMIT_MAX_REQUESTS': '200',
    })

    with tempfile.TemporaryDirectory(prefix='lp-ios-preview-') as storage:
        os.chdir(storage)
        import firebase_admin.firestore
        import google.cloud.firestore
        firebase_admin.firestore.transactional = transactional
        google.cloud.firestore.transactional = transactional

        from lecture_processor import create_app
        from lecture_processor.runtime.bootstrap import FirebaseInitResult

        database = MemoryFirestore()
        with patch('lecture_processor.runtime.bootstrap.load_local_environment'), \
             patch('lecture_processor.runtime.bootstrap.initialize_firebase',
                   return_value=FirebaseInitResult(db=database, init_error='')), \
             patch('lecture_processor.runtime.container._start_cleanup_thread_once'):
            app = create_app()
            install_assistants(app)
            install_strava(app)
            # A slow connection: IOS_PREVIEW_DELAY_FILE holds the seconds that every request waits.
            delay_file = os.getenv('IOS_PREVIEW_DELAY_FILE', '')
            if delay_file:
                app.before_request(lambda: time.sleep(float(Path(delay_file).read_text(encoding='utf-8') or 0)) if os.path.exists(delay_file) else None)
        app.config['TESTING'] = True

        from lecture_processor.runtime.container import get_runtime
        from lecture_processor.services import book_storage
        runtime = get_runtime(app)
        runtime.client.models.generate_content = _generate
        files = {}

        def storage_request(method, path, data=None, content_type='', **_kwargs):
            if method in ('POST', 'PUT'):
                files[path] = data
            elif method == 'DELETE':
                files.pop(path, None)
            return files.get(path, b'')

        book_storage.request = storage_request
        token = install_identity(app, runtime)

        def log(message):
            print(message, flush=True)

        if not args.empty:
            import threading
            threading.Thread(target=seed, args=(app, token, log), daemon=True).start()
        log(f'iOS preview on http://127.0.0.1:{args.port} (sign in as {SEED_EMAIL} / {SEED_PASSWORD})')
        app.run(host='127.0.0.1', port=args.port, debug=False, use_reloader=False, threaded=True)


if __name__ == '__main__':
    main()
