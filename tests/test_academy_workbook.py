"""Read back the actual workbooks an Academy author downloads."""
import csv
import io
import json
import time

from openpyxl import load_workbook
import pytest

from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, submit

academy = academy_fixture


def _text(nl, de=''):
    return {'nl': nl, 'de': de}


def _block(kind, **data):
    return {'type': kind, 'id': 'q_' + kind, 'data': data}


def _create(client, blocks, mode, *, title='Bewegen'):
    payload = {
        'title': title, 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'], 'deliveryMode': mode,
        'modules': [{'id': 'm1', 'title': _text('Beweging', 'Bewegung'), 'domain': 'bio',
                     'steps': [{'id': 's1', 'title': _text('Start', 'Anfang'), 'blocks': blocks}]}],
    }
    created = client.post(LIBRARY, json=payload, headers=ADMIN)
    assert created.status_code == 201, created.json
    return created.json['expedition']['id']


def _export(academy, blocks, answers, *, language='nl', mode='elearning'):
    client, store = academy.client, academy.store
    eid = _create(client, blocks, mode)
    for i, row in enumerate(answers):
        store.put(f'elearning_responses/download_{i}', {
            'expedition_id': eid, 'session_id': f'private_{i}', 'started_at': time.time(),
            'language': 'nl', 'visitedStepIds': ['s1'], **row,
        })
    client.set_cookie('xped-language', language)
    url = f'{LIBRARY}/{eid}/responses/export.'
    response = client.get(url + 'xlsx', headers=ADMIN)
    assert response.status_code == 200
    return load_workbook(io.BytesIO(response.data)), url


def _rows(sheet):
    headings, *rows = sheet.values
    return [dict(zip(headings, values)) for values in rows]


def _visible_text(book):
    return '\n'.join(str(cell.value) for sheet in book if sheet.sheet_state == 'visible'
                     for row in sheet for cell in row if cell.value is not None)


def test_only_applicable_results_are_included_in_the_sheets_and_the_guide(academy):
    statement = _block('myth_fact', statement=_text('Elke dag sporten?'), correctAnswer='myth')
    book, _ = _export(academy, [statement], [{'answers': {'q_myth_fact': 'myth'}},
                                            {'answers': {'q_myth_fact': 'fact'}}, {'answers': {}}])
    assert book.active.title == book.sheetnames[0] == 'Grafieken & Overzicht'
    assert book['Technisch'].sheet_state == 'hidden'
    assert not {'Opmerkingen', 'Open antwoorden', 'Weegschaal', 'Schaalvragen', 'Uitsplitsing',
                'Begin en nu', 'Woordwolken', 'Rangschikking'} & set(book.sheetnames)
    visible = _visible_text(book)
    assert all(term not in visible for term in ('Weegschaal', 'Schaalvragen', 'Betrokkenheid', 'Vermeldingen', 'private_'))
    analysis, = _rows(book['Vraaganalyse'])
    assert (analysis['Station'], analysis['Stap'], analysis['Vraag']) == ('Beweging', 'Start', '1. Elke dag sporten?')
    assert (analysis['Beantwoord'], analysis['Beoordeeld'], analysis['Goed'], analysis['Goed (%)']) == (2, 2, 1, .5)
    assert analysis['Juiste antwoorden'] == 'Fabel'
    assert sum(person['Goed'] or 0 for person in _rows(book['Deelnemers'])) == 1
    assert book['Vraaganalyse'].auto_filter.ref and book['Vraaganalyse'].freeze_panes


def test_scale_range_includes_zero_and_separates_missing_answers(academy):
    block = _block('scale', question=_text('Hoe ver?'), min=0, max=10,
                   minLabel=_text('Vlakbij'), maxLabel=_text('Ver weg'))
    book, _ = _export(academy, [block], [{'answers': {'q_scale': score}} for score in [0, 3, 10]] + [{'answers': {}}])
    row, = _rows(book['Schaalvragen'])
    assert (row['Ondergrens'], row['Bovengrens'], row['Laagste antwoord'], row['Hoogste antwoord']) == (0, 10, 0, 10)
    assert (row['Beantwoord'], row['Gemiddelde'], row['Mediaan']) == (3, 4.33, 3)
    assert {row['Antwoord']: row['Aantal'] for row in _rows(book['Per vraag'])} == {0: 1, 3: 1, 10: 1}
    assert 'Vlakbij' in _visible_text(book) and 'Ver weg' in _visible_text(book)
    assert 'Weegschaal' not in _visible_text(book) and 'Goed (%)' not in _visible_text(book)


