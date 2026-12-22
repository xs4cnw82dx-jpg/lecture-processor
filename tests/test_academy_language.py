"""First-render language, account preferences and learner eligibility in the isolated Studio."""
import json

from lxml import html
import pytest

from lecture_processor.blueprints import academy_language
from lecture_processor.domains.elearning import model
from lecture_processor.services import elearning_service
from scripts.academy_preview import academy_preview
from tests.support.academy_catalog import catalog_messages
from tests.test_elearning_api import MemoryStore


@pytest.fixture()
def studio(tmp_path, monkeypatch):
    with academy_preview(tmp_path / 'synthetic-lang.json') as app:
        store = MemoryStore()
        monkeypatch.setattr(elearning_service, '_store', lambda _runtime: store)
        yield app.test_client(), store


@pytest.mark.parametrize(('cookie', 'locale', 'heading', 'button'), [
    (None, 'nl', 'Inloggen', 'Doorgaan met Google'),
    ('de', 'de', 'Anmelden', 'Mit Google anmelden'),
    ('en', 'nl', 'Inloggen', 'Doorgaan met Google'),
])
def test_signin_renders_in_the_interface_language_before_js(studio, cookie, locale, heading, button):
    client, _ = studio
    if cookie:
        client.set_cookie('xped-language', cookie)
    response = client.get('/inloggen', headers={'Accept-Language': 'de-DE,de;q=0.9'})
    page = html.fromstring(response.data)
    assert page.get('lang') == locale
    assert page.findtext('.//h1') == heading
    assert page.get_element_by_id('academy-google').text_content().strip() == button
    path = f'/academy/messages/{locale}/signin.js'
    versioned, = page.xpath('//script[starts-with(@src, $prefix)]/@src', prefix=path + '?v=')
    script = client.get(path)
    content = catalog_messages(script.text)
    assert content['Create account'] in ('Account aanmaken', 'Konto erstellen')
    # The page names the catalog's content, so that URL may stay cached; the bare URL revalidates.
    cached = client.get(versioned)
    assert cached.data == script.data
    assert cached.headers['Cache-Control'] == 'public, max-age=31536000, immutable'
    assert script.headers['Cache-Control'] == 'public, max-age=0' and script.headers['ETag']
    stale = client.get(path + '?v=outdated')
    assert stale.data == script.data and 'immutable' not in stale.headers['Cache-Control']
    assert 'Clean Blank Canvas (1 empty station)' not in content


def test_language_preference_is_personal_and_cannot_recreate_a_deleted_profile(studio):
    client, store = studio
    endpoint = '/api/academy/preferences'
    auth = {'Authorization': 'Bearer academy-preview-token'}
    assert client.get(endpoint).status_code == 401
    assert client.get(endpoint, headers=auth).json == {'language': None, 'studioAdmin': True}
    store.put('academy_users/studio-owner', {'existing': 'preserved'})
    assert client.put(endpoint, headers=auth, json={'language': 'en'}).status_code == 400
    assert client.put(endpoint, headers=auth, json={'language': 'de'}).status_code == 200
    assert client.get(endpoint, headers=auth).json == {'language': 'de', 'studioAdmin': True}
    assert store.get('academy_users/studio-owner') == {'existing': 'preserved', 'language': 'de'}
    store.delete('academy_users/studio-owner')
    store.put('account_deletions/studio-owner', {'status': 'deleted'})
    assert client.put(endpoint, headers=auth, json={'language': 'nl'}).status_code == 409
    assert store.get('academy_users/studio-owner') is None


def test_sidebar_access_uses_the_verified_account_without_reading_workspace_or_preferences(studio, monkeypatch):
    client, _ = studio
    endpoint = '/api/academy/preferences?fields=studioAdmin'
    def unexpected_store(_runtime):
        pytest.fail('A role-only request opened the course store')
    monkeypatch.setattr(elearning_service, '_store', unexpected_store)
    assert client.get(endpoint).status_code == 401
    assert client.get(endpoint, headers={'Authorization': 'Bearer academy-preview-token'}).json == {'studioAdmin': True}


