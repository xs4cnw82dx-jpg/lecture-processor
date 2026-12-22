"""Short, interruptible waits for changes in the single Academy worker.

A cursor only lets its browser hear "unchanged". Every other answer comes
from a new authorised read. No courses, permissions or leases are cached.
"""
from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
import hashlib
import secrets
import threading
import time

from flask import current_app, request

_WAIT_SECONDS = 2.0
_MAX_WATCHES = 512


@dataclass
class _Watch:
    course: str
    mode: str
    browser: bytes
    deadline: float
    shared: bool = False


class EditorUpdates:
    def __init__(self):
        self._condition = threading.Condition()
        self._watches = OrderedDict()
        self._waiting = 0
        self._live_until = 0.0

    def changed(self, course, *, turn=False):
        with self._condition:
            for cursor, watch in list(self._watches.items()):
                if watch.course == course and (turn or watch.mode == 'read'):
                    del self._watches[cursor]
            self._condition.notify_all()

    def prioritize_live(self):
        # Yield both slots before presentations need their four waiting threads.
        with self._condition:
            self._live_until = time.monotonic() + 3
            if self._waiting:
                self._condition.notify_all()

    def _unchanged(self, cursor, course, mode, browser):
        watch = self._watches.get(cursor)
        if not watch or (watch.course, watch.mode, watch.browser) != (course, mode, browser):
            return None
        now = time.monotonic()
        remaining = watch.deadline - now
        if remaining > 0 and watch.shared and self._waiting < 2 and now >= self._live_until:
            self._waiting += 1
            try:
                self._condition.wait_for(
                    lambda: cursor not in self._watches or time.monotonic() < self._live_until,
                    timeout=min(remaining, _WAIT_SECONDS),
                )
            finally:
                self._waiting -= 1
            delay = 100
        else:
            # At capacity, poll only this memory marker. A solo author can go slower.
            delay = 450 if watch.shared else 1500
        if cursor in self._watches and time.monotonic() < watch.deadline:
            return dict(unchanged=True, cursor=cursor, checkAfterMs=delay)
        self._watches.pop(cursor, None)
        return None

    def follow(self, course, mode, read):
        browser = hashlib.sha256('\0'.join(request.headers.get(key, '') for key in (
            'Authorization', 'X-Elearning-Access', 'X-Elearning-Session',
        )).encode()).digest()
        with self._condition:
            previous = request.headers.get('X-Xped-Cursor', '')
            idle = self._unchanged(previous, course, mode, browser)
            if idle:
                return idle
            # Register before reading. A commit during the read invalidates
            # this cursor too, even if its response is still on the way.
            cursor = secrets.token_urlsafe(18)
            watch = _Watch(course, mode, browser, time.monotonic() + (10 if mode == 'hold' else 20))
            self._watches[cursor] = watch
            if len(self._watches) > _MAX_WATCHES:
                self._watches.popitem(last=False)
                self._condition.notify_all()
        try:
            result, shared = read()
        except Exception:
            with self._condition:
                self._watches.pop(cursor, None)
            raise
        # The expiry of a turn is also a change, even if no request releases it.
        with self._condition:
            watch.shared = mode == 'read' or shared
            if result['editor']:
                remaining = result['editor']['expires_at'] - time.time()
                watch.deadline = min(watch.deadline, time.monotonic() + remaining)
        return dict(result, cursor=cursor, checkAfterMs=100)


def changed(course, *, turn=False):
    updates = current_app.extensions.get('academy_editor_updates')
    if updates:
        updates.changed(course, turn=turn)