def test_ranking_and_word_analysis_counts_every_word_and_counts_each_participant_once(academy):
    wordcloud = _block('wordcloud', question=_text('Welke woorden?'))
    ranking = _block('ranking', question=_text('Wat eerst?'), items=[
        {'id': 'option_a', 'label': _text('Fietsen')}, {'id': 'option_b', 'label': _text('Wandelen')},
        {'id': 'option_c', 'label': _text('Zwemmen')},
    ])
    book, _ = _export(academy, [wordcloud, ranking], [
        {'meeting': 'live-20261202-abc234', 'answers': {'q_wordcloud': ['Samen', 'samen', 'op pad'],
                                                       'q_ranking': ['option_b', 'option_c', 'option_a']}},
        {'answers': {'q_wordcloud': 'samen, naar huis', 'q_ranking': ['option_a', 'option_b', 'option_c']}},
        *[{'answers': {'q_wordcloud': [f'term {i}']}} for i in range(50)],
    ], mode='hybrid')
    words = {r['Woord']: r for r in _rows(book['Woordwolken'])}
    assert len(words) == 53 and 'term 49' in words
    assert (words['samen']['Vermeldingen'], words['samen']['Deelnemers']) == (3, 2)
    assert words['samen']['Aandeel van wie antwoordde'] == round(2 / 52, 3)
    items = {r['Keuze']: r for r in _rows(book['Rangschikking'])}
    assert (items['Wandelen']['Punten'], items['Wandelen']['Gemiddelde positie'], items['Wandelen']['Positie 1']) == (5, 1.5, 1)
    assert items['Fietsen']['Positie 3'] == 1
    assert 'Per vraag' not in book.sheetnames and 'abc234' not in _visible_text(book)
    word, rank = _rows(book['Vraaganalyse'])
    assert (word['Zelfstandig'], word['Bijeenkomst'], rank['Zelfstandig'], rank['Bijeenkomst']) == (51, 1, 1, 1)


def test_workbook_uses_studio_language_but_keeps_learner_text_and_csv_contract(academy):
    reflection = _block('reflection', prompt=_text('Wat helpt?', 'Was hilft Ihnen?'))
    plan = _block('mini_plan', title=_text('Plan'), suggestions=[{'id': 'option_a', 'label': _text('Lopen', 'Gehen')}])
    book, url = _export(academy, [reflection, plan], [{'answers': {
        'q_reflection': '\x01=1+1', 'q_mini_plan': {'ids': ['option_a'], 'custom': ['Zelf koken']},
    }}], language='de')
    person, = _rows(book['Teilnehmende'])
    assert person['1. Was hilft Ihnen?'] == '=1+1'
    assert person['2. Plan'] == 'Gehen, Zelf koken'
    assert [r['Antwort'] for r in _rows(book['Offene Antworten'])] == ['=1+1', 'Zelf koken']
    assert all(cell.data_type != 'f' for sheet in book for row in sheet for cell in row)
    assert 'Hinweise' in book.sheetnames and 'Deelnemers' not in _visible_text(book)
    csv_bytes = academy.client.get(url + 'csv', headers=ADMIN).data
    record, = csv.DictReader(io.StringIO(csv_bytes.decode('utf-8-sig')), delimiter=';')
    assert record['2. Plan'] == 'Lopen, Zelf koken'
    assert 'Duidelijkheid (1-5)' in record and '1. Wat helpt?' in record


def test_tall_answers_and_long_question_headers_wrap_in_filterable_columns(academy):
    prompt = 'Wat wilt u meenemen uit dit station naar de volgende oefening? ' * 3
    answer = 'Ik wil graag blijven wandelen. ' * 10
    book, _ = _export(academy, [_block('reflection', prompt=_text(prompt))], [{'answers': {'q_reflection': answer}}])
    people = book['Deelnemers']
    assert people.freeze_panes == 'C2' and people.auto_filter.ref.endswith('2')
    assert people.row_dimensions[1].height > 40 and people[1][-1].alignment.wrap_text
    assert people[2][-1].value == answer and people[2][-1].alignment.wrap_text
    assert people.row_dimensions[2].height > 50
    assert book['Open antwoorden']['B2'].value == answer