def test_learners_get_only_complete_reviewed_languages_and_may_request_an_offered_language(studio):
    client, store = studio
    course = model.build_default_expedition('Voorbeeld', 'nl')
    for _, _, loc in model._walk_localized_fields(course):
        if any(loc.get(lang) for lang in model.SUPPORTED_LANGUAGES):
            loc.update(nl='Voorbeeld', de='Beispiel', en='Historical text')
    course.update(id='course', enabledLanguages=['de', 'nl', 'en'], share={'enabled': True, 'token': 'test-lesson'})
    store.put('elearning_expeditions/course', course)
    store.put('elearning_share_index/test-lesson', {'expedition_id': 'course'})
    endpoint = '/start/test-lesson'
    headers = {'Accept-Language': 'de-DE,de;q=0.9'}
    assert html.fromstring(client.get(endpoint, headers=headers).data).get('lang') == 'de'
    assert html.fromstring(client.get(endpoint + '?lang=nl', headers=headers).data).get('lang') == 'nl'
    # Older Studio versions also marked the canonical text when a translation changed.
    # Every Studio save stores a new revision, which the learner copy follows.
    course['startPage']['title']['_review'] = {'nl': True, 'de': True}
    course['revision'] = course.get('revision', 1) + 1
    store.put('elearning_expeditions/course', course)
    response = client.get(endpoint + '?lang=de', headers=headers)
    assert response.status_code == 200
    page = html.fromstring(response.data)
    assert page.get('lang') == 'nl'
    data = json.loads(page.get_element_by_id('academy-initial-course').text)
    assert data['enabledLanguages'] == ['nl']
    assert data['startPage']['title'] == {'nl': 'Voorbeeld'}
    assert store.get('elearning_expeditions/course')['startPage']['title'] == {
        'nl': 'Voorbeeld', 'de': 'Beispiel', 'en': 'Historical text', '_review': {'nl': True, 'de': True},
    }
    course['startPage']['title']['nl'] = ''
    course['revision'] += 1
    store.put('elearning_expeditions/course', course)
    assert client.get(endpoint).status_code == 410


@pytest.mark.parametrize(('source', 'target'), [('nl', 'de'), ('de', 'nl')])
def test_editing_published_course_preserves_source_and_requires_review_of_stale_translation(studio, source, target):
    client, store = studio
    api = '/api/elearning/expeditions'
    auth = {'Authorization': 'Bearer academy-preview-token', 'X-Elearning-Session': 'author-tab'}
    created = client.post(api, json={'title': 'Route', 'defaultLanguage': source}, headers=auth)
    assert created.status_code == 201
    course = created.json['expedition']
    endpoint = f"{api}/{course['id']}"
    token = course['share']['token']
    assert client.post(endpoint + '/sharing', headers=auth,
                       json={'action': 'update_public', 'enabled': True}).status_code == 200
    lease = client.post(endpoint + '/lease', headers=auth, json={'action': 'acquire'}).json['lease_token']

    def save_as(content, edited):
        response = client.put(endpoint, headers=auth, json={
            **content, 'editedLanguage': edited, 'base_revision': content['revision'], 'lease_token': lease,
        })
        assert response.status_code == 200, response.json
        return response.json['expedition']

    def offered():
        response = client.get('/start/' + token + '?lang=' + target)
        assert response.status_code == 200
        page = html.fromstring(response.data)
        payload = json.loads(page.get_element_by_id('academy-initial-course').text)
        assert client.get('/api/elearning/public/' + token).json['expedition'] == payload
        return payload['enabledLanguages']

    assert offered() == [source]
    course['startPage']['title'][target] = 'Vertaling'
    course = save_as(course, target)
    assert source not in course['startPage']['title'].get('_review', {})
    assert offered() == [source]
    card = client.get(api, headers=auth).json['expeditions'][0]['languageCoverage']
    assert card[source]['needsReview'] == 0 and card[source]['translated'] == card[source]['total']
    assert card[target]['translated'] == 7 < card[target]['total']  # title plus six feedback defaults

    # A historical source flag must not hide the course while an author is still translating it.
    path = 'elearning_expeditions/' + course['id']
    historic = store.get(path)
    historic['startPage']['title']['_review'] = {source: True}
    store.put(path, historic)
    assert offered() == [source]
    assert client.get(api, headers=auth).json['expeditions'][0]['languageCoverage'][source]['needsReview'] == 0
    for _, _, field in model._walk_localized_fields(course):
        if field[source]:
            field[target] = 'Vertaling'
    course = save_as(course, target)
    assert '_review' not in course['startPage']['title']
    assert offered() == ['nl', 'de']

    # Editing the source invalidates the translated field, even when written in the translation workspace.
    previous = course['startPage']['title'][source]
    edited = client.post(endpoint + '/translations', headers=auth, json={
        'targetLanguage': source, 'textUpdates': {'startPage.title': 'Gewijzigd'},
        'originals': {'text': {'startPage.title': {'source': previous, 'target': previous}}},
    })
    assert edited.status_code == 200
    assert edited.json['expedition']['startPage']['title']['_review'] == {target: True}
    assert offered() == [source]
    approved = client.post(endpoint + '/translations', headers=auth, json={
        'targetLanguage': target, 'textUpdates': {'startPage.title': 'Vertaling'},
        'originals': {'text': {'startPage.title': {'source': 'Gewijzigd', 'target': 'Vertaling'}}},
    })
    assert approved.status_code == 200
    assert offered() == ['nl', 'de']

    course = approved.json['expedition']
    course['startPage']['title'][source] = 'Laatste versie'
    course = save_as(course, source)
    assert course['startPage']['title']['_review'] == {target: True}
    assert offered() == [source]


