"""Expedition categories across authoring, participation and the balance report."""
import pytest

from lecture_processor.domains.elearning import model, workbook
from lecture_processor.services import elearning_service


def _draft():
    return {
        'title': 'Balans', 'theme': {'categories': [
            {'id': 'bio', 'name': 'Lijf', 'color': '#3355AA'},
            {'id': 'cat_rest', 'name': ' Rust ', 'color': '#336655'},
        ]},
        'modules': [{'id': 'mod_1', 'title': 'Station', 'domain': 'cat_rest', 'steps': [
            {'id': 'stp_1', 'title': 'Eerste stap', 'blocks': []},
            {'id': 'stp_2', 'title': 'Tweede stap', 'domain': 'cat_rest', 'blocks': [
                {'id': 'blk_balance', 'type': 'balance_scale', 'data': {'factors': [
                    {'id': 'f_a', 'category': 'load', 'label': 'Slaap', 'domain': 'bio'},
                    {'id': 'f_b', 'category': 'resource', 'label': 'Pauze', 'domain': 'cat_rest'},
                ]}},
            ]},
        ]}],
    }


def _block(course):
    return course['modules'][0]['steps'][1]['blocks'][0]


def test_categories_stay_with_the_expedition_through_copy_export_and_participation():
    course = model.validate_authored_expedition(_draft(), academy=True)
    for saved in (course, model.normalize_expedition_payload(course, academy=True),
                  model.normalize_stored_for_export(course, academy=True),
                  model.sanitize_public_expedition({**course, 'id': 'exp_1'})):
        assert saved['theme']['categories'] == [
            {'id': 'bio', 'name': 'Lijf', 'color': '#3355aa'},
            {'id': 'cat_rest', 'name': 'Rust', 'color': '#336655'},
        ]
        station = saved['modules'][0]
        assert station['domain'] == 'cat_rest'
        assert 'domain' not in station['steps'][0]
        assert station['steps'][1]['domain'] == 'cat_rest'
        assert _block(saved)['data']['factors'][1]['domain'] == 'cat_rest'
        assert _block(saved)['data']['otherColor'] == 'coral'
    # Neither a different Academy course nor Lecture Processor recognises a category ID from this course.
    for raw, academy in (({**_draft(), 'theme': {}}, True), (_draft(), False)):
        other = model.validate_authored_expedition(raw, academy=academy)
        assert 'categories' not in other['theme']
        assert other['modules'][0]['domain'] == 'general'
        assert 'domain' not in other['modules'][0]['steps'][1]
        assert _block(other)['data']['factors'][1]['domain'] == 'general'


def test_palette_only_accepts_named_categories_with_plain_colours_and_distinct_known_or_custom_ids():
    draft = _draft()
    draft['theme']['categories'] += [
        {'id': 'cat_rest', 'name': 'Duplicate', 'color': '#999999'},
        {'id': 'cat_1', 'name': 'Empty', 'color': 'transparent'},
        {'id': 'cat_2', 'name': '  ', 'color': '#003344'},
        {'id': 'cat_3', 'name': 'CSS', 'color': '#003344;display:none'},
        {'id': 'cat_[value]', 'name': 'Selector', 'color': '#003344'},
        {'id': 'other', 'name': 'Reserved', 'color': '#003344'}, None,
    ]
    saved = model.validate_authored_expedition(draft, academy=True)
    assert [entry['name'] for entry in saved['theme']['categories']] == ['Lijf', 'Rust']
    draft['theme']['categories'] = [{'id': f'cat_{i}', 'name': str(i), 'color': '#336655'}
                                    for i in range(model.MAX_CUSTOM_CATEGORIES + 1)]
    with pytest.raises(model.CourseSizeLimit):
        model.validate_authored_expedition(draft, academy=True)


def test_personal_items_and_authored_items_keep_their_group_and_points_in_the_workbook():
    course = model.validate_authored_expedition(_draft(), academy=True)
    block = _block(course)
    answer = elearning_service._learner_answer(block, {
        '_v': 2, 'f_a': 3, 'f_b': 1, '_custom': [
            {'id': 'c_1', 'label': 'Thee', 'category': 'resource', 'domain': 'cat_rest', 'score': 5},
            {'id': 'c_2', 'label': 'Storm', 'category': 'load', 'domain': 'cat_missing', 'score': 2},
        ],
    })
    assert [item['domain'] for item in answer['_custom']] == ['cat_rest', 'other']
    rows = list(workbook._Reader(course).scales([{'answers': {block['id']: answer}}]))
    values = {row[1]: (row[3], row[-1]) for row in rows[1:]}
    assert values['Slaap'] == ('Lijf', 3)
    assert values['Pauze'] == ('Rust', 1)
    assert values['Thee'] == ('Rust', 5)
    assert values['Storm'][1] == 2
