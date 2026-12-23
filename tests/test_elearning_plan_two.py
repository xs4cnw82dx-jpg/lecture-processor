"""A mini plan never publishes what someone wrote."""
from lecture_processor.services import elearning_live as live, elearning_service as studio


def _text(nl, de=''):
    return {'nl': nl, 'de': de}


def _block(kind, **data):
    return {'type': kind, 'id': 'q_' + kind, 'data': data}


def plan(**extra):
    return _block('mini_plan', **{
        'title': _text('Mijn plan', 'Mein Plan'), 'planVersion': 2, 'followUpEnabled': True,
        'suggestions': [{'id': 'walk', 'label': _text('Wandelen', 'Spazieren')},
                        {'id': 'sleep', 'label': _text('Beter slapen', 'Besser schlafen')}],
        'followUps': [
            {'id': 'when', 'label': _text('Wanneer?', 'Wann?'), 'actionId': ''},
            {'id': 'path', 'label': _text('Welke route?', 'Welche Strecke?'), 'actionId': 'walk'},
            {'id': 'time', 'label': _text('Hoe laat?', 'Um wie viel Uhr?'), 'actionId': 'sleep'},
        ], **extra})


def answer(shared):
    return {'ids': ['walk', 'walk'], 'custom': ['Na het ontbijt'], 'shareDetails': shared,
            'details': [{'actionId': a, 'questionId': q, 'text': t} for a, q, t in [
                ('walk', 'when', 'Elke maandag'), ('walk', 'path', 'Langs het water'),
                ('walk', 'time', 'Verkeerde vraag'), ('sleep', 'when', 'Niet geselecteerd'),
                ('own:0', 'when', 'Met een vriend'), ('own:0', 'path', 'Geen route'),
                ('walk', 'path', 'Dubbel'), ('walk', 'missing', 'Niet meer in gebruik')]]}


def test_room_gets_only_predefined_counts_even_with_author_opt_in():
    block = plan()
    bid = block['id']
    entry = {'answers': {bid: {'a': answer(True), 'b': {'ids': ['walk']}, 'c': {'custom': ['geheim']}}}}
    _, aggregate, spotlight = live._compute_slide_aggregates({'blocks': [block]}, entry, {'spotlightSessionId': 'a'})
    assert aggregate[bid]['counts'] == {'walk': 2}
    assert not aggregate[bid].get('goals') and spotlight is None
    assert 'geheim' not in str(aggregate) and 'ontbijt' not in str(aggregate)


def test_disabled_and_malformed_questions_never_publish_writing():
    assert studio._learner_answer(plan(), ['some private text']) is None
    assert studio._learner_answer(plan(followUpEnabled=False), answer(True))['details'] == []
    assert studio._learner_answer(plan(), {**answer(True), 'details': [{'actionId': []}, None]})['details'] == []