def test_every_academy_catalog_key_is_used_and_preserves_its_placeholders():
    """Shared catalog integrity guard. Interaction and first paint are tested separately."""
    import ast
    import re
    from pathlib import Path
    from jinja2 import Environment, nodes

    root = Path(__file__).resolve().parents[1]
    expected = set()
    # roomText is uiText in the language a beamer presents in (academy-slide-view.js).
    token = re.compile(r"""\b(?:uiText|roomText)\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')""")
    for path in (root / 'static/js').glob('*.js'):
        if path.name.startswith(('elearning-', 'academy-', 'xped-')) and not path.name.endswith('.min.js'):
            expected.update(ast.literal_eval(match[1]) for match in token.finditer(path.read_text()))
    parser = Environment()
    for path in (root / 'templates').rglob('*.html'):
        source = path.read_text()
        if 'xped_t(' in source or '_academy_copy.html' in source or 'elearning' in path.relative_to(root / 'templates').parts:
            for call in parser.parse(source).find_all(nodes.Call):
                name = getattr(call.node, 'name', None)
                if ((name == 'tr' and len(call.args) == 1 or name == 'xped_t' and call.args)
                        and isinstance(call.args[0], nodes.Const)):
                    expected.add(call.args[0].value)
                # xped_t_all gives the page the named messages in every language.
                if name == 'xped_t_all':
                    expected.update(arg.value for arg in call.args if isinstance(arg, nodes.Const))

    # The API returns stable English messages shared with LP. Only the Academy UI
    # translates these known messages. An old tab can also receive localized recovery copy directly.
    error_sources = (
        'lecture_processor/domains/elearning/model.py',
        'lecture_processor/domains/elearning/workbook.py',
        'lecture_processor/domains/elearning/workbook_metrics.py',
        'lecture_processor/domains/elearning/reporting.py',
        'lecture_processor/blueprints/academy_collaboration.py',
        'lecture_processor/blueprints/academy_folders.py',
        'lecture_processor/services/academy_accounts.py',
        'lecture_processor/services/academy_versions.py',
        'lecture_processor/services/elearning_service.py',
        'lecture_processor/services/elearning_storage.py',
        'lecture_processor/services/elearning_live.py',
    )
    for path in (root / name for name in error_sources):
        for call in ast.walk(ast.parse(path.read_text())):
            # Workbook captions live in a server-only catalog section. This includes
            # literal keys in mappings used to select the applicable label at export.
            if isinstance(call, ast.Constant) and isinstance(call.value, str) and call.value.startswith('workbook.'):
                expected.add(call.value)
            if not isinstance(call, ast.Call):
                continue
            if getattr(call.func, 'id', None) == 'jsonify':
                for keyword in call.keywords:
                    if keyword.arg == 'error' and isinstance(keyword.value, ast.Constant) and isinstance(keyword.value.value, str):
                        expected.add(keyword.value.value)
            if not call.args:
                continue
            name = getattr(call.func, 'id', None) or getattr(call.func, 'attr', None)
            if name in ('ElearningError', 'academy_translate') and isinstance(call.args[0], ast.Constant) and isinstance(call.args[0].value, str):
                expected.add(call.args[0].value)

    def signature(text):
        parsed = academy_language.compile_message(text)
        if isinstance(parsed, str):
            return (None, set(re.findall(r'\{(\w+)\}', text)))
        branches = {key: set(re.findall(r'\{(\w+)\}', value)) for key, value in parsed['choices'].items()}
        return (parsed['plural'], branches)

    reference = {key: value for group in academy_language.catalog('nl').values() for key, value in group.items()}
    for locale in academy_language.LANGUAGES:
        groups = academy_language.catalog(locale)
        actual = {key: value for group in groups.values() for key, value in group.items()}
        assert sorted(expected - actual.keys()) == [], f'Missing {locale} messages'
        assert sorted(actual.keys() - expected) == [], f'Unused {locale} messages'
        assert len(actual) == sum(map(len, groups.values())), f'Duplicate {locale} messages'
        for key, value in actual.items():
            assert value.strip() and '▁' not in value and '�' not in value, (locale, key, value)
            assert signature(reference[key]) == signature(value), (locale, key, value)
            if not re.fullmatch(r'[a-z][\w.-]*\.[\w.-]+', key):
                assert signature(key) == signature(value), (locale, key, value)


