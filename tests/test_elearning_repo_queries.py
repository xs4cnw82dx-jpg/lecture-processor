"""The real e-learning query layer against an in-process Firestore transport."""
from google.api_core.exceptions import FailedPrecondition
from google.cloud.firestore_v1.types import BeginTransactionResponse
import pytest

from lecture_processor.repositories.elearning_repo import ElearningStore
from tests.support.firestore_transport import FirestoreTransport


@pytest.fixture()
def firestore():
    transport = FirestoreTransport()
    return transport, ElearningStore(transport.client)


def test_a_listing_sends_its_filter_projection_and_limit_and_restores_nested_lists(firestore):
    transport, store = firestore
    transport.answer('elearning_responses', {'r1': {'answers': {'rank': [{'_el_list': ['a', 'b']}]}}})
    rows = store.list('elearning_responses', 'expedition_id', 'exp_1', limit=5, fields=['answers'])
    assert rows == [{'answers': {'rank': [['a', 'b']]}, '_id': 'r1'}]
    assert transport.filters() == [('expedition_id', 'EQUAL', 'exp_1')]
    assert transport.selected() == ['answers'] and transport.queries[-1].limit == 5
    transport.answer('elearning_expeditions', {'c1': {'title': 'Gedeeld'}})
    assert store.list('elearning_expeditions', 'member_emails', 'a@example.test', 'array_contains', limit=None)[0]['_id'] == 'c1'
    assert transport.filters() == [('member_emails', 'ARRAY_CONTAINS', 'a@example.test')]
    assert transport.queries[-1].limit is None


def test_report_sessions_are_read_for_a_period_and_one_statistics_generation(firestore):
    transport, store = firestore
    transport.answer('elearning_responses', {
        'now': {'started_at': 150, 'statisticsScope': 'gen-2'},
        'before_reset': {'started_at': 160, 'statisticsScope': 'gen-1'},
    })
    rows = list(store.dashboard_sessions('exp_1', 100, 200, ['started_at'], generation='gen-2'))
    assert rows == [{'started_at': 150, 'statisticsScope': 'gen-2'}]
    assert transport.filters() == [('expedition_id', 'EQUAL', 'exp_1'), ('started_at', 'GREATER_THAN_OR_EQUAL', 100),
                                   ('started_at', 'LESS_THAN', 200)]
    assert transport.selected() == ['started_at', 'statisticsScope']


def test_a_missing_period_index_falls_back_to_the_course_index(firestore):
    transport, store = firestore
    transport.answer('elearning_responses', fail_with=FailedPrecondition('The query requires an index. Create it here.'))
    transport.answer('elearning_responses', {
        'early': {'started_at': 50}, 'inside': {'started_at': 120}, 'late': {'started_at': 200},
    })
    assert list(store.dashboard_sessions('exp_1', 100, 200, ['started_at'])) == [{'started_at': 120, '_id': 'inside'}]
    assert transport.filters() == [('expedition_id', 'EQUAL', 'exp_1')]


@pytest.mark.parametrize('error, fail_after', [
    (FailedPrecondition('The query requires an index.'), 1),  # Some sessions were already returned.
    (FailedPrecondition('The transaction was aborted.'), 0),  # Not about an index.
])
def test_other_query_failures_are_not_hidden(firestore, error, fail_after):
    transport, store = firestore
    transport.answer('elearning_responses', {'a': {'started_at': 120}, 'b': {'started_at': 130}},
                     fail_with=error, fail_after=fail_after)
    with pytest.raises(FailedPrecondition):
        list(store.dashboard_sessions('exp_1', 100, 200, ['started_at']))
    assert len(transport.queries) == 1


def test_a_count_is_answered_by_the_index(firestore):
    transport, store = firestore
    transport.answer_count(7)
    assert store.count('elearning_responses', [('expedition_id', '==', 'exp_1'), ('completed', '==', True)]) == 7
    assert transport.filters() == [('expedition_id', 'EQUAL', 'exp_1'), ('completed', 'EQUAL', True)]


@pytest.mark.parametrize(('scope', 'has_results'), [
    (('expedition_id', 'exp_1'), False),
    (('statisticsScope', 'reset-2'), True),
])
def test_group_removal_checks_at_most_one_document_name_in_its_transaction(firestore, monkeypatch, scope, has_results):
    transport, store = firestore
    transaction = b'group-removal'
    monkeypatch.setattr(transport, 'begin_transaction',
                        lambda **kw: BeginTransactionResponse(transaction=transaction), raising=False)
    run_query = transport.run_query

    def query(request, **options):
        assert request['transaction'] == transaction
        return run_query(request, **options)

    monkeypatch.setattr(transport, 'run_query', query)
    transport.answer('elearning_responses', {'match': {}} if has_results else {})
    assert store.atomic(lambda unit: unit.group_has_responses(scope, 'west')) is has_results
    assert transport.filters() == [(scope[0], 'EQUAL', scope[1]), ('cohort', 'EQUAL', 'west')]
    assert transport.selected() == ['__name__'] and transport.queries[-1].limit == 1


