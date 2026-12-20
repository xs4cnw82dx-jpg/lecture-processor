"""Formatting is stored separately so titles, answers and translations stay plain text."""

from lecture_processor.domains.elearning.model import normalize_localized, set_localized_text


def test_localized_format_is_limited_to_valid_text_spans():
    good = {'start': 0, 'end': 3, 'style': 7}
    spans = [
        {**good, 'html': '<b>'}, good, {'start': 3, 'end': 5, 'style': 8},
        {'start': 3, 'end': 5, 'style': True}, {'start': 4, 'end': 6, 'style': 2},
        'bad', {'start': 3, 'end': 50, 'style': 2},
    ]
    text = normalize_localized({'nl': 'Dag👋!', '_format': {'nl': spans, 'de': [good], 'other': [good]}})
    assert text == {'nl': 'Dag👋!', 'de': '', 'en': '', '_format': {'nl': [good]}}


def test_translating_text_cannot_transfer_or_erase_other_language_emphasis():
    nl = [{'start': 0, 'end': 3, 'style': 3}]
    de = [{'start': 2, 'end': 4, 'style': 4}]
    text = normalize_localized({'nl': 'Dag', 'de': 'Hallo', '_format': {'nl': nl, 'de': de}})
    set_localized_text(text, 'de', 'Hallo')
    assert text['_format'] == {'nl': nl, 'de': de}
    set_localized_text(text, 'de', 'Guten Tag')
    assert text['_format'] == {'nl': nl}
    set_localized_text(text, 'nl', 'Goedendag')
    assert '_format' not in text