# The model's own texts: course kinds, block names and the like. The course page reads only the list of pictures from
# the model, and the drawings page only its drawings, so neither page shows these.
_MODEL_TEXTS_NOT_SHOWN = frozenset({
    'Action chip selector compiled into printable summary.', 'Advanced', 'Agreement (0–10)', 'Ask a question',
    'Audio Exercise', 'Authentic quote card with optional portrait.', 'Balance Scale (Waage)', 'Balanced guidance',
    'Bio / Psycho / Social / Tip highlight card.', 'Biological explanation', 'Biological heading',
    'Biopsychosocial 3-Station Skeleton (Bio · Psycho · Social)', 'Biopsychosocial Triad', 'Body text',
    'Breathing, pacing, or spoken explanation player.', 'Clean Blank Canvas (1 empty station)',
    'Clean readable explanation or story section.', 'Collapsible academic references drawer.', 'Confidence (0–10)',
    'Confidence Slider', 'Coral Red', 'Custom SVG / Animation Slot', 'Daily impact (0–10)', 'Deep Navy',
    'Description', 'Designer brief', 'Detail', 'Emerald Mint', 'Explain & illustrate', 'Explanation', 'Factor',
    'Feedback', 'Heading', 'Heading & Text', 'Heading of the negative side',
    'Heading of the positive side', 'Helper note', 'High end label', 'Image & Visual',
    'Image description (alt text)', 'Indigo', 'Input placeholder', 'Instruction',
    'Interactive Bio · Psycho · Sociaal explorer.', 'Interactive diagram hotspots with text fallback.',
    'Interactive scale of load and resources.', 'Item', 'Key Takeaway',
    'Large visual percentage or number with bar and source.', 'Load side label', 'Low end label',
    'Mentimeter-style 0–10 belief or readiness scale.', 'model.dataTable', 'model.dataTableHelp', 'model.imageCards',
    'model.imageCardsHelp', 'model.imageChoice', 'model.imageChoiceHelp', 'model.profileForm',
    'model.profileFormHelp', 'model.statementFlip', 'model.statementFlipHelp',
    'Modern accessible Feit of Fabel reveal card.', 'Multiple Choice / Poll',
    'Myth vs. Fact', 'Negative statement', 'Open Reflection', 'Option', 'Order personal values, activities, or coping tips.',
    'Overload guidance', 'Pain education tools', 'Patient / Expert Story', 'Personal Mini-Plan', 'Pin',
    'Pin on Image', 'Positive counterpart', 'Priority Ranking', 'Privacy-friendly embed with optional start/end timestamps.', 'Prompt',
    'Psychological explanation', 'Psychological heading', 'Question',
    'Quick 1–3 word associations with optional peer cloud.', 'Quote', 'Readiness to try (0–10)',
    'Ready-to-preview pilot with a filled Myth vs. Fact, explainer step, balance scale, and mini-plan.', 'Reference',
    'Reserve a stage for a coding agent SVG/animation or pick a built-in pain animation.', 'Resources side label',
    'Scientific Sources', 'Side panel heading', 'Side panel text',
    'Single or multi-select with optional peer stats & feedback.', 'Social explanation', 'Social heading',
    'Source label', 'Speaker role', 'Start from scratch with one neutral station and one blank step.',
    'Stat & Bar Highlight', 'Statement', 'Station 1 (Bio) · Opening question, video & reflection',
    'Station 1 · Blank starter step', 'Station 1 · Myth vs. Fact, video & reflection',
    'Station 2 (Psycho) · BPS overview, slider & sources', 'Station 2 · Balance scale & personal mini-plan',
    'Station 3 (Social) · Balance scale & mini-plan', 'Subtitle', 'Suggestion',
    'Three pre-structured BPS stations with opening question, video, triad, balance scale, and mini-plan.',
    'Transcript', 'Upload photo or pick an official xPED illustration.', 'Warm Amber', 'Word Cloud',
    'Written response that course authors can read.', 'xPED Blue',
    'xPED Showcase Example (2 stations with sample blocks)', 'YouTube / Vimeo Video',
})
# The texts of questions and slides in the blocks; the drawings page uses only the drawing editor of the blocks.
_BLOCK_TEXTS_NOT_SHOWN = frozenset({
    'Heading of the negative side', 'Heading of the positive side',
    '+ Add option', 'Add a scientific reference…', 'Add a YouTube or Vimeo Video',
    'Add an explanation in properties.', 'Agent brief text to copy', 'Alarm sensitivity dial',
    'Audio exercise title…', 'Average: ', 'Balance feedback', 'Biopsychosocial heading…', 'Bold text',
    'Brief copied', 'Bronvermelding…', 'Bullet list (toggle selected lines)',
    'Click to write a common pain belief statement…', 'Click to write your question…',
    'Click to write your ranking prompt…', 'Click to write your reflection prompt…',
    'Click to write your scale prompt…', 'Click to write your word cloud question…',
    'Clipboard blocked — copy manually below', 'Column title', 'Copy Agent Brief', 'Custom SVG / Animation Slot · #',
    'Describe the SVG or animation for a coding agent…',
    'Describe the SVG or animation you want a coding agent to create here later…',
    'Drop an audio clip here or click to upload', 'Drop an image here or click to upload', 'Educational video',
    'Embed Video', 'Enter a valid https:// URL or DOI.', 'Explain this point…', 'Factor name',
    'Guided calm breathing circle', 'Heading…', 'Insert link', 'Interactive visual title…',
    'Kernboodschap bij dit cijfer…', 'Key takeaway title…', 'Korte toelichting…', 'Link text',
    'Link text (e.g. Read guideline)', 'Link URL', 'Mini-plan heading…', 'MP3, M4A or OGG (up to 15 MB)', 'Naam',
    'Name this point…', 'Numbered list (toggle selected lines)', 'Optional balance scale subtitle…',
    'Optional caption…', 'Optional helper subtitle…', 'Optional image caption…', 'Optional section heading…',
    'Optional video title…', 'Optional visual caption…', 'Paragraph (clear heading/list)', 'Paragraph text',
    'Paste any video link below (timestamps like ?t=1m20s are detected automatically).',
    'Pick a built-in animation preset or paste finished SVG code in Settings →',
    'PNG, JPG or WebP — or pick an official xPED illustration on the right', 'Point', 'Reveals after learner answers',
    'Role (e.g. Ervaringsverhaal)', 'Section heading', 'Short friendly instruction…',
    'Short instruction for the learner…', 'Speaker', 'Subheading', 'Supporting explanation beside this visual…',
    'Text style', 'Tip: click the image to add a pin, or drag any pin to reposition it.',
    'Video URL', 'Visual / animation title…', 'Write a concise takeaway message…',
    'Write a patient or clinician quote…',
})
# The names of the words of a balance: the version history shows them, the drawings page does not.
_BALANCE_TEXT_NAMES = frozenset({
    'balanceTexts.add', 'balanceTexts.addButton', 'balanceTexts.addName', 'balanceTexts.addPlaceholder',
    'balanceTexts.addTile', 'balanceTexts.area', 'balanceTexts.chooseScore', 'balanceTexts.done',
    'balanceTexts.empty', 'balanceTexts.even', 'balanceTexts.heavier', 'balanceTexts.hint', 'balanceTexts.lighter',
    'balanceTexts.loadHigh', 'balanceTexts.loadLow', 'balanceTexts.loadQuestion', 'balanceTexts.needName',
    'balanceTexts.needScore', 'balanceTexts.other', 'balanceTexts.ownFull', 'balanceTexts.remove',
    'balanceTexts.resourceHigh', 'balanceTexts.resourceLow', 'balanceTexts.resourceQuestion',
    'balanceTexts.tipsTitle',
})
# Pages that load a shared script for one part of it, and the messages of the other parts, which they never show.
TEXTS_A_PAGE_DOES_NOT_SHOW = {
    ('workspace', 'elearning-model.js'): _MODEL_TEXTS_NOT_SHOWN,
    ('drawings', 'elearning-model.js'): _MODEL_TEXTS_NOT_SHOWN | _BALANCE_TEXT_NAMES,
    ('drawings', 'elearning-blocks.js'): _BLOCK_TEXTS_NOT_SHOWN,
}
# Messages that a shared script asks for only on one page: the editor's own texts and the course templates of the
# library. Each sits in the catalog group of that page, and the other pages that load the script do without it.
ONLY_ON_ONE_PAGE = {
    'presenter': {
        # The live Next control belongs to the beamer and speaker notes. The editor uses its own toolbar.
        'academy-slide-view.js': {
            'presenter.endConfirmTitle', 'presenter.next', 'presenter.nextSlide', 'presenter.nextStatement',
            'presenter.revealAnswer', 'presenter.showResults',
        },
    },
    'builder': {
        'elearning-blocks.js': {
            'Drag to place freely on slide', 'Drag to resize image', 'Factor ', 'Reference ', 'builder.addPicture',
            'builder.addPictureHint', 'builder.optionLetter', 'builder.optionNumber', 'builder.pictureDetail',
            'builder.pictureDetailOf', 'builder.pictureNumber', 'builder.pointDetail', 'builder.pointTitle',
            'builder.profileQuestion', 'builder.styleHeading', 'builder.styleSmallHeading', 'builder.styleText',
            'builder.statementInstruction', 'builder.statementNegative', 'builder.statementPositive', 'builder.tableTitle', 'builder.writeParagraph',
            'Percentage (0–100)', 'Source URL or DOI', 'Source citation', 'diagram.citationHint', 'diagram.percentRange',
        },
        # The workspace uses the card captions but leaves undo and reusing a previous text to the editor.
        'academy-translation.js': {'builder.previousText', 'builder.reuseText', 'builder.translationHistoryChanged'},
        # The sample answers of the editor's beamer preview.
        'academy-slide-view.js': {f'builder.sampleAnswer{number}' for number in range(1, 7)},
        # The suggestion for an animation the editor offers to copy.
        'elearning-model.js': {
            'Create a calm, accessible animated SVG in xPED navy (#062940), blue (#007ACC), mint (#1FE4A9), and warm'
            ' sand (#F6F1E9) showing how the nervous system alarm dial calms down step by step.',
        },
    },
    'library': {
        'elearning-model.js': {
            'library.templateWij', 'library.templateWijSummary', 'library.templateWijO1', 'library.templateWijO2',
            'library.templateWijO3', 'library.templateWijO4', 'library.templateBedrijven',
            'library.templateBedrijvenSummary', 'library.templateBedrijvenO1', 'library.templateBedrijvenO2',
            'library.templateBedrijvenO3', 'library.templateBedrijvenO4', 'library.templateBedrijvenO5',
        },
    },
}


