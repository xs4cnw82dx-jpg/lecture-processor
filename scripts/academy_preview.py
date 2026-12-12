"""Isolated Academy factory with empty Firestore, a synthetic identity and disabled media I/O."""
from contextlib import ExitStack, contextmanager
import os
from unittest.mock import Mock, patch
from types import SimpleNamespace
import time


@contextmanager
def academy_preview(credential_path, *, memory=False):
    from lecture_processor import academy

    environment = {
        'ACADEMY_FIREBASE_PROJECT_ID': 'demo-xped-academy',
        'ACADEMY_FIREBASE_API_KEY': 'synthetic-web-api-key',
        'ACADEMY_FIREBASE_APP_ID': '1:123456789:web:abc123',
        'ACADEMY_FIREBASE_CREDENTIALS': '',
        'XPED_STUDIO_ADMIN_EMAIL': '',
        'GOOGLE_APPLICATION_CREDENTIALS': str(credential_path),
        'BOOK_STORAGE_URL': 'https://storage.example.invalid',
        'BOOK_STORAGE_KEY': 'synthetic-private-storage-key',
        'BOOK_STORAGE_BUCKET': 'academy-test-media',
        'FLASK_SECRET_KEY': 'isolated-academy-test-secret-for-signed-grants',
        'PUBLIC_BASE_URL': 'https://academy.example.test',
        'LEGAL_CONTACT_EMAIL': 'contact@example.test',
        'XPED_STUDIO_ADMIN_UID': 'studio-owner',
    }
    # A missing document and an empty query emulate the fresh project.
    database = Mock()
    database.collection.return_value.stream.return_value = ()
    database.collection.return_value.where.return_value.stream.return_value = ()
    database.collection.return_value.document.return_value.get.return_value.exists = False
    database.collection.return_value.where.return_value.limit.return_value.stream.return_value = ()
    database.document.return_value.get.return_value.exists = False
    firebase_app = object()

    profile = SimpleNamespace(display_name='Studio', uid='studio-owner', email='studio@example.test', email_verified=True, disabled=False,
                              user_metadata=SimpleNamespace(creation_timestamp=1, last_sign_in_timestamp=1), provider_data=[])
    database.collection.return_value.select.return_value.stream.return_value = ()
    database.collection.return_value.where.return_value.select.return_value.stream.return_value = ()

    def verify_token(token, *, app, **_options):
        if memory and app is firebase_app and token in ('academy-preview-editor', 'academy-preview-translator'):
            role = token.rsplit('-', 1)[-1]
            return {'uid': 'preview-' + role, 'email': role + '@example.test', 'email_verified': True, 'auth_time': time.time()}
        if app is not firebase_app or token != 'academy-preview-token':
            raise ValueError('Unknown preview identity')
        return {'uid': 'studio-owner', 'email': 'studio@example.test', 'email_verified': True, 'auth_time': time.time()}

    with patch.dict(os.environ, environment), \
         patch.object(academy, '_firebase_clients', return_value=(database, firebase_app)), \
         patch('firebase_admin.auth.get_user', return_value=profile), \
         patch('firebase_admin.auth.get_users', return_value=SimpleNamespace(users=[profile])), \
         patch('firebase_admin.auth.verify_id_token', side_effect=verify_token), \
         patch('lecture_processor.services.academy_accounts._delete_signin', side_effect=RuntimeError('Preview identity removal is offline')), \
         patch('lecture_processor.services.book_storage.request', side_effect=RuntimeError('Preview media is offline')):
        app = academy.create_app()
        app.config['TESTING'] = True
        with ExitStack() as isolated:
            if memory:
                from scripts.elearning_preview_store import MemoryStore
                repository = MemoryStore()
                isolated.enter_context(patch('lecture_processor.services.elearning_service._store', return_value=repository))
                _add_time_travel(app, repository)
                _add_session_language(app, repository)
            yield app


def _add_time_travel(app, repository):
    """Preview only: move a course's last edit days back, so a browser test builds a version history without waiting."""
    from flask import jsonify, request

    @app.post('/api/preview/courses/<course_id>/days-back')
    def move_last_edit_back(course_id):
        days = (request.get_json(silent=True) or {}).get('days')
        course = repository.data.get('elearning_expeditions/' + course_id)
        if course is None or type(days) is not int or not 0 < days <= 400:
            return jsonify(error='Unknown course or number of days.'), 400
        for key in ('created_at', 'updated_at', '_editedAt'):
            if key in course:
                course[key] -= days * 86400
        return jsonify(ok=True)

    @app.post('/api/preview/courses/<course_id>/edited-at')
    def place_last_edit(course_id):
        moment = (request.get_json(silent=True) or {}).get('at')
        course = repository.data.get('elearning_expeditions/' + course_id)
        if course is None or type(moment) not in (int, float) or not course.get('created_at', 0) - 400 * 86400 < moment:
            return jsonify(error='Unknown course or moment.'), 400
        course['created_at'] = min(course.get('created_at', moment), moment)
        course['updated_at'] = course['_editedAt'] = moment
        return jsonify(ok=True)


def _add_session_language(app, repository):
    """Preview only: write the language the presenter presents in on a stored live session, as the presenter's
    screen stores it, so a browser test can switch it during a session."""
    from flask import jsonify, request

    from lecture_processor.services import elearning_live

    @app.post('/api/preview/live-sessions/<code>/language')
    def present_in(code):
        language = (request.get_json(silent=True) or {}).get('language')
        path = f'{elearning_live.LIVE_COLLECTION}/{code}'
        session = repository.data.get(path)
        if session is None or language not in ('nl', 'de', ''):
            return jsonify(error='Unknown session or language.'), 400
        session['language'] = language
        with elearning_live._LIVE_LOCK:
            entry = elearning_live._LIVE_CACHE.get(code)
            if entry is not None:
                entry['session'] = {**entry['session'], 'language': language}
        return jsonify(ok=True)
