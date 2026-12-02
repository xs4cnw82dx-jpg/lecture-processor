"""Both services start Gunicorn from the repository root and rely on its shared settings."""
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent


def test_gunicorn_starts_without_its_control_socket_thread():
    result = subprocess.run(
        [sys.executable, '-m', 'gunicorn', '--print-config', '--workers', '1', '--threads', '4',
         'wsgiref.simple_server:demo_app'],
        cwd=ROOT, capture_output=True, text=True, timeout=60,
    )
    assert result.returncode == 0, result.stderr
    settings = dict(re.findall(r'^(\w+)\s*=\s*(.*)$', result.stdout, re.MULTILINE))
    assert settings['control_socket_disable'] == 'True'
    # The start command still decides the process model.
    assert settings['workers'] == '1' and settings['threads'] == '4'