def test_each_academy_page_has_the_messages_that_its_scripts_ask_for(studio):
    """Each page loads one section of the catalog. A message that a script of the page asks for by name and that
    is missing from that section would show as its key, or as the English text it stands for."""
    import ast
    import re
    from pathlib import Path
    from urllib.parse import urlsplit

    client, store = studio
    root = Path(__file__).resolve().parents[1]
    token = re.compile(r"""\b(?:uiText|roomText)\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')""")
    asked_for = {}

    def keys_of(script):
        if script not in asked_for:
            # The error runtime is bundled from scripts/entries and asks for no message by name.
            source = root / 'static/js' / script
            text = source.read_text(encoding='utf-8') if source.exists() else ''
            asked_for[script] = {ast.literal_eval(match[1]) for match in token.finditer(text)}
        return asked_for[script]

    group_of = {key: group for group, messages in academy_language.catalog('nl').items() for key in messages}
    for section, scripts in ONLY_ON_ONE_PAGE.items():
        for script, keys in scripts.items():
            assert keys <= keys_of(script), (script, sorted(keys - keys_of(script)), 'no longer asked for: remove them here')
            assert {group_of.get(key) for key in keys} == {section}, (script, section)
    for (section, script), keys in TEXTS_A_PAGE_DOES_NOT_SHOW.items():
        assert keys <= keys_of(script), (script, sorted(keys - keys_of(script)), 'no longer asked for: remove them here')

    token_value = 'published-preview-token'
    course = model.build_default_expedition('Preview course', 'nl')
    course.update(id='preview', share={'token': token_value, 'enabled': True})
    store.put('elearning_expeditions/preview', course)
    store.put('elearning_share_index/' + token_value, {'expedition_id': 'preview'})
    args = {'expedition_id': 'preview', 'grant_token': 'preview-grant', 'share_token': token_value, 'code': 'XPED26', 'side': 'zelf'}
    urls = client.application.url_map.bind('localhost')
    pages = {urls.build(rule.endpoint, {name: args[name] for name in rule.arguments})
             for rule in urls.map.iter_rules()
             if not rule.rule.startswith('/api/') and rule.endpoint not in {'static', 'academy_style', 'healthz', 'academy_language.messages'}}

    missing, sections, lacking = [], set(), {}
    for path in sorted(pages):
        response = client.get(path, follow_redirects=True)
        assert response.status_code == 200, path
        page = html.fromstring(response.data)
        catalog_url, = [src for src in page.xpath('//script/@src') if urlsplit(src).path.startswith('/academy/messages/')]
        section = urlsplit(catalog_url).path.rsplit('/', 1)[-1].removesuffix('.js')
        sections.add(section)
        messages = catalog_messages(client.get(catalog_url).text)
        # Scripts in the page, and scripts it loads later from an address in a data attribute.
        sources = page.xpath('//script/@src | //@*[starts-with(name(), "data-") and contains(name(), "src")]')
        scripts = {urlsplit(src).path.removeprefix('/static/js/').replace('.min.js', '.js') for src in sources
                   if urlsplit(src).path.startswith('/static/js/') and urlsplit(src).path.endswith('.js') and '/vendor/' not in src}
        for script in sorted(scripts):
            lacking.setdefault((section, script), set()).update(keys_of(script) - messages.keys())
            unshown = TEXTS_A_PAGE_DOES_NOT_SHOW.get((section, script), frozenset())
            elsewhere = {key for other, by_script in ONLY_ON_ONE_PAGE.items() if other != section for key in by_script.get(script, ())}
            for key in sorted(keys_of(script) - messages.keys() - elsewhere - unshown):
                missing.append(f'{path} ({section}): {script} asks for {key!r} of group {group_of.get(key)!r}')

    assert missing == [], ('Add each message to a catalog group that this section loads, or, if the page never shows it, '
                           'list it in ONLY_ON_ONE_PAGE or TEXTS_A_PAGE_DOES_NOT_SHOW', missing)
    assert set(ONLY_ON_ONE_PAGE) <= sections
    # A listed text that the page has after all, or a script the page no longer loads, leaves the list.
    for place, keys in TEXTS_A_PAGE_DOES_NOT_SHOW.items():
        assert place in lacking, (place, 'the page no longer loads this script')
        assert keys <= lacking[place], (place, sorted(keys - lacking[place]), 'the page has these now: remove them here')


