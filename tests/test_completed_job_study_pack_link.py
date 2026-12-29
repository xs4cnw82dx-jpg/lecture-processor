"""A finished processing job tells the results page which study pack it created."""
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from lecture_processor.domains.ai import pipelines
from lecture_processor.domains.ai.providers.fake import FakeGeminiClient
from lecture_processor.domains.runtime_jobs import store as runtime_jobs_store
from tests.support.failed_job_audio_cleanup import MemoryDatabase

pytestmark = pytest.mark.usefixtures('disable_sentry', 'allow_account_writes')

UID = 'synthetic-student'


@pytest.fixture
def database(core, monkeypatch):
    database = MemoryDatabase()
    client = FakeGeminiClient()
    reply = json.dumps({'title': 'Synthetic note', 'transcript': 'Synthetic transcript.', 'tags': []})
    client.models.generate_content = lambda **_kwargs: SimpleNamespace(text=reply, usage_metadata=None)
    monkeypatch.setattr(core, 'db', database)
    monkeypatch.setattr(core, 'client', client)
    monkeypatch.setattr(core, 'FEATURE_AUDIO_SECTION_SYNC', False)
    monkeypatch.setattr(core, 'convert_audio_to_mp3_with_ytdlp', lambda path: (str(path), False))
    monkeypatch.setattr(core, 'cleanup_files', lambda paths, _remote: [Path(p).unlink(missing_ok=True) for p in paths])
    monkeypatch.setattr(core, 'save_job_log', lambda *_args: None)
    monkeypatch.setattr(core, 'verify_firebase_token', lambda _request: {'uid': UID, 'email': 'student@gmail.com'})
    monkeypatch.setattr(pipelines.study_audio, 'persist_audio_for_study_pack', lambda *_args, **_kwargs: '')
    return database


def _run_worker(core, tmp_path, mode, job_id):
    pdf, audio = tmp_path / 'slides.pdf', tmp_path / 'audio.mp3'
    pdf.write_bytes(b'%PDF-1.4 synthetic')
    audio.write_bytes(b'synthetic audio')
    runtime_jobs_store.set_job(job_id, {
        'status': 'starting', 'step': 0, 'step_description': 'Starting...', 'total_steps': 1,
        'mode': mode, 'user_id': UID, 'study_features': 'none', 'output_language': 'English',
        'study_pack_id': None, 'result': None, 'error': None,
    }, runtime=core)
    worker, inputs = {
        'lecture-notes': (pipelines.process_lecture_notes, (pdf, audio)),
        'slides-only': (pipelines.process_slides_only, (pdf,)),
        'interview': (pipelines.process_interview_transcription, (audio,)),
        'voice-note': (pipelines.process_voice_note, (audio,)),
    }[mode]
    worker(job_id, *map(str, inputs), runtime=core)


@pytest.mark.parametrize('mode', ['lecture-notes', 'slides-only', 'interview', 'voice-note'])
def test_status_of_finished_job_links_to_its_saved_pack(client, core, database, tmp_path, mode):
    job_id = f'linked-{mode}'
    _run_worker(core, tmp_path, mode, job_id)
    [pack] = database.packs()
    assert pack['source_job_id'] == job_id

    finished = client.get(f'/status/{job_id}', headers={'Authorization': 'Bearer dev'}).get_json()
    assert finished['status'] == 'complete'
    assert finished['study_pack_id'] == pack['study_pack_id']

    # Another worker process only has the stored job to answer from.
    core.jobs.clear()
    reloaded = client.get(f'/status/{job_id}', headers={'Authorization': 'Bearer dev'}).get_json()
    assert reloaded['status'] == 'complete'
    assert reloaded['study_pack_id'] == pack['study_pack_id']


def test_job_without_a_saved_pack_has_no_link(client, core, database, tmp_path):
    def refuse_pack(collection):
        if collection == 'study_packs':
            raise RuntimeError('Synthetic pack write failure')

    database.before_write = refuse_pack
    _run_worker(core, tmp_path, 'slides-only', 'unlinked')

    failed = client.get('/status/unlinked', headers={'Authorization': 'Bearer dev'}).get_json()
    assert failed['status'] == 'error'
    assert not failed.get('study_pack_id')
    assert not core.jobs['unlinked'].get('study_pack_id')
