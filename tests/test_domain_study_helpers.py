from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from pypdf import PdfReader

from lecture_processor.domains.study import audio
from lecture_processor.domains.study import export
from lecture_processor.domains.study import interview_coding
from lecture_processor.domains.study import progress


def test_progress_summary_counts_due_cards_and_streak():
    progress_data = {
        'daily_goal': 25,
        'timezone': 'UTC',
        'streak_data': {
            'last_study_date': '2026-01-02',
            'current_streak': 4,
            'daily_progress_date': '2026-01-02',
            'daily_progress_count': 6,
        },
    }
    card_state_maps = [
        {
            'fc_1': {
                'seen': 1,
                'correct': 1,
                'wrong': 0,
                'interval_days': 2,
                'next_review_date': '2026-01-01',
                'last_review_date': '2026-01-01',
                'difficulty': 'easy',
            },
            'q_1': {
                'seen': 1,
                'correct': 1,
                'wrong': 0,
                'interval_days': 2,
                'next_review_date': '2026-01-01',
                'last_review_date': '2026-01-01',
                'difficulty': 'easy',
            },
        }
    ]

    summary = progress.compute_study_progress_summary(
        progress_data,
        card_state_maps,
        base_now=datetime(2026, 1, 2, 12, 0, tzinfo=timezone.utc),
        runtime=SimpleNamespace(),
    )

    assert summary == {
        'daily_goal': 25,
        'current_streak': 4,
        'today_progress': 6,
        'due_today': 1,
    }


def test_progress_helpers_count_viewed_cards_as_familiar_and_due():
    cleaned = progress.sanitize_card_state_entry(
        {
            'flip_count': 1,
            'last_action': 'retry',
            'difficulty': 'hard',
            'max_interval_days': 21,
        },
        runtime=SimpleNamespace(),
    )

    assert cleaned == {
        'seen': 0,
        'correct': 0,
        'wrong': 0,
        'level': 'familiar',
        'interval_days': 0,
        'max_interval_days': 21,
        'next_review_date': '',
        'last_review_date': '',
        'difficulty': 'hard',
        'last_action': 'retry',
        'flip_count': 1,
        'write_count': 0,
    }

    summary = progress.compute_study_progress_summary(
        {'daily_goal': 10, 'timezone': 'UTC', 'streak_data': {}},
        [{'fc_1': cleaned}],
        base_now=datetime(2026, 3, 22, 12, 0, tzinfo=timezone.utc),
        runtime=SimpleNamespace(),
    )

    assert summary['due_today'] == 1


def test_progress_device_counters_sum_distinct_devices_and_dedupe_retries():
    server = {
        'seen': 2,
        'correct': 2,
        'device_counters': {
            'browser-a': {'seen': 2, 'correct': 2},
        },
        'last_review_date': '2026-07-18',
        'updated_at': 100,
    }
    incoming = {
        'seen': 3,
        'correct': 2,
        'wrong': 1,
        'device_counters': {
            'browser-b': {'seen': 3, 'correct': 2, 'wrong': 1},
        },
        'last_review_date': '2026-07-19',
        'updated_at': 200,
    }

    merged = progress.merge_card_state_entries(server, incoming, runtime=SimpleNamespace())
    retried = progress.merge_card_state_entries(merged, incoming, runtime=SimpleNamespace())

    assert merged['seen'] == 5
    assert merged['correct'] == 4
    assert merged['wrong'] == 1
    assert merged['device_counters']['browser-a']['seen'] == 2
    assert merged['device_counters']['browser-b']['seen'] == 3
    assert retried['seen'] == 5