def test_legacy_english_grants_and_writes_cannot_open_an_english_editing_workspace(studio):
    client, store = studio
    auth = {'Authorization': 'Bearer academy-preview-token'}
    created = client.post('/api/elearning/expeditions', json={'title': 'Expeditie'}, headers=auth)
    assert created.status_code == 201
    eid = created.json['expedition']['id']
    course = f'/api/elearning/expeditions/{eid}'
    invitation = {'action': 'create_grant', 'role': 'translate', 'targetLanguage': 'en', 'label': 'Archief'}
    assert client.post(course + '/sharing', json=invitation, headers=auth).status_code == 403
    original = store.get('elearning_expeditions/' + eid)
    assert client.post(course + '/translations', json={'targetLanguage': 'en', 'textUpdates': {'startPage.title': 'Change'}}, headers=auth).status_code == 403
    imported = client.post(course + '/translations/import?target=en', json={'csv': 'key,en\nstartPage.title,Change'}, headers=auth)
    assert imported.status_code == 403
    exported = client.get(course + '/translations/export.csv?target=en', headers=auth)
    assert exported.status_code == 200 and exported.mimetype == 'text/csv'
    assert store.get('elearning_expeditions/' + eid) == original
    grant = client.post(course + '/sharing', json={**invitation, 'targetLanguage': 'de'}, headers=auth)
    assert grant.status_code == 201
    token = grant.json['grant']['urlPath'].rsplit('/', 1)[1]
    path = 'elearning_grants/' + grant.json['grant']['id']
    current = store.get(path)
    store.put(path, {**current, 'target_language': 'en'})
    assert client.post('/api/elearning/grant-session', json={'token': token}).status_code == 403
    assert client.get(course + '/sharing', headers=auth).json['grants'] == []
    assert store.get(path)['target_language'] == 'en'


def test_cardinal_messages_render_before_javascript_and_keep_inserted_text_literal(studio):
    client, _ = studio
    for locale, expected in [('nl', '7 dagen'), ('de', '7 Tage')]:
        client.set_cookie('xped-language', locale)
        page = html.fromstring(client.get('/resultaten').data)
        assert page.xpath('string(//button[@data-days="7"])') == expected
        scoped = catalog_messages(client.get(f'/academy/messages/{locale}/overview.js').text)
        assert scoped['overview.days']['plural'] == 'count'
        assert 'workspace.people' not in scoped
    example = '{count, plural, =0 {Nog niemand} one {{name} heeft # stap} other {{name} heeft # stappen}}'
    assert academy_language.format_message(example, {'count': 0}) == 'Nog niemand'
    assert academy_language.format_message(example, {'count': 1, 'name': '{count} #'}) == '{count} # heeft 1 stap'
    assert academy_language.format_message(example, {'count': 1200, 'name': 'Ada'}) == 'Ada heeft 1.200 stappen'
    with pytest.raises(ValueError):
        academy_language.compile_message('{count, plural, one {# stap}}')
