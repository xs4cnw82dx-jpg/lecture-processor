"""Plan choices and private writing travel to different destinations."""
import json
from copy import deepcopy

import pytest

from lecture_processor.domains.elearning import model
from lecture_processor.services import elearning_live as live, elearning_service as studio
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, submit
from tests.test_academy_workbook import _block, _create, _export, _rows, _text, _visible_text

academy = academy_fixture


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


def test_questions_survive_authoring_and_only_active_prompts_count_for_translation(academy):
    item = plan()
    item['data']['followUps'][1]['label']['de'] = ''
    item['data']['followUps'].append({'id': 'old', 'label': _text('Weg'), 'actionId': 'gone'})
    for enabled in (True, False):
        item['data']['followUpEnabled'] = enabled
        eid = _create(academy.client, [item], 'elearning')
        exp = academy.store.get('elearning_expeditions/' + eid)
        public = model.sanitize_public_expedition(exp)
        data = exp['modules'][0]['steps'][0]['blocks'][0]['data']
        assert data['planVersion'] == 2 and data['followUpEnabled'] == enabled
        assert [q['id'] for q in data['followUps']] == ['when', 'path', 'time']
        rows = [r for r in model.extract_translation_rows(exp, canonical_source=True) if '.followUps.' in r['key']]
        assert len(rows) == (3 if enabled else 0)
        assert any(r['source'] == 'Welke route?' for r in rows) == enabled
        assert ('Welke route?' in json.dumps(public)) == enabled


def test_reenabling_questions_requires_review_of_a_translation_edited_while_hidden(academy):
    eid = _create(academy.client, [plan()], 'elearning')
    original = academy.store.get('elearning_expeditions/' + eid)
    disabled = deepcopy(original)
    data = disabled['modules'][0]['steps'][0]['blocks'][0]['data']
    data['followUpEnabled'] = False
    data['followUps'][0]['label']['nl'] = 'Op welke dag?'
    model.mark_translations_for_review(original, disabled, 'nl', canonical_source=True)
    assert not [r for r in model.extract_translation_rows(disabled, canonical_source=True) if '.followUps.' in r['key']]
    restored = deepcopy(disabled)
    restored['modules'][0]['steps'][0]['blocks'][0]['data']['followUpEnabled'] = True
    model.mark_translations_for_review(disabled, restored, 'nl', canonical_source=True)
    row, = [r for r in model.extract_translation_rows(restored, canonical_source=True) if '.followUps.when.' in r['key']]
    assert row['status'] == 'needs_review'


def test_shared_writing_survives_later_changes_to_available_actions_and_prompts(academy):
    from lecture_processor.domains.elearning import reporting

    block = plan()
    accepted = studio._learner_answer(block, answer(True))
    private = studio._learner_answer(block, answer(False))
    block['data'].update(allowCustom=False, followUpEnabled=False, maxSelect=1, suggestions=[], followUps=[])
    course = {'modules': [{'steps': [{'blocks': [block]}]}]}
    rows = reporting.place_rows(course, [{'answers': {block['id']: value}} for value in (accepted, private)])
    assert [row['answers'].get(block['id']) for row in rows] == [accepted, private]
    book, base = _export(academy, [block], [{'answers': {block['id']: accepted}}])
    assert 'Langs het water' in _visible_text(book)
    csv = academy.client.get(base + 'csv', headers=ADMIN).data.decode('utf-8-sig')
    assert 'Langs het water' in csv and 'Na het ontbijt' in csv