def test_daily_progress_device_counters_sum_devices_and_dedupe_retries():
    server = {
        'last_study_date': '2026-07-19',
        'current_streak': 3,
        'daily_progress_date': '2026-07-19',
        'daily_progress_count': 2,
        'daily_progress_by_device': {'2026-07-19': {'browser-a': 2}},
    }
    incoming = {
        'last_study_date': '2026-07-19',
        'current_streak': 3,
        'daily_progress_date': '2026-07-19',
        'daily_progress_count': 4,
        'daily_progress_by_device': {'2026-07-19': {'browser-b': 4}},
    }

    merged = progress.merge_streak_data(server, incoming, runtime=SimpleNamespace())
    retried = progress.merge_streak_data(merged, incoming, runtime=SimpleNamespace())

    assert merged['daily_progress_count'] == 6
    assert merged['daily_progress_by_device']['2026-07-19'] == {
        'browser-a': 2,
        'browser-b': 4,
    }
    assert retried['daily_progress_count'] == 6


def test_same_day_streak_sync_cannot_lower_the_server_streak():
    server = {'last_study_date': '2026-11-13', 'current_streak': 7}
    incoming = {'last_study_date': '2026-11-13', 'current_streak': 1}

    merged = progress.merge_streak_data(server, incoming, runtime=SimpleNamespace())
    retried = progress.merge_streak_data(merged, incoming, runtime=SimpleNamespace())

    assert merged['last_study_date'] == '2026-11-13'
    assert merged['current_streak'] == 7
    assert retried['current_streak'] == 7


def test_a_reset_streak_does_not_come_back_from_another_device():
    runtime = SimpleNamespace()
    today = {'daily_progress_date': '2026-12-30', 'daily_progress_count': 9, 'daily_progress_by_device': {'2026-12-30': {'phone': 9}}}
    old, reset = {'last_study_date': '2026-12-30', 'current_streak': 12, **today}, {'reset_at': 1000, **today}

    for merged in (progress.merge_streak_data(old, reset, runtime=runtime), progress.merge_streak_data(reset, old, runtime=runtime)):
        assert (merged['current_streak'], merged['last_study_date'], merged['reset_at']) == (0, '', 1000)
        # What was answered today stays.
        assert merged['daily_progress_count'] == 9
        # Studying again starts at one, also when the old browser syncs once more.
        again = progress.merge_streak_data(merged, {'last_study_date': '2026-12-31', 'current_streak': 1, 'reset_at': 1000}, runtime=runtime)
        assert progress.merge_streak_data(again, {'last_study_date': '2026-12-31', 'current_streak': 13}, runtime=runtime)['current_streak'] == 1
    assert 'reset_at' not in progress.merge_streak_data(old, old, runtime=runtime)


def test_a_reset_card_does_not_come_back_from_another_device():
    runtime = SimpleNamespace()
    old = {'seen': 5, 'correct': 5, 'interval_days': 20, 'last_review_date': '2026-12-01', 'next_review_date': '2026-12-21', 'updated_at': 500}
    reset = {'reset_at': 1000}

    for merged in (progress.merge_card_state_entries(old, reset, runtime=runtime), progress.merge_card_state_entries(reset, old, runtime=runtime)):
        assert (merged['seen'], merged['level'], merged['next_review_date'], merged['reset_at']) == (0, 'new', '', 1000)
        studied = progress.merge_card_state_entries(merged, {'seen': 1, 'correct': 1, 'interval_days': 2, 'reset_at': 1000, 'updated_at': 1500}, runtime=runtime)
        assert (studied['seen'], studied['reset_at']) == (1, 1000)
        assert progress.merge_card_state_entries(studied, old, runtime=runtime)['seen'] == 1
    assert progress.count_due_cards_in_state({'fc_0': reset}, '2026-12-31', runtime=runtime) == 0
    assert 'reset_at' not in progress.merge_card_state_entries(old, old, runtime=runtime)


