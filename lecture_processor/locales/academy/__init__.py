"""The Academy message catalog shared by the interface and downloaded workbooks."""
from functools import lru_cache
import json
from pathlib import Path


LANGUAGES = ('nl', 'de')


@lru_cache(maxsize=len(LANGUAGES))
def catalog(language):
    if language not in LANGUAGES:
        raise ValueError('Unsupported Academy language')
    return json.loads(Path(__file__).with_name(language + '.json').read_text(encoding='utf-8'))
