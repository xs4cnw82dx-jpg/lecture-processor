"""Request limits for the Academy: per network address, sized so a full classroom is never refused.

A classroom, a venue or a school often shares one address, so every limit is far above what a
class of 150 phones uses (see docs/XPED_ACADEMY.md). The counters live in the app in this process,
like the Academy's other limits; the Academy runs one worker.
"""
from __future__ import annotations

from collections import OrderedDict
import hmac
import ipaddress
import re
import secrets
import threading
import time

from flask import current_app, g, jsonify, request
from werkzeug.exceptions import TooManyRequests

from lecture_processor.domains.rate_limit import limiter
from lecture_processor.runtime.container import get_runtime

WINDOW_SECONDS = 60
# Leave room for reconnects, old clients and jitter below the venue limit.
PHONE_READS_PER_SECOND = 120
# Requests per address per minute, in separate buckets so phones never use up the presenter's share.
GET_LIMITS = {
    # 150 phones that each load 60 pictures in the same minute.
    'media': 9000,
    # 150 phones that poll a live session every 1.5 seconds, twice over.
    'live': 12000,
    # Opening a course, its learner page and the totals of other learners.
    'public': 3000,
    # Signed-in Studio screens: editor, reports, presenter.
    'studio': 2400,
}
WRITES_PER_ADDRESS = 180
# Ten full rooms can each create their copies on the same school network.
PRIVATE_CREATIONS_PER_ADDRESS_PER_DAY = 1_800
# Unknown learner links and live codes: each one costs a database read.
MISSES_PER_ADDRESS = 100
MISS_WINDOW_SECONDS = 600
# An unknown link or code is answered from memory for this long.
MISS_MEMORY_SECONDS = 60

_GET_BUCKETS = {
    'elearning.api_public_asset': 'media',
    'elearning.api_public_live_asset': 'media',
    'elearning.api_public_live_state': 'live',
    'elearning.api_public_expedition': 'public',
    'elearning.api_public_aggregates': 'public',
    'elearning.public_player_page': 'public',
    'academy.player': 'public',
    'private_balances.revisit': 'public',
}
_LIVE_LOOKUPS = ('elearning.api_public_live_state', 'elearning.api_public_live_answer', 'elearning.api_public_live_asset')
# Their own guards already limit writes: the Studio and learner API and the account routes.
_GUARDED_WRITE_BLUEPRINTS = ('elearning', 'academy_account')
_WRITE_METHODS = ('POST', 'PUT', 'PATCH', 'DELETE')


def _clock():
    return time.monotonic()


class WindowCounter:
    """Counts per key in fixed windows: constant work per request, oldest keys dropped when full."""

    def __init__(self, window_seconds, max_keys=50_000):
        self.window, self.max_keys = window_seconds, max_keys
        self._counts = OrderedDict()
        self._lock = threading.Lock()

    def _entry(self, key, now):
        start = now - now % self.window
        entry = self._counts.get(key)
        if entry is None or entry[0] != start:
            entry = self._counts[key] = [start, 0]
        self._counts.move_to_end(key)
        while len(self._counts) > self.max_keys:
            self._counts.popitem(last=False)
        return entry

    def take(self, key, limit):
        """Count one request. Returns 0 when it is allowed, else the seconds until the next window."""
        now = _clock()
        with self._lock:
            entry = self._entry(key, now)
            if entry[1] >= limit:
                return max(1, int(entry[0] + self.window - now))
            entry[1] += 1
            return 0

    def add(self, key):
        with self._lock:
            self._entry(key, _clock())[1] += 1

    def wait(self, key, limit):
        """Seconds until the next window when this window already holds `limit`, else 0."""
        now = _clock()
        with self._lock:
            entry = self._counts.get(key)
            if entry and entry[0] == now - now % self.window and entry[1] >= limit:
                return max(1, int(entry[0] + self.window - now))
            return 0

    def clear(self):
        with self._lock:
            self._counts.clear()