@pytest.mark.parametrize('language,guide,participants', [('nl', 'Uitleg', 'Deelnemers'), ('de', 'Hinweise', 'Teilnehmende')])
@pytest.mark.parametrize('n', [0, 1, 3])
def test_guide_links_to_just_the_visible_tables_and_keeps_percentages_numeric(academy, language, guide, participants, n):
    scale = _block('scale', question=_text('Welk percentage van je dag zit je?', 'Wie viel Prozent des Tages sitzen Sie?'),
                   min=0, max=10)
    statement = _block('myth_fact', statement=_text('Stelling', 'Aussage'), correctAnswer='myth')
    answers = [{'answers': {'q_scale': 5, 'q_myth_fact': 'myth'}} for _ in range(n)]
    book, _ = _export(academy, [scale, statement], answers, language=language)
    assert book.sheetnames[1] == guide
    linked = {cell.value: cell.hyperlink.location for cell in book[guide]['A'] if cell.hyperlink}
    assert linked == {sheet.title: f"'{sheet.title}'!A1" for sheet in book if sheet.sheet_state == 'visible' and sheet.title != guide}
    assert all(not cell.hyperlink.target and cell.hyperlink.ref == cell.coordinate for cell in book[guide]['A'] if cell.hyperlink)
    if n:
        # A question that mentions a percentage keeps its numeric answer.
        assert book[participants][2][-2].value == 5 and book[participants][2][-2].number_format == 'General'
    per_question = book['Per vraag' if language == 'nl' else 'Je Frage']
    shares = [(cell.value, cell.number_format) for cell in per_question['D'][1:]]
    assert shares == ([(1, '0%'), (1, '0%'), (0, '0%')] if n else [(0, '0%'), (0, '0%')])


def _shared_answers(academy, block, *answers):
    client = academy.client
    eid = _create(client, [block], 'elearning')
    sharing = client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={
        'action': 'update_public', 'enabled': True, 'collectResponses': True,
    })
    assert sharing.status_code == 200
    token = sharing.json['share']['token']
    for i, answer in enumerate(answers):
        response = submit(client, token, sessionId=f'lrn_example_{i}', answers={block['id']: answer})
        assert response.status_code == 200, response.json
    base = f'{LIBRARY}/{eid}/responses/export.'
    response = client.get(base + 'xlsx', headers=ADMIN)
    assert response.status_code == 200
    return load_workbook(io.BytesIO(response.data)), base


def test_repeated_personal_factors_count_once_per_person_but_keep_every_score(academy):
    block = _block('balance_scale', title=_text('Balans'), factors=[])
    own = [{'id': f'own_{score}', 'label': 'Stress', 'category': 'load', 'domain': 'other', 'score': score}
           for score in (2, 4)]
    book, _ = _shared_answers(academy, block, {'_v': 2, '_custom': own})
    factor, = _rows(book['Weegschaal'])
    assert (factor['Aantal mensen'], factor['Percentage']) == (1, 1)
    assert (factor['Gemiddelde score (1–5)'], factor['Totaal punten']) == (3, 6)
    assert _rows(book['Deelnemers'])[0]['1. Balans: belasting'] == 6


def test_legacy_mini_plan_counts_each_choice_once_across_translations_and_preserves_free_text(academy):
    block = _block('mini_plan', title=_text('Plan'), maxSelect=5, suggestions=[
        {'id': 'opt_1', 'label': {'nl': 'Lopen', 'de': 'Gehen', 'en': 'Walk'}},
    ])
    book, base = _shared_answers(academy, block, ['Lopen', 'Fietsen'], ['Gehen', 'Walk', 'opt_1', '=1+2'])
    choice, = _rows(book['Per vraag'])
    assert (choice['Antwoord'], choice['Aantal'], choice['Percentage']) == ('Lopen', 2, 1)
    assert {r['1. Plan'] for r in _rows(book['Deelnemers'])} == {'Lopen, Fietsen', 'Lopen, =1+2'}
    assert {r['Antwoord'] for r in _rows(book['Open antwoorden'])} == {'Fietsen', '=1+2'}
    assert all(c.data_type == 's' for c in book['Open antwoorden']['B'])
    csv_bytes = academy.client.get(base + 'csv', headers=ADMIN).data
    records = csv.DictReader(io.StringIO(csv_bytes.decode('utf-8-sig')), delimiter=';')
    assert {row['1. Plan'] for row in records} == {'Lopen, Fietsen', 'Gehen, Walk, opt_1, =1+2'}


