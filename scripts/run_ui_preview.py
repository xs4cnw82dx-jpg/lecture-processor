#!/usr/bin/env python3
"""Run the real UI with isolated temporary storage and no production services.

Used by Playwright and manual design previews. Browser tests supply synthetic
API/auth fixtures. This runner never loads .env or local Firebase credentials.
"""

from __future__ import annotations

import argparse
import os
import socket
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch


PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from scripts.isolated_runtime import force_isolated_provider_environment


def main() -> None:
    force_isolated_provider_environment()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=int(os.getenv('PORT', '5123')),
                        help='0 binds a free port; the preview prints the port it listens on')
    parser.add_argument('--academy', action='store_true', help='Preview the standalone xPED Academy')
    parser.add_argument('--academy-memory', action='store_true', help='Use an empty in-memory Academy course repository and synthetic test accounts')
    args = parser.parse_args()
    if args.port and not 1024 <= args.port <= 65535:
        parser.error('port must be 0 or between 1024 and 65535')
    # With port 0, bind before the app starts, so the app knows its own address
    # and no other server can take the port in the meantime.
    listener = socket.create_server(('127.0.0.1', 0)) if args.port == 0 else None
    port = listener.getsockname()[1] if listener else args.port

    for name in ('RENDER', 'FIREBASE_CREDENTIALS', 'GOOGLE_APPLICATION_CREDENTIALS',
                 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'STRIPE_SECRET_KEY',
                 'SENTRY_DSN_BACKEND', 'SENTRY_DSN_FRONTEND', 'SENTRY_DSN'):
        os.environ.pop(name, None)
    os.environ.update({
        'APP_ENV': 'test', 'SENTRY_ENVIRONMENT': 'test', 'FLASK_TESTING': '1',
        'FLASK_SECRET_KEY': 'isolated-local-ui-preview-only',
        'PUBLIC_BASE_URL': f'http://127.0.0.1:{port}',
        'ENABLE_RUNTIME_JOB_RECOVERY': '0', 'ENABLE_BATCH_JOB_RECOVERY': '0', 'ENABLE_LIVE_SESSION_CLEANUP': '0',
        'GOOGLE_CALENDAR_ENABLED': '0',
    })

    # Changing cwd BEFORE importing the runtime isolates its relative uploads.
    with tempfile.TemporaryDirectory(prefix='lecture-ui-preview-') as storage:
        os.chdir(storage)
        if args.academy or args.academy_memory:
            from scripts.academy_preview import academy_preview
            with academy_preview(Path(storage) / 'synthetic-firebase.json', memory=args.academy_memory) as academy_app:
                _serve(academy_app, port, listener)
            return
        from lecture_processor import create_app
        from lecture_processor.runtime.bootstrap import FirebaseInitResult

        with patch('lecture_processor.runtime.bootstrap.load_local_environment'), \
             patch('lecture_processor.runtime.bootstrap.initialize_firebase',
                   return_value=FirebaseInitResult(db=None, init_error='Isolated UI preview')), \
             patch('lecture_processor.runtime.container._start_cleanup_thread_once'):
            app = create_app()
        app.config['TESTING'] = True
        if os.environ.get('PLANNER_STATEFUL_FIXTURE') == '1':
            from scripts.planner_preview_fixture import install
            install(app)
        app.jinja_env.auto_reload = True
        _serve(app, port, listener)


def _serve(app, port: int, listener: socket.socket | None) -> None:
    if listener is None:
        app.run(host='127.0.0.1', port=port, debug=False, use_reloader=False, threaded=True)
        return
    from werkzeug.serving import make_server

    app.debug = False
    server = make_server('127.0.0.1', port, app, threaded=True, fd=listener.fileno())
    listener.close()  # The server keeps its own duplicate of the bound socket.
    # e2e/helpers/academy-server.js reads this line to learn the port.
    print(f'Preview listening on http://127.0.0.1:{port}', flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
