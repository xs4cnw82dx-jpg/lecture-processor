"""Isolated transactional course storage for HTTP and browser tests."""
from copy import deepcopy
from itertools import islice
import operator as _operator
import threading

from google.cloud.firestore_v1 import _helpers
from google.cloud.firestore_v1.field_path import FieldPath

_RANGES = {'<': _operator.lt, '<=': _operator.le, '>': _operator.gt, '>=': _operator.ge}


def _in_range(compare, found, wanted):
    # As in Firestore, a missing value or one of another type is outside every range.
    try:
        return found is not None and compare(found, wanted)
    except TypeError:
        return False


def _project(row, fields):
    if row is None or fields is None:
        return deepcopy(row)
    projected = {}
    for field in fields:
        path = FieldPath.from_api_repr(field)
        try:
            value = _helpers.get_field_value(row, path)
        except (KeyError, TypeError):
            continue
        _helpers.set_field_value(projected, path, deepcopy(value))
    return projected


class MemoryStore:
    def __init__(self):
        self.data = {}
        self.lock = threading.RLock()

    def get(self, path, *, fields=None):
        return _project(self.data.get(path), fields)

    cached = get

    def get_many(self, paths, *, fields=None):
        return {path: self.get(path, fields=fields) for path in dict.fromkeys(paths)}

    def put(self, path, value):
        self.data[path] = deepcopy(value)

    def update_fields(self, path, values, *, remove=()):
        row = self.data[path]
        row.update(deepcopy(values))
        for key in remove:
            row.pop(key, None)

    def delete(self, path):
        self.data.pop(path, None)

    def delete_many(self, paths):
        for path in paths:
            self.data.pop(path, None)

    def list(self, collection, field=None, value=None, operator='==', limit=200, fields=None):
        prefix = collection + '/'
        rows = [
            dict(v, _id=k[len(prefix):])
            for k, v in self.data.items()
            if k.startswith(prefix) and '/' not in k[len(prefix):]
        ]
        if field:
            if operator == 'array_contains':
                rows = [r for r in rows if value in (r.get(field) or [])]
            else:
                def field_value(row):
                    selected = row
                    for part in field.split('.'):
                        selected = selected.get(part) if isinstance(selected, dict) else None
                    return selected
                if operator in _RANGES:
                    rows = [r for r in rows if _in_range(_RANGES[operator], field_value(r), value)]
                elif operator == 'in':
                    rows = [r for r in rows if field_value(r) in value]
                else:
                    rows = [r for r in rows if field_value(r) == value]
        return [dict(_project(row, fields or None), _id=row['_id']) for row in rows[:limit]]

    stream = list

    def version_page(self, expedition_id, *, before, limit, fields):
        prefix = 'elearning_versions/' + expedition_id + '_'
        paths = sorted((key for key in self.data if prefix < key < prefix + (before or '~')), reverse=True)
        return [dict(_project(self.data[path], fields), _id=path.split('/')[1]) for path in paths[:limit]]

    def dashboard_sessions(self, expedition_id, start, end, fields, *, generation=None):
        return [{k: r[k] for k in fields if k in r}
                for r in self.list('elearning_responses', 'expedition_id', expedition_id, limit=None)
                if start <= (r.get('started_at') or 0) < end and (not generation or r.get('statisticsScope') == generation)]

    def dashboard_periods(self, expedition_ids, start, end, fields, *, limit):
        rows = self.stream('elearning_responses', 'expedition_id', expedition_ids, 'in', limit=None, fields=fields)
        return islice((row for row in rows if start <= (row.get('started_at') or 0) < end), limit)

    def count(self, collection, filters):
        return sum(all(row.get(field) == value for field, _, value in filters)
                   for row in self.list(collection, limit=None))

    def response_page(self, scope, after, limit):
        rows = sorted(self.list('elearning_responses', *scope, limit=None), key=lambda row: row['_id'])
        return [row for row in rows if row['_id'] > after][:limit]

    def group_has_responses(self, scope, slug):
        field, value = scope
        return any(row.get(field) == value and row.get('cohort') == slug
                   for path, row in self.data.items() if path.rpartition('/')[0] == 'elearning_responses')

    def atomic(self, operation):
        with self.lock:
            before = deepcopy(self.data)
            try:
                return operation(self)
            except Exception:
                self.data = before
                raise