class RecentKeys:
    """Keys remembered for a fixed time, the oldest dropped first when full."""

    def __init__(self, seconds, max_keys=20_000):
        self.seconds, self.max_keys = seconds, max_keys
        self._until = OrderedDict()
        self._lock = threading.Lock()

    def add(self, key):
        with self._lock:
            self._until.pop(key, None)
            self._until[key] = _clock() + self.seconds
            while len(self._until) > self.max_keys:
                self._until.popitem(last=False)

    def __contains__(self, key):
        with self._lock:
            until = self._until.get(key)
            if until is None:
                return False
            if until <= _clock():
                del self._until[key]
                return False
            return True

    def discard(self, key):
        with self._lock:
            self._until.pop(key, None)

    def clear(self):
        with self._lock:
            self._until.clear()


class LookupGuard:
    """Learner links or live codes: remember unknown ones, and slow an address that keeps missing.

    A link that was found before is always looked up, so a class keeps working on a network
    where someone else entered many wrong codes.
    """

    def __init__(self):
        self.missing = RecentKeys(MISS_MEMORY_SECONDS)
        self.known = RecentKeys(24 * 3600)
        self.misses = WindowCounter(MISS_WINDOW_SECONDS)

    def refusal(self, key, address):
        """('missing', 0) for a recent miss, ('wait', seconds) when this address missed too often, else ('', 0)."""
        if key in self.missing:
            return 'missing', 0
        wait = 0 if key in self.known else self.misses.wait(address, MISSES_PER_ADDRESS)
        return ('wait', wait) if wait else ('', 0)

    def missed(self, key, address):
        self.missing.add(key)
        self.misses.add(address)

    def found(self, key):
        self.known.add(key)
        self.missing.discard(key)

    def clear(self):
        self.missing.clear()
        self.known.clear()
        self.misses.clear()


class AcademyLimits:
    """The counts and remembered lookups of one Academy app."""

    def __init__(self):
        self.share_links = LookupGuard()
        self.live_codes = LookupGuard()
        self.requests = WindowCounter(WINDOW_SECONDS)
        self.poll_lock = threading.Lock()
        self.next_poll = 0.0
        self.private_creations = WindowCounter(24 * 3600)
        self.private_network_key = secrets.token_bytes(32)


def _limits():
    return current_app.extensions['academy_limits']


def share_link_guard():
    """The guard for learner links in the Academy; Lecture Processor has none."""
    limits = current_app.extensions.get('academy_limits')
    return limits.share_links if limits else None


def network(remote_addr):
    """The address a limit counts: an IPv4 address, or the /64 network of an IPv6 address.

    One IPv6 connection usually holds a whole /64, so counting single addresses would let one
    device use a new address for every request.
    """
    try:
        ip = ipaddress.ip_address(remote_addr or '')
    except ValueError:
        return remote_addr or 'unknown'
    if ip.version == 4:
        return str(ip)
    if ip.ipv4_mapped is not None:
        return str(ip.ipv4_mapped)
    return str(ipaddress.ip_network(f'{ip}/64', strict=False))


def live_code_lookup(code, load):
    """Look up a live code for a page, with the guard of the live API: a code that was missing a moment ago, or a
    guess from an address that guesses too often, gets None without a database read."""
    limits = current_app.extensions.get('academy_limits')
    if limits is None:
        return load()
    if limits.live_codes.refusal(code, address())[0]:
        return None
    found = load()
    if found is None:
        limits.live_codes.missed(code, address())
    else:
        limits.live_codes.found(code)
    return found


def address():
    return network(request.remote_addr)


def _too_many(retry):
    if not request.path.startswith('/api/'):
        # A page answers with the Academy's own error page.
        raise TooManyRequests(retry_after=retry)
    return jsonify(error='Please wait a moment before trying again.'), 429, {'Retry-After': str(retry)}


