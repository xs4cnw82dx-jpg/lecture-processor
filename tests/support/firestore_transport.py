"""A real Firestore client whose network calls are answered in this process.

Queries are built and encoded by the SDK exactly as in production; the test prepares the
documents each query returns and inspects the requests that were sent.
"""
from types import SimpleNamespace

from google.api_core.exceptions import DeadlineExceeded, InternalServerError, ServiceUnavailable
from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore
from google.cloud.firestore_v1 import _helpers
from google.cloud.firestore_v1.types import (
    AggregationResult, BatchGetDocumentsResponse, CommitResponse, Document, RunAggregationQueryResponse, RunQueryResponse,
)

PROJECT = 'demo-academy'
# The SDK resumes a broken query stream only for these errors, as the production transport does.
_RESUMED = (DeadlineExceeded, InternalServerError, ServiceUnavailable)


class FirestoreTransport:
    def __init__(self):
        self.client = firestore.Client(project=PROJECT, credentials=AnonymousCredentials())
        self.client._firestore_api_internal = self
        self.queries, self.commits, self.batch_gets = [], [], []
        self._answers, self._counts, self._documents = [], [], {}
        retry = SimpleNamespace(_predicate=lambda error: isinstance(error, _RESUMED))
        self._transport = SimpleNamespace(run_query=SimpleNamespace(_retry=retry))

    def answer(self, collection, documents=(), *, fail_with=None, fail_after=0):
        """The next query returns these {id: fields}; with fail_with, it fails after fail_after documents."""
        self._answers.append((collection, dict(documents), fail_with, fail_after))

    def answer_count(self, value):
        self._counts.append(value)

    def store(self, documents):
        """Documents that reads by path find: {path: fields}."""
        self._documents.update(documents)

    def batch_get_documents(self, request, **_options):
        self.batch_gets.append(request)
        prefix = f'projects/{PROJECT}/databases/(default)/documents/'
        for name in request['documents']:
            fields = self._documents.get(name.removeprefix(prefix))
            yield (BatchGetDocumentsResponse(missing=name) if fields is None else
                   BatchGetDocumentsResponse(found=Document(name=name, fields=_helpers.encode_dict(fields))))

    def run_query(self, request, **_options):
        self.queries.append(request['structured_query'])
        collection, documents, error, fail_after = self._answers.pop(0)
        prefix = f'projects/{PROJECT}/databases/(default)/documents/{collection}/'

        def responses():
            for index, (doc_id, fields) in enumerate(documents.items()):
                if error is not None and index == fail_after:
                    raise error
                yield RunQueryResponse(document=Document(name=prefix + doc_id, fields=_helpers.encode_dict(fields)))
            if error is not None and fail_after >= len(documents):
                raise error
        return responses()

    def run_aggregation_query(self, request, **_options):
        self.queries.append(request['structured_aggregation_query'].structured_query)
        value = _helpers.encode_value(self._counts.pop(0))
        return iter([RunAggregationQueryResponse(result=AggregationResult(aggregate_fields={'field_1': value}))])

    def commit(self, request, **_options):
        self.commits.append(request['writes'])
        return CommitResponse()

    def filters(self, index=-1):
        """[(field, operator, value)] of a sent query."""
        where = self.queries[index].where
        found = list(where.composite_filter.filters) if where.composite_filter.filters else [where]
        return [(item.field_filter.field.field_path, item.field_filter.op.name,
                 _helpers.decode_value(item.field_filter.value, self.client)) for item in found if item.field_filter.field.field_path]

    def selected(self, index=-1):
        return [field.field_path for field in self.queries[index].select.fields]
