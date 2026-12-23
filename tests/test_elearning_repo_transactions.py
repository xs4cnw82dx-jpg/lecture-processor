"""Course changes through the real Firestore client: every read and write of a change belongs to one transaction."""
from google.cloud.firestore_v1 import _helpers
from google.cloud.firestore_v1.types import BeginTransactionResponse

from lecture_processor.repositories.elearning_repo import ElearningStore
from tests.support.firestore_transport import FirestoreTransport

COURSE = 'elearning_expeditions/exp_1'


def _store():
    transport = FirestoreTransport()
    transport.begin_transaction = lambda request, **_options: BeginTransactionResponse(transaction=b'change')
    return transport, ElearningStore(transport.client)


def test_a_document_is_read_with_only_the_fields_that_were_asked_for():
    transport, store = _store()
    transport.store({COURSE: {'title': 'Pijn begrijpen', 'steps': [{'_el_list': ['a', 'b']}]}})
    assert store.get(COURSE) == {'title': 'Pijn begrijpen', 'steps': [['a', 'b']]}
    assert store.get('elearning_expeditions/exp_unknown') is None
    store.get(COURSE, fields=['title'])
    assert list(transport.batch_gets[-1]['mask'].field_paths) == ['title']


def test_a_change_commits_its_writes_together_and_only_the_fields_it_names():
    transport, store = _store()
    transport.store({COURSE: {'title': 'Pijn begrijpen', 'members': {'a@example.test': 'edit'}, 'lease': {'token': 'x'}}})
    transport.answer('elearning_assets', {'ast_1': {'uploaded_by': 'owner'}})

    def change(unit):
        course = unit.get(COURSE)
        assets = unit.list('elearning_assets', 'expedition_id', 'exp_1', limit=5)
        assert unit.get('elearning_expeditions/exp_unknown') is None
        unit.update_fields(COURSE, {'title': 'Nieuwe titel'}, remove=['lease'])
        unit.put('elearning_grants/grt_1', {'expedition_id': 'exp_1'})
        unit.delete('elearning_assets/' + assets[0]['_id'])
        return course['title']

    assert store.atomic(change) == 'Pijn begrijpen'
    assert {read['transaction'] for read in transport.batch_gets} == {b'change'}
    [writes] = transport.commits
    updated, added, removed = writes
    assert updated.update.name.endswith('/' + COURSE)
    assert set(updated.update_mask.field_paths) == {'title', 'lease'}
    assert _helpers.decode_dict(updated.update.fields, transport.client) == {'title': 'Nieuwe titel'}
    assert added.update.name.endswith('/elearning_grants/grt_1')
    assert removed.delete.endswith('/elearning_assets/ast_1')


def test_queries_in_a_course_change_use_the_same_transaction_as_point_reads(monkeypatch):
    transport, store = _store()
    transport.store({COURSE: {'title': 'Samen'}})
    transport.answer('elearning_assets', {'asset': {'expedition_id': 'exp_1'}})
    requests = []
    original = transport.run_query

    def observe(request, **options):
        requests.append(request)
        return original(request, **options)

    monkeypatch.setattr(transport, 'run_query', observe)

    def change(unit):
        course = unit.get(COURSE)
        assets = unit.list('elearning_assets', 'expedition_id', 'exp_1')
        unit.update_fields(COURSE, {'asset_count': len(assets)})
        return course['title'], [row['_id'] for row in assets]

    assert store.atomic(change) == ('Samen', ['asset'])
    [query], [read] = requests, transport.batch_gets
    assert query['transaction'] == read['transaction'] == b'change'
