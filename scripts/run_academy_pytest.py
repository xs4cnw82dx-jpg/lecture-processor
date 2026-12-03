#!/usr/bin/env python3
"""Run the Academy tests where only requirements-academy.txt is installed.

tests/conftest.py builds the full Lecture Processor app, which needs packages the
Academy does not install, so this runner leaves it out. Tests that use one of its
fixtures, such as the ones that compare the Academy with Lecture Processor, are
skipped here; the full suite runs them.
"""
from __future__ import annotations

import os
from pathlib import Path
import sys

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from scripts.isolated_runtime import force_isolated_provider_environment  # noqa: E402


class SkipLectureProcessorFixtures:
    @pytest.hookimpl(wrapper=True)
    def pytest_runtest_setup(self, item):
        try:
            return (yield)
        except pytest.FixtureLookupError as missing:
            pytest.skip(f'needs the Lecture Processor fixture {missing.argname!r} from tests/conftest.py')


def main() -> int:
    force_isolated_provider_environment()
    for name in ('RENDER', 'FIREBASE_CREDENTIALS', 'GOOGLE_APPLICATION_CREDENTIALS',
                 'SENTRY_DSN_BACKEND', 'SENTRY_DSN_FRONTEND', 'SENTRY_DSN'):
        os.environ.pop(name, None)
    os.environ.update({'FLASK_SECRET_KEY': 'isolated-local-test-only'})
    os.chdir(PROJECT_ROOT)
    arguments = sys.argv[1:] or ['-q', *sorted(str(path.relative_to(PROJECT_ROOT))
                                                for path in (PROJECT_ROOT / 'tests').glob('test_academy*.py'))]
    return pytest.main(['--noconftest', '-rs', *arguments], plugins=[SkipLectureProcessorFixtures()])


if __name__ == '__main__':
    raise SystemExit(main())
