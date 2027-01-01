#!/usr/bin/env python3
"""Builds the Mac app and lets it photograph its own windows on the preview server, behind everything else on the screen.

    python3 ios/Tools/shoot_mac.py out/dir tab/today "tab/upcoming?dark" "pack/<id>#400" "=menu Focus>Start" "=shot timer"

A step is a route of `PreviewLaunch` (App/RootView.swift), with `?dark`, a size `@900x700`, a place to scroll to `#400` and a wait
in seconds `+3`; or an order of `Mac/MacPreview.swift` after `=`: click, double, drag, rclick, key, menu, statusbar, scroll, size,
text, shot. Env: LP_PORT (5199), LP_WORK build folder, LP_SKIP_BUILD=1, LP_EXTRA launch arguments (`-LPPlannerSample YES` for a
made-up week, never your own calendar).
"""
import http.server
import os
import queue
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORK = Path(os.environ.get('LP_WORK', Path(tempfile.gettempdir()) / 'lecture-processor-ios'))
APP = WORK / 'mac/Build/Products/Debug/Management.app'
PROGRAM = str(APP / 'Contents/MacOS/Management')
out = Path(sys.argv[1])
orders, done = queue.Queue(), threading.Event()


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, body=b''):
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.path.endswith('/next'):
            done.set()
            return self.reply()
        try:
            self.reply(orders.get(timeout=5).encode())
        except queue.Empty:
            self.reply()

    def do_POST(self):
        data, name = self.rfile.read(int(self.headers['Content-Length'])), os.path.basename(self.path)
        if name == 'log':
            print(data.decode())
        else:
            (out / f'{name}.png').write_bytes(data)
            print(out / f'{name}.png')
        self.reply()


def order(text, wait=25):
    done.clear()
    orders.put(text)
    return done.wait(wait) or print('no answer to', text)


out.mkdir(parents=True, exist_ok=True)
if not os.environ.get('LP_SKIP_BUILD'):
    WORK.mkdir(parents=True, exist_ok=True)
    environment = {'DEVELOPER_DIR': '/Applications/Xcode.app/Contents/Developer', **os.environ}
    build = subprocess.run(['xcodebuild', '-project', ROOT / 'LectureProcessor.xcodeproj', '-scheme', 'LectureProcessor', '-configuration', 'Debug',
                            '-destination', 'platform=macOS,arch=arm64', '-derivedDataPath', WORK / 'mac',
                            'APP_BUNDLE_IDENTIFIER=com.lectureprocessor.macpreview', 'COMPILER_INDEX_STORE_ENABLE=NO', 'build'], capture_output=True, text=True, env=environment)
    if build.returncode:
        sys.exit('\n'.join(sorted({line for line in build.stdout.splitlines() if 'error:' in line})))
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
subprocess.run(['pkill', '-f', PROGRAM])
time.sleep(0.5)
subprocess.run(['open', '-g', '-n', APP, '--args', '-LPBaseURL', f"http://127.0.0.1:{os.environ.get('LP_PORT', '5199')}", '-LPAutoSignIn', 'YES',
                '-ApplePersistenceIgnoreState', 'YES', '-LPRoute', 'tab/today', '-LPShot', f'http://127.0.0.1:{server.server_port}'] + os.environ.get('LP_EXTRA', '').split())
if not order('theme light'):
    sys.exit('The app does not answer. Does the preview server run?')
time.sleep(2.5)
is_dark = False
for step in sys.argv[2:]:
    if step.startswith('='):
        order(step[1:])
        time.sleep(0.5)
        continue
    route, dark, size, scroll, wait = re.match(r'([^?@#+]+)(\?dark)?(@\d+x\d+)?(#\d+)?(\+[\d.]+)?$', step).groups()
    if bool(dark) != is_dark:
        is_dark = bool(dark)
        order('theme ' + ('dark' if dark else 'light'))
    if size:
        order('size ' + size[1:])
    order('route ' + route)
    time.sleep(float(wait[1:]) if wait else 1.6)
    if scroll:
        order('scroll ' + scroll[1:])
        time.sleep(0.4)
    order('shot ' + re.sub(r'[^\w-]', '_', step))
subprocess.run(['pkill', '-f', PROGRAM])
