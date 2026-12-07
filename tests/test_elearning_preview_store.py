import pytest

from scripts.elearning_preview_store import MemoryStore


@pytest.mark.parametrize('transaction', [False, True])
def test_field_masks_apply_after_filter_and_limit_and_preserve_document_ids(transaction):
    db = MemoryStore()
    db.put('items/first', {'active': False, 'meta': {'name': 'Other'}})
    db.put('items/second', {'active': True, 'meta': {'name': 'Sun', 'variant': 'round'}, 'private': 'server'})
    fields = ['meta.name', 'missing', 'private.missing']
    def read(store):
        expected = {'meta': {'name': 'Sun'}}
        assert store.get('items/second', fields=fields) == expected
        assert store.get_many(['items/second', 'items/missing'], fields=fields) == {
            'items/second': expected, 'items/missing': None}
        assert list(store.stream('items', 'active', True, limit=1, fields=fields)) == [{**expected, '_id': 'second'}]
        assert store.list('items', 'meta.name', 'Sun', fields=['missing']) == [{'_id': 'second'}]
        assert store.get('items/second')['meta']['variant'] == 'round'
    db.atomic(read) if transaction else read(db)