def test_many_deletions_go_in_batches_of_at_most_450(firestore):
    transport, store = firestore
    store.delete_many([f'elearning_responses/r{n}' for n in range(1000)])
    assert [len(writes) for writes in transport.commits] == [450, 450, 100]
    assert all(write.delete.endswith(f'/elearning_responses/r{n}')
               for n, write in enumerate(write for writes in transport.commits for write in writes))


def test_several_documents_are_read_in_one_request_and_a_missing_one_is_none(firestore):
    transport, store = firestore
    transport.store({'academy_drawings/tek_a': {'markupHash': 'abc'}})
    found = store.get_many(['academy_drawings/tek_a', 'academy_drawings/tek_weg', 'academy_drawings/tek_a'],
                           fields=['markupHash'])
    assert found == {'academy_drawings/tek_a': {'markupHash': 'abc'}, 'academy_drawings/tek_weg': None}
    [request] = transport.batch_gets
    assert [name.rpartition('/documents/')[2] for name in request['documents']] == ['academy_drawings/tek_a', 'academy_drawings/tek_weg']
    assert list(request['mask'].field_paths) == ['markupHash']
    assert store.get_many([]) == {} and len(transport.batch_gets) == 1


def test_a_listing_can_ask_for_several_values_of_one_field(firestore):
    transport, store = firestore
    transport.answer('academy_drawings', {'tek_a': {'markupHash': 'abc'}})
    assert store.list('academy_drawings', 'markupHash', ['abc', 'def'], 'in', limit=None)[0]['_id'] == 'tek_a'
    assert transport.filters() == [('markupHash', 'IN', ['abc', 'def'])]


def test_results_batch_courses_on_the_same_calendar_bounds_with_a_read_limit(firestore):
    transport, store = firestore
    transport.answer('elearning_responses', {'r': {'expedition_id': 'a', 'started_at': 101}})
    fields = ['expedition_id', 'started_at', 'statisticsScope']
    rows = list(store.dashboard_periods(['a', 'b'], 100, 200, fields, limit=34))
    assert rows == [{'expedition_id': 'a', 'started_at': 101}]
    assert transport.filters() == [('expedition_id', 'IN', ['a', 'b']), ('started_at', 'GREATER_THAN_OR_EQUAL', 100),
                                   ('started_at', 'LESS_THAN', 200)]
    assert transport.selected() == fields and transport.queries[-1].limit == 34


def test_results_fallback_keeps_the_course_filter_and_never_silently_truncates(firestore):
    transport, store = firestore
    docs = {'early': {'started_at': 50}, 'inside': {'started_at': 120}, 'late': {'started_at': 200}}
    for limit in [3, 2]:
        transport.answer('elearning_responses', fail_with=FailedPrecondition('The query requires an index.'))
        transport.answer('elearning_responses', docs)
        rows = store.dashboard_periods(['a', 'b'], 100, 200, ['started_at'], limit=limit)
        if limit == 3:
            assert list(rows) == [{'started_at': 120, '_id': 'inside'}]
        else:
            with pytest.raises(FailedPrecondition):
                list(rows)
        assert transport.filters() == [('expedition_id', 'IN', ['a', 'b'])]
        assert transport.queries[-1].limit == limit + 1


@pytest.mark.parametrize('before', [None, '2026-03-08T00510000', '2026-03-08'])
def test_version_read_uses_the_course_index_and_a_bounded_projection(firestore, before):
    transport, store = firestore
    transport.answer('elearning_versions', {'exp_1_2026-03-07': {'day': '2026-03-07'}})
    rows = store.version_page('exp_1', before=before, limit=12, fields=['day', 'savedAt'])
    assert rows == [{'day': '2026-03-07', '_id': 'exp_1_2026-03-07'}]
    [query] = transport.queries
    assert transport.selected() == ['day', 'savedAt'] and query.limit == 12
    assert not transport.filters()
    # Firestore's descending single-field index breaks ties by descending document name.
    assert [(order.field.field_path, order.direction.name) for order in query.order_by] == [
        ('expedition_id', 'DESCENDING'), ('__name__', 'DESCENDING'),
    ]
    for cursor, suffix in [(query.start_at, before or '~'), (query.end_at, '')]:
        course, version = cursor.values
        assert course.string_value == 'exp_1'
        assert version.reference_value.endswith('/elearning_versions/exp_1_' + suffix)
    assert not query.start_at.before and query.end_at.before
