"""The part of a Miniplan 2.0 answer a participant has chosen to submit."""
from lecture_processor.domains.elearning import model


def _items(value):
    return value if isinstance(value, list) else []


def _writing(value):
    return model.safe_text(value[:300], 300).strip() if isinstance(value, str) else ''


def incompatible(block, value):
    """A restored or replaced block can reuse an ID. Its sharing rules must never apply to an older plan."""
    return (isinstance(value, dict) and isinstance(value.get('shareDetails'), bool)
            and not (block.get('type') == 'mini_plan' and (block.get('data') or {}).get('planVersion') == 2))


def selected_ids(data, answer):
    """Only predefined choices can be counted on a public screen."""
    valid = {item['id'] for item in data.get('suggestions', [])}
    ids = _items(answer.get('ids')) if isinstance(answer, dict) else []
    return list(dict.fromkeys(key for key in ids if isinstance(key, str) and key in valid))[:data.get('maxSelect', 3)]


def shared_answer(data, value, *, historical=False):
    """Collect answers by action and question. A general session opt-in never covers writing."""
    if not isinstance(value, dict):
        return None
    ids = selected_ids(data, value)
    if historical:
        # Already accepted on submission. A later author edit may remove a choice
        # or reduce the limit without withdrawing any participant's consent.
        ids = list(dict.fromkeys(key for key in _items(value.get('ids'))
                                 if isinstance(key, str) and model._valid_structure_id(key)))[:5]
    custom, details = [], []
    answer = {'ids': ids, 'custom': custom, 'details': details, 'shareDetails': value.get('shareDetails') is True}
    if not answer['shareDetails']:
        return answer

    actions = {key: key for key in ids}
    if historical or data.get('allowCustom', True):
        for index, item in enumerate(_items(value.get('custom'))):
            if len(actions) >= (5 if historical else data.get('maxSelect', 3)):
                break
            text = _writing(item)
            if text:
                # Skipping an empty action must not move its answers to the next one.
                actions[f'own:{index}'] = f'own:{len(custom)}'
                custom.append(text)
    if not historical and not data.get('followUpEnabled'):
        return answer

    questions = {q['id']: q.get('actionId', '') for q in data.get('followUps', [])}
    seen = set()
    for item in _items(value.get('details')):
        if not isinstance(item, dict):
            continue
        action, question = item.get('actionId'), item.get('questionId')
        if not isinstance(action, str) or not isinstance(question, str) or action not in actions:
            continue
        if historical and question not in questions and model._valid_structure_id(question):
            questions[question] = ''
        if questions.get(question) not in ('', action) or (action, question) in seen:
            continue
        text = _writing(item.get('text'))
        if text:
            details.append({'actionId': actions[action], 'questionId': question, 'text': text})
            seen.add((action, question))
    return answer
