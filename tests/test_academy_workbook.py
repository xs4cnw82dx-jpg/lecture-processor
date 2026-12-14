"""Read back the actual workbooks an Academy author downloads."""
import csv
import io
import time

from openpyxl import load_workbook
import pytest

from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture

academy = academy_fixture


def _text(nl, de=''):
    return {'nl': nl, 'de': de}


def _block(kind, **data):
    return {'type': kind, 'id': 'q_' + kind, 'data': data}


def _export(academy, blocks, answers, *, language='nl', mode='elearning'):
    client, store = academy.client, academy.store
    payload = {
        'title': 'Bewegen', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'], 'deliveryMode': mode,
        'modules': [{'id': 'm1', 'title': _text('Beweging', 'Bewegung'), 'domain': 'bio',
                     'steps': [{'id': 's1', 'title': _text('Start', 'Anfang'), 'blocks': blocks}]}],
    }
    created = client.post(LIBRARY, json=payload, headers=ADMIN)
    assert created.status_code == 201, created.json
    eid = created.json['expedition']['id']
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
