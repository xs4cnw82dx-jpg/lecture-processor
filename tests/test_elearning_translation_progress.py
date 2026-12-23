"""The editor and the server leave the same text out of the translation progress."""
from lecture_processor.domains.elearning import model


def test_the_editor_and_the_server_leave_out_the_same_unshown_text():
    course = {'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'], 'startPage': model.normalize_expedition_payload({})['startPage'],
              'modules': [{'id': 'm', 'title': {'nl': 'M', 'de': '', 'en': ''}, 'subtitle': {}, 'milestoneMessage': {},
                           'steps': [{'id': 's', 'title': {'nl': 'S', 'de': '', 'en': ''}, 'blocks': [
                               {'id': 'b', 'type': 'reflection', 'data': {'helperNote': {'nl': 'Notitie', 'de': '', 'en': ''}}}]}]}]}
    academy_rows = model.extract_translation_rows(course, 'nl', 'de', canonical_source=True)
    assert not any(row['key'].endswith('.helperNote') for row in academy_rows)
    # Lecture Processor keeps its own count.
    assert any(row['key'].endswith('.helperNote') for row in model.extract_translation_rows(course, 'nl', 'de'))
    assert model.compute_language_coverage(course)['de']['total'] == len(academy_rows) + 1
    assert model.compute_language_coverage(course, canonical_source=True)['de']['total'] == len(academy_rows)
