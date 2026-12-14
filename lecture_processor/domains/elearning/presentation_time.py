"""Time on screen per step of an Academy presentation. No phone or person is timed."""
from __future__ import annotations

from lecture_processor.domains.elearning import model, reporting


def _running_step(session):
    if (session.get('status') == 'active' and session.get('currentSlideIndex')
            and (session.get('timer') or {}).get('running')):
        return session.get('currentStepId') or ''
    return ''


def advance(course, current, updated, idle_limit):
    """Close the previous interval when the presenter steers the room, in the same transaction.

    Only two observations of a running clock establish time on screen. Never reconstruct
    the start from an old session, a phone's answer or the stopwatch's cumulative reading.
    """
    scope = reporting.response_scope(course)[1]
    previous = current.get('presentationTime') or {}
    if previous.get('scope') != scope:
        previous = {}
    share = course.get('share') or {}
    version = (share.get('collectionVersion') or '1') if model.collects_responses(share) else None
    totals = previous.get('milliseconds') or {}
    now = round(updated['updatedAt'] * 1000)
    last = previous.get('through', now)
    step = _running_step(current)
    if (version and version == previous.get('version') and step and step == previous.get('step')
            and 0 < now - last <= idle_limit * 1000):
        # Prefix user-defined step IDs so none can be interpreted as a reserved field name.
        key = 's_' + step
        totals = {**totals, key: totals.get(key, 0) + now - last}
    following = _running_step(updated) if version else ''
    if not totals and not following:
        return None
    timing = {'scope': scope, 'milliseconds': totals}
    if following:
        # A backwards clock must not account for the same interval twice.
        timing.update(step=following, through=max(last, now), version=version)
    return timing


def seconds(course, session):
    """Only completed intervals of the current statistics generation may be exported."""
    timing = session.get('presentationTime') or {}
    if timing.get('scope') != reporting.response_scope(course)[1]:
        return {}
    return {key[2:]: value / 1000 for key, value in (timing.get('milliseconds') or {}).items()
            if key.startswith('s_') and type(value) is int and value > 0}
