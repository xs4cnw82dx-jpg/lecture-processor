"""Scores of the balance: what each item counts for, the same for every answer the server keeps.

An answer comes in one of two shapes.

* Version 2 (`"_v": 2`) gives every chosen item a score from 1 to 5: how much it plays a role.
* Version 1, from phones before version 2, gives a level from 0 to 3, where 0 means not chosen.
  It becomes the score 2 * level - 1, so 1, 3 or 5. An author's weight no longer counts.

Each item keeps its own side, Belasting (`load`) or Belastbaarheid (`resource`), and belongs to one
of four groups. Its points are its score. A factor the author hid takes no new answers, but a score
someone gave it earlier still counts.

The client has the same rules in `XpedBalance` (static/js/xped-balance.js). Both are checked
against tests/fixtures/balance_v2_cases.json.
"""
from __future__ import annotations

import math

BALANCE_GROUPS = ('bio', 'psycho', 'social', 'other')
SIDES = ('load', 'resource')
MAX_SCORE = 5
MAX_OWN = 6
# Keys of an answer that hold no factor.
RESERVED_KEYS = ('_v', '_custom', '_weights')


def group_of(domain: object, categories=()) -> str:
    """The group of an item. Coral, general and anything unknown are Overige."""
    return domain if isinstance(domain, str) and (domain in BALANCE_GROUPS[:3] or domain in categories) else 'other'


def side_of(category: object) -> str:
    """The side of an item. Only `resource` is Belastbaarheid; an old bio, psycho or social category is Belasting."""
    return 'resource' if category == 'resource' else 'load'


def is_v2(answer: object) -> bool:
    return isinstance(answer, dict) and _whole(answer.get('_v')) == 2


def _whole(value: object) -> int | None:
    """A whole number, also when JSON gave it as 3.0. A yes or no is no number."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and not (math.isfinite(value) and value.is_integer()):
        return None
    return int(value)


def _score(value: object, v2: bool) -> int | None:
    """The score of one item, or None when it is not on the scale."""
    number = _whole(value)
    if number is None:
        return None
    if v2:
        return number if 1 <= number <= MAX_SCORE else None
    return 2 * number - 1 if 1 <= number <= 3 else None


def scores(answer: object, categories=()) -> dict:
    """{'factors': {factor id: score}, 'own': [{id, label, category, domain, score}]} of one answer.

    Every factor id in the answer is listed; `points` and `aggregate` keep only the block's own factors.
    Own items have a side and a group from the lists above."""
    if not isinstance(answer, dict):
        return {'factors': {}, 'own': []}
    v2 = is_v2(answer)
    factors = {}
    for key, value in answer.items():
        if key in RESERVED_KEYS or not isinstance(key, str):
            continue
        score = _score(value, v2)
        if score is not None:
            factors[key] = score
    own = []
    for entry in answer.get('_custom') if isinstance(answer.get('_custom'), list) else []:
        if not isinstance(entry, dict):
            continue
        score = _score(entry.get('score') if v2 else entry.get('value'), v2)
        if score is None:
            continue
        own.append({
            'id': entry['id'] if isinstance(entry.get('id'), str) else '',
            'label': entry['label'] if isinstance(entry.get('label'), str) else '',
            'category': side_of(entry.get('category')),
            'domain': group_of(entry.get('domain'), categories),
            'score': score,
        })
    return {'factors': factors, 'own': own}


def _factors(block: dict) -> list[dict]:
    factors = (block.get('data') or {}).get('factors') if isinstance(block, dict) else None
    return [factor for factor in factors or [] if isinstance(factor, dict) and isinstance(factor.get('id'), str)]


def points(block: dict, answer: object, *, complete_only=False) -> tuple[int, int] | None:
    """Scores per side. Academy reports leave incomplete totals blank."""
    return _points(_factors(block), scores(answer), complete_only)


def _points(factors, found, complete_only):
    # A hidden factor keeps its side. A deleted one only has a stored score.
    if complete_only and found['factors'].keys() - {factor['id'] for factor in factors}:
        return None
    totals = {'load': 0, 'resource': 0}
    for factor in factors:
        if factor['id'] in found['factors']:
            totals[side_of(factor.get('category'))] += found['factors'][factor['id']]
    for own in found['own']:
        totals[own['category']] += own['score']
    return totals['load'], totals['resource']


def aggregate(block: dict, values: list, *, complete_only=False, distribution=False) -> dict:
    """What a group put on the scale.

    `avgLoad` and `avgResource` are the points per person per side, `factors` holds per factor the
    number of people who gave it a score and the sum of those scores, and `ownFactors` counts the
    items people added themselves. What people typed is never part of it. Only the author's
    step report needs the number of people at each score and the denominator for side totals."""
    factors = _factors(block)
    ids = [factor['id'] for factor in factors]
    people, total = dict.fromkeys(ids, 0), dict.fromkeys(ids, 0)
    buckets = {fid: [0] * MAX_SCORE for fid in ids} if distribution else {}
    load, resource, own, count = [], [], 0, 0
    for value in values:
        if not isinstance(value, dict):
            continue
        count += 1
        found = scores(value)
        for fid in ids:
            if fid in found['factors']:
                people[fid] += 1
                score = found['factors'][fid]
                total[fid] += score
                if distribution:
                    buckets[fid][score - 1] += 1
        own += len(found['own'])
        totals = _points(factors, found, complete_only)
        if totals is not None:
            load.append(totals[0])
            resource.append(totals[1])
    result = {
        'type': 'balance_scale',
        'count': count,
        'avgLoad': round(sum(load) / len(load), 1) if load else None,
        'avgResource': round(sum(resource) / len(resource), 1) if resource else None,
        'factors': {fid: {'people': people[fid], 'total': total[fid]} for fid in ids if people[fid]},
        'ownFactors': own,
    }
    if distribution:
        result['scoreDistribution'] = {fid: buckets[fid] for fid in result['factors']}
        result['sideRespondents'] = len(load)
    return result