def limit_private_creation():
    """Count each eligible request once, outside any retried storage transaction."""
    limits = _limits()
    # Keep only an app-local digest in the longer window. The counter and its key
    # disappear on restart and neither is associated with a copy.
    key = hmac.digest(limits.private_network_key, address().encode(), 'sha256')
    retry = limits.private_creations.take(key, PRIVATE_CREATIONS_PER_ADDRESS_PER_DAY)
    return _too_many(retry) if retry else None


def _live_code():
    raw = (request.view_args or {}).get('code', '')
    return re.sub(r'[^A-Za-z0-9]', '', str(raw)).upper()


def phone_poll_delay(fast, regular):
    """Space the next reads across all classrooms, without queuing a server thread.

    Each reply reserves one slot in a shared schedule. A burst smoothly
    lengthens the suggested interval, up to the original classroom pace.
    Keep the venue's last third of reads for normal polling and reconnects.
    """
    limits = _limits()
    if limits.requests.wait('live:' + address(), GET_LIMITS['live'] * 2 // 3):
        return regular
    with limits.poll_lock:
        now = _clock()
        limits.next_poll = min(now + regular, max(now, limits.next_poll) + 1 / PHONE_READS_PER_SECOND)
        pressure = limits.next_poll - now
    return min(regular, max(fast, round(pressure, 1)))


def editor_poll_delay(milliseconds):
    """Keep the last third of a busy network's Studio reads for ordinary work."""
    if _limits().requests.wait('studio:' + address(), GET_LIMITS['studio'] * 2 // 3):
        return max(milliseconds, 5000)
    return milliseconds


def _limit_reads():
    bucket = _GET_BUCKETS.get(request.endpoint)
    if bucket is None:
        if not request.path.startswith('/api/'):
            return None
        bucket = 'studio'
    retry = _limits().requests.take(bucket + ':' + address(), GET_LIMITS[bucket])
    return _too_many(retry) if retry else None


def _limit_writes():
    if not request.path.startswith('/api/') or request.blueprint in _GUARDED_WRITE_BLUEPRINTS:
        return None
    if request.endpoint == 'private_balances.operate':
        # A whole class can create and immediately reopen its copies on one network.
        # Keep this traffic separate from Studio writes and the per-link code limit.
        create = (request.view_args or {}).get('action') == 'create'
        bucket = 'private-create:' if create else 'private-access:'
        retry = _limits().requests.take(bucket + address(), WRITES_PER_ADDRESS if create else 900)
        return _too_many(retry) if retry else None
    allowed, retry = limiter.check_rate_limit(
        key='academy:write:' + address(), limit=WRITES_PER_ADDRESS, window_seconds=60,
        runtime=get_runtime(), local_only=True,
    )
    return None if allowed else _too_many(retry)


def _guard_live_lookup():
    refusal, wait = _limits().live_codes.refusal(_live_code(), address())
    g.live_lookup_refused = bool(refusal)
    if refusal == 'missing':
        return jsonify(error='This live session was not found.'), 404
    if refusal == 'wait':
        return _too_many(wait)
    return None


def before_request():
    if request.endpoint == 'static':
        return None
    if request.method in ('GET', 'HEAD'):
        refused = _limit_reads()
    elif request.method in _WRITE_METHODS:
        refused = _limit_writes()
    else:
        refused = None
    if refused is None and request.endpoint in _LIVE_LOOKUPS:
        refused = _guard_live_lookup()
    return refused


def after_request(response):
    """Learn which live codes exist: any session screen that loads one proves it."""
    if not (request.view_args or {}).get('code') or not str(request.endpoint).startswith('elearning.'):
        return response
    # A picture that a session does not show is missing, not the session.
    if response.status_code < 400 or g.get('live_code_found'):
        _limits().live_codes.found(_live_code())
    elif response.status_code == 404 and request.endpoint in _LIVE_LOOKUPS and not g.get('live_lookup_refused'):
        _limits().live_codes.missed(_live_code(), address())
    return response


def register(app):
    app.extensions['academy_limits'] = AcademyLimits()
    app.before_request(before_request)
    app.after_request(after_request)
