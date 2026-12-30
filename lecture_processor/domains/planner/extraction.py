"""Validate captured text and turn a model's answer into planner tasks and events."""

import json
import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

MAX_TEXT_CHARS = 6000
# These apply to the task lists and to the calendars.
MAX_LISTS = 50
MAX_LIST_NAME_CHARS = 100
MAX_ITEMS = 30
MAX_TITLE_CHARS = 200
MAX_LOCATION_CHARS = 200
MAX_NOTES_CHARS = 1000
MAX_SOURCE_CHARS = 500
# An end before the start means past midnight, unless that makes the item implausibly long.
MAX_OVERNIGHT_MINUTES = 12 * 60
CALENDAR_DAYS = 21

LANGUAGES = {'nl': 'Dutch', 'en': 'English'}
WEEKDAYS = {
    'nl': ('maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag', 'zondag'),
    'en': ('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'),
}
KINDS = ('task', 'event')
FREQUENCIES = ('daily', 'weekdays', 'weekly', 'monthly', 'yearly')

_DATE = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}')
_TIME = re.compile(r'([0-9]{1,2}):([0-9]{2})(?::[0-9]{2})?')
_EMPTY_WORDS = {'null', 'none', 'n/a', 'nil', '-'}
# Words that ask for a task. Without one of them, something with a time belongs in the calendar.
_TASK_WORDS = re.compile(r'\b(?:taak|taken|taakje|herinner\w*|to-?do\w*|to do|tasks?|remind\w*)\b', re.IGNORECASE)


def _nullable(kind):
    return {'type': kind, 'nullable': True}


# Gemini writes fields in this order, so it quotes the words before it interprets them.
RESPONSE_SCHEMA = {
    'type': 'object',
    'properties': {
        'items': {
            'type': 'array',
            'items': {
                'type': 'object',
                'properties': {
                    'source': {'type': 'string'},
                    'kind': {'type': 'string', 'enum': list(KINDS)},
                    'title': {'type': 'string'},
                    'date': _nullable('string'),
                    'time': _nullable('string'),
                    'end_date': _nullable('string'),
                    'end_time': _nullable('string'),
                    'location': _nullable('string'),
                    'priority': _nullable('integer'),
                    'list': _nullable('string'),
                    'calendar': _nullable('string'),
                    'recurrence': {
                        'type': 'object',
                        'nullable': True,
                        'properties': {
                            'frequency': {'type': 'string', 'enum': list(FREQUENCIES)},
                            'interval': {'type': 'integer'},
                        },
                        'required': ['frequency', 'interval'],
                    },
                    'notes': _nullable('string'),
                },
                'required': ['source', 'kind', 'title', 'date', 'time', 'end_date', 'end_time', 'location',
                             'priority', 'list', 'calendar', 'recurrence', 'notes'],
            },
        },
    },
    'required': ['items'],
}


class ExtractionInputError(ValueError):
    """The caller can correct this request; the message never contains their text."""


class UnusableAnswerError(ValueError):
    """The model's answer contains nothing the planner can use."""


@dataclass(frozen=True)
class ExtractionRequest:
    text: str = field(repr=False)
    language: str
    now: datetime
    lists: tuple = field(repr=False)
    calendars: tuple = field(default=(), repr=False)


def _encodable(value):
    try:
        value.encode('utf-8')
    except UnicodeEncodeError:
        return False
    return True


def _parse_now(value, timezone_name):
    if not isinstance(timezone_name, str) or not 0 < len(timezone_name) <= 64:
        raise ExtractionInputError('timezone must be an IANA time zone name.')
    try:
        zone = ZoneInfo(timezone_name)
    except (ValueError, LookupError, OSError):
        raise ExtractionInputError('timezone must be an IANA time zone name.') from None
    message = 'now must be an ISO 8601 date and time with an offset.'
    if not isinstance(value, str) or len(value) > 64:
        raise ExtractionInputError(message)
    try:
        now = datetime.fromisoformat(value)
    except ValueError:
        raise ExtractionInputError(message) from None
    if now.utcoffset() is None or not 2000 <= now.year < 2200:
        raise ExtractionInputError(message)
    return now.astimezone(zone)


def _parse_names(value, name_of_field):
    if value is None:
        return ()
    if not isinstance(value, list) or len(value) > MAX_LISTS:
        raise ExtractionInputError(f'{name_of_field} must contain at most {MAX_LISTS} names.')
    for name in value:
        if not isinstance(name, str) or len(name) > MAX_LIST_NAME_CHARS or not _encodable(name):
            raise ExtractionInputError(
                f'Each name in {name_of_field} must be text of at most {MAX_LIST_NAME_CHARS} characters.')
    return tuple(dict.fromkeys(name for name in value if name.strip()))


def parse_request(payload):
    if not isinstance(payload, dict):
        raise ExtractionInputError('Send a JSON object.')
    text = payload.get('text')
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT_CHARS or not _encodable(text):
        raise ExtractionInputError(f'text must contain 1 to {MAX_TEXT_CHARS} characters.')
    language = payload.get('language')
    if not isinstance(language, str) or language not in LANGUAGES:
        raise ExtractionInputError('language must be nl or en.')
    return ExtractionRequest(
        text=text.strip(), language=language,
        now=_parse_now(payload.get('now'), payload.get('timezone')),
        lists=_parse_names(payload.get('lists'), 'lists'),
        calendars=_parse_names(payload.get('calendars'), 'calendars'),
    )