@pytest.mark.parametrize('permission', [False, 'true', None, 1, True])
def test_collection_and_an_explicit_choice_are_both_required(academy, permission):
    client = academy.client
    eid = _create(client, [plan()], 'elearning')
    token = client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={
        'action': 'update_public', 'enabled': True, 'collectResponses': True,
    }).json['share']['token']
    session = 'lrn_1234567890'
    result = submit(client, token, sessionId=session, answers={'q_mini_plan': answer(permission)})
    assert result.status_code == 200
    row, = academy.store.list('elearning_responses', 'expedition_id', eid)
    record = row['answers']['q_mini_plan']
    assert record['ids'] == ['walk']
    assert record['shareDetails'] is (permission is True)
    if permission is True:
        assert record['custom'] == ['Na het ontbijt']
        assert [d['text'] for d in record['details']] == ['Elke maandag', 'Langs het water', 'Met een vriend']
    else:
        assert record['custom'] == [] and record['details'] == []
    assert submit(client, token, sessionId=session, answers={'q_mini_plan': {'ids': []}}).status_code == 200
    row, = academy.store.list('elearning_responses', 'expedition_id', eid)
    assert 'q_mini_plan' not in row['answers']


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


def test_only_permitted_details_reach_downloads_with_localized_context(academy):
    allowed = studio._learner_answer(plan(), answer(True))
    private = {'ids': ['sleep'], 'shareDetails': False, 'custom': ['verborgen'],
               'details': [{'actionId': 'sleep', 'questionId': 'time', 'text': 'geheim'}]}
    book, base = _export(academy, [plan()], [{'answers': {'q_mini_plan': v}} for v in (allowed, private)], language='de')
    all_text = str([row for sheet in book for row in sheet.values])
    assert 'verborgen' not in all_text and 'geheim' not in all_text
    assert 'Langs het water' in _visible_text(book)
    rows = _rows(book['Offene Antworten'])
    assert any('Spazieren' in str(row) and 'Welche Strecke?' in str(row) and row['Antwort'] == 'Langs het water' for row in rows)
    exported = academy.client.get(base + 'csv', headers=ADMIN).data.decode('utf-8-sig')
    assert all(v in exported for v in ('Wandelen', 'Welke route?', 'Langs het water'))
    assert 'verborgen' not in exported and 'geheim' not in exported


def test_end_cards_and_active_action_extras_gate_the_same_languages_everywhere(academy):
    from tests.test_academy_course_languages import _import_sheet, _publish, _sheet

    client = academy.client
    block = plan()
    block['data']['followUps'][1]['label']['de'] = ''
    eid, public = _publish(client, start={'takeaway': {'titles': {
        'plan': _text('Eén stap', 'Ein Schritt'), 'plans': _text('Mijn stappen'),
    }, 'help': [{'id': 'desk', 'label': _text('Contact', 'Kontakt'), 'detail': _text('Bel ons', 'Rufen Sie uns an')}]}},
        modules=[{'id': 'hidden', 'title': {'nl': 'Concept'}, 'visibleToLearners': False, 'steps': []},
                 {'id': 'visible', 'title': _text('Actie', 'Aktion'), 'steps': [
                     {'id': 'first', 'title': _text('Doen', 'Tun'), 'presenterNotes': {'nl': 'Privé'},
                      'blocks': [block]}]}])
    for key, translation, missing in [
        ('startPage.takeaway.titles.plans', 'Meine Schritte', 2),
        ('mod.visible.stp.first.blk.q_mini_plan.followUps.path.label', 'Welche Strecke?', 1),
        ('', '', 0),
    ]:
        languages = ['nl'] if missing else ['nl', 'de']
        view = client.get(f'/api/academy/courses/{eid}/workspace', headers=ADMIN).json
        stats = view['coverage']['de']
        assert stats['total'] - stats['translated'] == missing
        assert view['course']['presentableLanguages'] == languages
        assert client.get(public).json['expedition']['enabledLanguages'] == languages
        assert client.get(f'{LIBRARY}/{eid}/participant-view', headers=ADMIN).json['expedition']['enabledLanguages'] == languages
        if key:
            rows = _sheet(client, eid, 'nl', 'de')
            match, = [r for r in rows if r['field_key'] == key]
            match['target_de'] = translation
            _import_sheet(client, eid, 'de', rows)
    result = client.get(public).json['expedition']
    assert result['startPage']['takeaway']['titles']['plans']['de'] == 'Meine Schritte'
    assert 'Privé' not in str(result)