def test_turning_a_card_on_a_device_with_an_old_copy_keeps_the_newer_review():
    runtime = SimpleNamespace()
    old = {'seen': 3, 'correct': 3, 'interval_days': 7, 'last_review_date': '2026-12-24', 'next_review_date': '2026-12-31', 'last_action': 'good',
           'device_counters': {'laptop': {'seen': 3, 'correct': 3}}, 'updated_at': 1000}
    # The phone knew the old copy and rated the card. After that the laptop, still with the old copy, only turned it.
    rated = {'seen': 4, 'correct': 4, 'interval_days': 13, 'last_review_date': '2026-12-31', 'next_review_date': '2027-01-13', 'last_action': 'easy',
             'difficulty': 'easy', 'device_counters': {**old['device_counters'], 'phone': {'seen': 1, 'correct': 1}}, 'updated_at': 2000}
    turned = {**old, 'flip_count': 1, 'device_counters': {'laptop': {'seen': 3, 'correct': 3, 'flip_count': 1}}}

    for merged in (progress.merge_card_state_entries(rated, turned, runtime=runtime), progress.merge_card_state_entries(turned, rated, runtime=runtime)):
        assert (merged['interval_days'], merged['next_review_date'], merged['last_action'], merged['difficulty']) == (13, '2027-01-13', 'easy', 'easy')
        assert (merged['seen'], merged['flip_count'], merged['updated_at']) == (4, 1, 2000)
        # The next rating on the laptop is the newest, so that one decides.
        again = progress.merge_card_state_entries(merged, {**turned, 'interval_days': 1, 'next_review_date': '2026-12-31', 'last_action': 'retry', 'updated_at': 3000}, runtime=runtime)
        assert (again['interval_days'], again['last_action']) == (1, 'retry')


def test_audio_storage_round_trip_and_persist(tmp_path):
    root = tmp_path / 'uploads' / 'study_audio'
    runtime = SimpleNamespace(
        STUDY_AUDIO_RELATIVE_DIR='study_audio',
        STUDY_AUDIO_ROOT=str(root),
        UPLOAD_FOLDER=str(tmp_path / 'uploads'),
        time=SimpleNamespace(time=lambda: 123.0),
        logger=SimpleNamespace(warning=lambda *args, **kwargs: None),
    )

    assert audio.normalize_audio_storage_key('../etc/passwd', runtime=runtime) == ''

    source_path = tmp_path / 'input.mp3'
    source_path.write_bytes(b'abc123')

    key = audio.persist_audio_for_study_pack('job-1', str(source_path), runtime=runtime)
    assert key == 'study_audio/job-1.mp3'

    saved_path = audio.resolve_audio_storage_path_from_key(key, runtime=runtime)
    assert saved_path
    assert (root / 'job-1.mp3').exists()
    assert audio.infer_audio_storage_key_from_path(saved_path, runtime=runtime) == key
    assert audio.audio_storage_key_has_file(key, runtime=runtime) is True
    assert audio.pack_audio_file_exists({'audio_storage_key': key}, runtime=runtime) is True

    (root / 'job-1.mp3').unlink()
    assert audio.audio_storage_key_has_file(key, runtime=runtime) is False
    assert audio.pack_audio_file_exists({'audio_storage_key': key}, runtime=runtime) is False


def test_export_helpers_handle_dates_markdown_and_html():
    assert export.normalize_exam_date('2026-12-31') == '2026-12-31'
    with pytest.raises(ValueError):
        export.normalize_exam_date('31-12-2026')

    html_value = export.markdown_inline_to_pdf_html('**Bold** *Italic* <x>')
    assert '<b>Bold</b>' in html_value
    assert '<i>Italic</i>' in html_value
    assert '&lt;x&gt;' in html_value

    doc = export.markdown_to_docx('# Title\n\n- Item one')
    assert len(doc.paragraphs) >= 2