def build_prompt(template, request):
    """Return the instructions and, separately, the user's words and names as JSON data."""
    names = WEEKDAYS[request.language]
    today = request.now.date()
    calendar = '\n'.join(
        f'{day.isoformat()} {names[day.weekday()]}' + (' (today)' if offset == 0 else '')
        for offset, day in ((offset, today + timedelta(days=offset)) for offset in range(CALENDAR_DAYS))
    )
    instructions = template.format(
        now=f'{names[today.weekday()]} {request.now.isoformat(sep=" ", timespec="minutes")}',
        calendar=calendar, language=LANGUAGES[request.language], max_items=MAX_ITEMS,
    )
    data = json.dumps({'lists': list(request.lists), 'calendars': list(request.calendars), 'text': request.text},
                      ensure_ascii=False)
    return instructions, data


def _text(value, limit):
    if not isinstance(value, str):
        return None
    cleaned = ' '.join(value.split())
    return None if cleaned.lower() in _EMPTY_WORDS else cleaned[:limit].rstrip() or None


def _whole_number(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, str) and re.fullmatch(r'[0-9]{1,3}', value.strip()):
        return int(value)
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value if isinstance(value, int) else None


def _date(value, today):
    if not isinstance(value, str) or not _DATE.fullmatch(value.strip()):
        return None
    try:
        day = date.fromisoformat(value.strip())
    except ValueError:
        return None
    # A slip in the year would hide the item from every view of the planner.
    return day if today.year - 1 <= day.year <= today.year + 20 else None


def _time(value):
    match = _TIME.fullmatch(value.strip()) if isinstance(value, str) else None
    if not match or int(match[1]) > 23 or int(match[2]) > 59:
        return None
    return int(match[1]) * 60 + int(match[2])


def _start(raw, now):
    """A time alone means its next occurrence; a time on an impossible date means nothing."""
    today = now.date()
    day, minutes = _date(raw.get('date'), today), _time(raw.get('time'))
    if day is None and minutes is not None:
        if _text(raw.get('date'), 40) is not None:
            return None, None
        day = today if minutes >= now.hour * 60 + now.minute else today + timedelta(days=1)
    return day, minutes


def _end(raw, day, minutes, today):
    """Return an end after the start, or nothing. The day is only set when it differs from the start."""
    if day is None:
        return None, None
    end_day = _date(raw.get('end_date'), today)
    end_minutes = _time(raw.get('end_time')) if minutes is not None else None
    if end_day is not None and end_day < day:
        return None, None
    if end_day == day:
        end_day = None
    if end_minutes is not None and end_day is None and end_minutes <= minutes:
        length = end_minutes + 24 * 60 - minutes
        if length > MAX_OVERNIGHT_MINUTES:
            return None, None
        end_day = day + timedelta(days=1)
    return end_day, end_minutes


def _known_name(value, names):
    if not isinstance(value, str):
        return None
    if value in names:
        return value
    wanted = value.strip().casefold()
    return next((name for name in names if name.strip().casefold() == wanted), None)


def _recurrence(value):
    if not isinstance(value, dict) or value.get('frequency') not in FREQUENCIES:
        return None
    interval = 1 if value.get('interval') is None else _whole_number(value['interval'])
    if value['frequency'] == 'weekdays':
        interval = 1
    if interval is None or not 1 <= interval <= 99:
        return None
    return {'frequency': value['frequency'], 'interval': interval}


def _clock(minutes):
    return None if minutes is None else f'{minutes // 60:02d}:{minutes % 60:02d}'


def _kind(raw, day, minutes, calendar, request):
    """An event needs a day. With a day, a named calendar or a time makes it one unless a task was asked for."""
    if day is None:
        return 'task'
    if calendar is not None or (minutes is not None and not _TASK_WORDS.search(request.text)):
        return 'event'
    return raw['kind']


def _item(raw, request):
    if not isinstance(raw, dict) or raw.get('kind') not in KINDS:
        return None
    title = _text(raw.get('title'), MAX_TITLE_CHARS)
    if title is None:
        return None
    day, minutes = _start(raw, request.now)
    end_day, end_minutes = _end(raw, day, minutes, request.now.date())
    priority = _whole_number(raw.get('priority'))
    source = raw.get('source')
    calendar = _known_name(raw.get('calendar'), request.calendars)
    return {
        'kind': _kind(raw, day, minutes, calendar, request),
        'title': title,
        'date': day.isoformat() if day else None,
        'time': _clock(minutes),
        'end_date': end_day.isoformat() if end_day else None,
        'end_time': _clock(end_minutes),
        'location': _text(raw.get('location'), MAX_LOCATION_CHARS),
        'priority': priority if priority in (1, 2, 3) else None,
        'list': _known_name(raw.get('list'), request.lists),
        'calendar': calendar,
        'recurrence': _recurrence(raw.get('recurrence')),
        'notes': _text(raw.get('notes'), MAX_NOTES_CHARS),
        'source': source.strip()[:MAX_SOURCE_CHARS] if isinstance(source, str) else '',
    }


def parse_answer(answer, request):
    """Keep every usable item; fail when the answer is broken or nothing in it is usable."""
    try:
        payload = json.loads(answer)
    except (TypeError, ValueError, RecursionError):
        raise UnusableAnswerError('The answer is not valid JSON.') from None
    raw_items = payload.get('items') if isinstance(payload, dict) else None
    if not isinstance(raw_items, list):
        raise UnusableAnswerError('The answer has no items.')
    items = [item for item in (_item(raw, request) for raw in raw_items) if item is not None]
    if raw_items and not items:
        raise UnusableAnswerError('The answer has no usable items.')
    return items[:MAX_ITEMS]