def test_legacy_mini_plan_never_guesses_an_ambiguous_label_or_promotes_disallowed_text(academy):
    block = _block('mini_plan', title=_text('Plan'), allowCustom=False, suggestions=[
        {'id': 'opt_1', 'label': _text('Rust nemen', 'Pause')},
        {'id': 'opt_2', 'label': _text('Pauzeren', 'Pause')},
    ])
    book, _ = _shared_answers(academy, block, ['Pause', 'niet delen'], ['opt_2'])
    assert {r['Antwoord']: r['Aantal'] for r in _rows(book['Per vraag'])} == {'Rust nemen': 0, 'Pauzeren': 1}
    assert 'Open antwoorden' not in book.sheetnames and 'niet delen' not in _visible_text(book)


def test_single_choice_ranking_is_one_first_place_and_one_point(academy):
    block = _block('ranking', question=_text('Wat eerst?'), items=[
        {'id': 'opt_1', 'label': _text('Lopen')}, {'id': 'opt_2', 'label': _text('Fietsen')},
    ])
    book, _ = _shared_answers(academy, block, 'opt_1')
    assert _rows(book['Deelnemers'])[0]['1. Wat eerst?'] == 'Lopen'
    assert _rows(book['Vraaganalyse'])[0]['Beantwoord'] == 1
    first, second = _rows(book['Rangschikking'])
    assert (first['Keuze'], first['Punten'], first['Aantal keer gerangschikt'], first['Positie 1']) == ('Lopen', 1, 1, 1)
    assert second['Punten'] == 0