@pytest.mark.parametrize(('markdown', 'text', 'font'), [
    ('***Osmosis***', 'Osmosis', '/Helvetica-BoldOblique'),
    ('The ***key term*** here', 'The key term here', '/Helvetica-BoldOblique'),
    ('**Bold with *italic* inside**', 'Bold with italic inside', '/Helvetica-BoldOblique'),
    ('*Italic with **bold** inside*', 'Italic with bold inside', '/Helvetica-BoldOblique'),
    # Markers that overlap instead of nesting stay readable; nothing may be lost.
    ('**one*two**three*', 'one*twothree*', '/Helvetica-Bold'),
    ('2*3 and **4*5**', '2*3 and 4*5', '/Helvetica-Bold'),
])
def test_study_pack_pdf_accepts_combined_bold_and_italic_everywhere(markdown, text, font):
    pack = {
        'title': markdown,
        'notes_markdown': f'# {markdown}\n- {markdown}\n1. {markdown}\n\n{markdown}',
        'flashcards': [{'front': markdown, 'back': markdown}],
        'test_questions': [{'question': markdown, 'options': [markdown], 'answer': markdown, 'explanation': markdown}],
    }

    pages = PdfReader(export.build_study_pack_pdf(pack, runtime=object())).pages

    # Title, four note lines, two card sides, question, option and explanation.
    assert ' '.join(' '.join(page.extract_text() for page in pages).split()).count(text) == 10
    assert font in {ref['/BaseFont'] for page in pages for ref in page['/Resources']['/Font'].values()}


def test_annotated_notes_html_exports_to_pdf():
    pdf_buffer = export.build_annotated_notes_pdf(
        'Neurology Notes',
        '<h1>Overview</h1><p><mark data-hl="yellow">Migraine</mark> overview paragraph.</p><ul><li>Primary symptom</li><li><mark data-hl="blue">Secondary</mark> detail</li></ul>',
    )

    pdf_bytes = pdf_buffer.getvalue()

    assert pdf_bytes.startswith(b'%PDF-')
    assert len(pdf_bytes) > 800


def test_interview_coding_parses_segments_and_ai_payload():
    transcript = "00:01 - Speaker A - We need better follow-up care.\n00:12 - Speaker B - Follow-up is hard at home."
    segments = interview_coding.parse_transcript_segments(transcript)

    assert segments[0]["segment_id"] == "seg-1"
    assert segments[0]["speaker"] == "Speaker A"
    assert transcript[segments[0]["start_offset"]:segments[0]["end_offset"]] == "We need better follow-up care."

    payload = interview_coding.sanitize_ai_coding_payload(
        """
        {
          "codes": [{"temp_id": "c1", "name": "Follow-up care", "description": "Care after the appointment", "color": "teal"}],
          "quotations": [{"segment_id": "seg-1", "quote": "better follow-up care", "code_refs": ["c1"], "comment": "important barrier"}]
        }
        """,
        transcript,
        segments,
    )

    assert payload["error"] is None
    assert payload["codes"][0]["name"] == "Follow-up care"
    assert payload["quotations"][0]["text"] == "better follow-up care"
    assert payload["quotations"][0]["code_refs"] == ["c1"]


def test_interview_coding_validates_multiple_code_quotation_and_pdf():
    transcript = "00:01 - Speaker A - Patients want clear guidance."
    code_ids = {"code-1", "code-2"}
    start = transcript.index("Patients")
    end = len(transcript)
    payload = interview_coding.sanitize_quotation_payload(
        {
            "start_offset": start,
            "end_offset": end,
            "code_ids": ["code-1", "code-2"],
            "comment": "two concepts",
        },
        transcript,
        code_ids,
        pack_id="pack-1",
        transcript_key="pack-1:key",
    )

    assert payload["code_ids"] == ["code-1", "code-2"]
    assert payload["text"] == "Patients want clear guidance."

    pdf_buffer = interview_coding.build_interview_coding_pdf(
        "Interview",
        transcript,
        [
            {"code_id": "code-1", "name": "Patient needs", "description": "", "color": "teal"},
            {"code_id": "code-2", "name": "Guidance", "description": "", "color": "amber"},
        ],
        [{**payload, "quotation_id": "q1"}],
    )
    assert pdf_buffer.getvalue().startswith(b"%PDF-")