def _edit_and_download(client, base, change, *, language='nl'):
    from tests.test_academy_authoring_integrity import edit

    course_url = base.removesuffix('/responses/export.')
    course = client.get(course_url, headers=ADMIN).json['expedition']
    lease = client.post(course_url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    change(course['modules'][0]['steps'][0]['blocks'][0])
    saved = edit(client, course_url, course, lease)
    assert saved.status_code == 200, saved.json
    client.set_cookie('xped-language', language)
    return load_workbook(io.BytesIO(client.get(base + 'xlsx', headers=ADMIN).data))


def _remove_and_download(client, base, field, removed, *, language='nl'):
    def remove(block):
        del block['data'][field][removed]
    return _edit_and_download(client, base, remove, language=language)


@pytest.mark.parametrize('kind,language,participants,per_question,removed', [
    ('mcq', 'nl', 'Deelnemers', 'Per vraag', 'Verwijderde keuze'),
    ('image_choice', 'de', 'Teilnehmende', 'Je Frage', 'Entfernte Antwortoption'),
])
def test_removed_choices_keep_the_answer_on_the_person_and_question_sheets(academy, kind, language, participants, per_question, removed):
    client = academy.client
    block = _block(kind, question=_text('Kies', 'Auswahl'), graded=True, options=[
        {'id': 'opt_1', 'label': _text('Lopen', 'Gehen'), 'isCorrect': True},
        {'id': 'opt_2', 'label': _text('Fietsen', 'Radfahren')},
        {'id': 'opt_3', 'label': _text('Rennen', 'Laufen')},
        {'id': 'opt_4', 'label': _text('Zitten', 'Sitzen')},
    ])
    block['settings'] = {'allowMultiple': True}
    _, base = _shared_answers(academy, block, 'opt_2', ['opt_1', 'opt_2', 'opt_3'])
    book = _remove_and_download(client, base, 'options', slice(1, 3), language=language)
    chosen = [r[next(k for k in r if k.startswith('1. '))] for r in _rows(book[participants])]
    first = 'Lopen' if language == 'nl' else 'Gehen'
    assert set(chosen) == {removed, f'{first}, {removed}'}
    rows = {r[1]: r[2:] for r in list(book[per_question].values)[1:]}
    assert rows[removed] == (2, 1, 2)
    assert rows[first] == (1, .5, 2)
    assessed = 'Beoordeeld' if language == 'nl' else 'Bewertet'
    assert all(r[assessed] == 0 for r in _rows(book[participants]))
    analysis, = _rows(book['Vraaganalyse' if language == 'nl' else 'Fragenanalyse'])
    assert analysis[assessed] == 0
    assert 'opt_2' not in _visible_text(book)
    # The hidden data sheet still holds the original values and the CSV contract stays intact.
    assert 'opt_2' in str(list(book['Technisch'].values))
    csv_bytes = client.get(base + 'csv', headers=ADMIN).data
    records = csv.DictReader(io.StringIO(csv_bytes.decode('utf-8-sig')), delimiter=';')
    assert {r['1. Kies'] for r in records} == {'', 'Lopen'}


def test_older_live_plan_uses_stored_selection_and_original_custom_goal(academy):
    block = _block('mini_plan', title=_text('Plan'), suggestions=[{'id': 'opt_1', 'label': _text('Lopen')}])
    book, _ = _export(academy, [block], [{'meeting': 'live-20261202-abc234', 'answers': {
        'q_mini_plan': {'selected': ['opt_1'], 'customGoal': 'Vaker dansen'},
    }}], mode='presentation')
    assert _rows(book['Deelnemers'])[0]['1. Plan'] == 'Lopen, Vaker dansen'
    assert _rows(book['Open antwoorden'])[0]['Antwoord'] == 'Vaker dansen'
    assert _rows(book['Per vraag'])[0]['Aantal'] == 1
    assert _rows(book['Vraaganalyse'])[0]['Beantwoord'] == 1


def _options():
    return [{'id': f'opt_{i}', 'label': _text(label)} for i, label in enumerate('ABCD', 1)]


def test_removing_ranked_items_preserves_all_positions_and_points(academy):
    block = _block('ranking', question=_text('Volgorde'), items=_options())
    _, base = _shared_answers(academy, block, ['opt_1', 'opt_2', 'opt_3', 'opt_4'], ['opt_4', 'opt_3'])
    book = _remove_and_download(academy.client, base, 'items', slice(0, 2))
    assert {r['1. Volgorde'] for r in _rows(book['Deelnemers'])} == {
        'Verwijderde keuze > Verwijderde keuze > C > D', 'D > C',
    }
    ranks = {r['Keuze']: r for r in _rows(book['Rangschikking'])}
    for item, counts, mean, points in [('Verwijderde keuze', [1, 1, 0, 0], 1.5, 7),
                                      ('C', [0, 1, 1, 0], 2.5, 3), ('D', [1, 0, 0, 1], 2.5, 3)]:
        row = ranks[item]
        assert [row[f'Positie {i}'] for i in range(1, 5)] == counts
        assert (row['Aantal keer gerangschikt'], row['Gemiddelde positie'], row['Punten']) == (sum(counts), mean, points)
    assert 'opt_1' not in _visible_text(book)


def test_removing_plan_suggestions_preserves_the_choice_and_custom_goal(academy):
    block = _block('mini_plan', title=_text('Plan'), maxSelect=4, suggestions=_options())
    _, base = _shared_answers(academy, block, {'ids': ['opt_2']},
                              {'ids': ['opt_1', 'opt_2', 'opt_3'], 'custom': ['Zwemmen']})
    book = _remove_and_download(academy.client, base, 'suggestions', slice(1, 3))
    assert {r['1. Plan'] for r in _rows(book['Deelnemers'])} == {
        'Verwijderde keuze', 'A, Verwijderde keuze, Zwemmen',
    }
    options = {r['Antwoord']: (r['Aantal'], r['Percentage']) for r in _rows(book['Per vraag'])}
    assert options == {'A': (1, .5), 'D': (0, 0), 'Verwijderde keuze': (2, 1)}
    assert [r['Antwoord'] for r in _rows(book['Open antwoorden'])] == ['Zwemmen']
    assert _rows(book['Vraaganalyse'])[0]['Beantwoord'] == 2


def test_removed_balance_factors_keep_their_scores_without_guessing_a_side(academy):
    client = academy.client
    block = _block('balance_scale', title=_text('Balans'),
                   factors=[dict(option, category='load', domain='bio') for option in _options()])
    _, base = _shared_answers(academy, block, {'_v': 2, 'opt_1': 5}, {'opt_1': 2, 'opt_2': 1},
                              {'_v': 2, 'opt_2': 4}, {'_v': 2}, {'opt_1': 0})
    book = _remove_and_download(client, base, 'factors', 0)
    assert _rows(book['Vraaganalyse'])[0]['Beantwoord'] == 3
    assert sum(bool(r['q_balance_scale']) for r in _rows(book['Technisch'])) == 3
    assert any(json.loads(r['q_balance_scale'] or '{}').get('opt_1') == 5 for r in _rows(book['Technisch']))
    columns = ['1. Balans: belasting', '1. Balans: belastbaarheid']
    totals = {r['1. Balans: gekozen']: tuple(r[c] for c in columns) for r in _rows(book['Deelnemers'])}
    assert totals == {'B (4)': (4, 0), 'Verwijderde factor (5)': (None, None),
                      'B (1), Verwijderde factor (3)': (None, None), None: (None, None)}
    factors = {r['Factor']: r for r in _rows(book['Weegschaal'])}
    removed = factors['Verwijderde factor']
    assert removed['Kant'] is None and removed['Groep'] is None
    assert (removed['Aantal mensen'], removed['Percentage'], removed['Gemiddelde score (1–5)'], removed['Totaal punten']) == (2, .667, 4, 8)
    assert (factors['B']['Aantal mensen'], factors['B']['Totaal punten']) == (2, 5)
    stats = client.get(base.removesuffix('/export.'), headers=ADMIN).json['blockStats']['q_balance_scale']
    assert (stats['count'], stats['avgLoad'], stats['avgResource']) == (3, 4, 0)
    assert stats['factors']['opt_2'] == {'people': 2, 'total': 5}
    assert 'opt_1' not in _visible_text(book)
    csv_bytes = client.get(base + 'csv', headers=ADMIN).data
    records = csv.DictReader(io.StringIO(csv_bytes.decode('utf-8-sig')), delimiter=';')
    assert sorted(r[columns[0]] for r in records) == ['', '', '', '1', '4']


@pytest.mark.parametrize('title, expected', [(_text('Bewegen', 'Bewegung'), 'Bewegung'), ('Bewegen', 'Bewegen')])
def test_summary_uses_the_studio_translation_of_the_title_if_available(academy, title, expected):
    client = academy.client
    eid = _create(client, [], 'elearning', title=title)
    client.set_cookie('xped-language', 'de')
    book = load_workbook(io.BytesIO(client.get(f'{LIBRARY}/{eid}/responses/export.xlsx', headers=ADMIN).data))
    assert book.active['A1'].value == expected


@pytest.mark.parametrize('kind', ['mcq', 'image_choice'])
def test_multiple_selections_stay_ungraded_after_switching_to_single_choice(academy, kind):
    block = _block(kind, question=_text('Kies'), graded=True, options=[
        {'id': 'opt_1', 'label': _text('Ja'), 'isCorrect': True},
        {'id': 'opt_2', 'label': _text('Nee')},
    ])
    block['settings'] = {'allowMultiple': True}
    original, base = _shared_answers(academy, block, ['opt_1', 'opt_2'], ['opt_2', 'opt_1'], ['opt_1'], ['opt_2'])
    assert _rows(original['Vraaganalyse'])[0]['Beoordeeld'] == 4
    book = _edit_and_download(academy.client, base, lambda question: question['settings'].update(allowMultiple=False))
    analysis, = _rows(book['Vraaganalyse'])
    assert (analysis['Beantwoord'], analysis['Beoordeeld'], analysis['Goed'], analysis['Goed (%)']) == (4, 2, 1, .5)
    results = {r['1. Kies']: (r['Beoordeeld'], r['Goed']) for r in _rows(book['Deelnemers'])}
    assert results == {'Ja, Nee': (0, None), 'Nee, Ja': (0, None), 'Ja': (1, 1), 'Nee': (1, 0)}
    report = academy.client.get(base.removesuffix('/export.'), headers=ADMIN).json
    counts = report['blockStats'][block['id']]
    assert (counts['count'], counts['gradedAnswers'], counts['correctAnswers']) == (4, 2, 1)


def test_hidden_balance_factor_keeps_its_side_while_deleted_factor_has_none(academy):
    block = _block('balance_scale', title=_text('Balans', 'Waage'),
                   factors=[dict(option, category='resource', domain='social') for option in _options()])
    _, base = _shared_answers(academy, block, {'_v': 2, 'opt_1': 3}, {'_v': 2, 'opt_2': 5})

    def change(question):
        factors = question['data']['factors']
        factors[0]['hidden'] = True
        del factors[1]

    book = _edit_and_download(academy.client, base, change, language='de')
    people = {r['1. Waage: Auswahl']: r['1. Waage: Belastbarkeit'] for r in _rows(book['Teilnehmende'])}
    assert people == {'A (3)': 3, 'Entfernter Faktor (5)': None}
    stats = academy.client.get(base.removesuffix('/export.'), headers=ADMIN).json['blockStats']['q_balance_scale']
    assert (stats['count'], stats['avgLoad'], stats['avgResource']) == (2, 0, 3)
