"""HTTP behavior of the standalone Studio with no real provider credentials."""
from importlib import metadata
import json
from pathlib import Path
import subprocess
import sys

from lxml import html
from packaging.requirements import Requirement
from packaging.utils import canonicalize_name
import pytest

from scripts.academy_preview import academy_preview

ROOT = Path(__file__).resolve().parents[1]


def _requirements(filename):
    lines = (line.strip() for line in (ROOT / filename).read_text().splitlines())
    return [Requirement(line) for line in lines if line and not line.startswith('#')]


@pytest.mark.parametrize(('language', 'disclosure'), [
    ('nl', 'de taal van de getoonde vragen en het uur waarin je antwoordt'),
    ('de', 'die Sprache der angezeigten Fragen und die Stunde, in der Sie antworten'),
])
def test_live_privacy_pages_explain_response_language_and_hour(academy_client, language, disclosure):
    # The Studio's page follows the Studio's choice; the participants' page follows the phone.
    academy_client.set_cookie('xped-language', language)
    for path, phone in (('/privacy', 'nl'), ('/doe-mee/ABC234/privacy', language)):
        page = html.fromstring(academy_client.get(path, headers={'Accept-Language': phone}).data)
        assert disclosure in page.find('.//main').text_content(), path


def _installed_closure(requirements):
    """Canonical names of the installed distributions these requirements pull in, extras included."""
    found, pending = set(), [(requirement.name, frozenset(requirement.extras)) for requirement in requirements]
    while pending:
        name, extras = pending.pop()
        if (canonicalize_name(name), extras) in found:
            continue
        found.add((canonicalize_name(name), extras))
        try:
            requires = metadata.requires(name) or ()
        except metadata.PackageNotFoundError:
            continue
        for requirement in map(Requirement, requires):
            if requirement.marker is None or any(requirement.marker.evaluate({'extra': extra}) for extra in extras or {''}):
                pending.append((requirement.name, frozenset(requirement.extras)))
    return {name for name, _extras in found}


def _import_names(distribution):
    """Importable names a distribution installs; inside a namespace package such as google, its own subpackage."""
    files = {file.parts for file in distribution.files or ()
             if file.suffix in ('.py', '.so', '.pyd') and file.parts[0] != '..'
             and not file.parts[0].endswith(('.dist-info', '.data')) and '__pycache__' not in file.parts}
    names = set()
    for parts in files:
        depth = 1
        while depth < len(parts) and parts[:depth] + ('__init__.py',) not in files:
            depth += 1
        names.add('.'.join(parts[:depth - 1] + (parts[depth - 1].split('.')[0],)))
    return names


def lecture_processor_only_modules():
    """Modules that requirements.txt installs and requirements-academy.txt does not, as far as they are installed here."""
    academy = _installed_closure(_requirements('requirements-academy.txt'))
    modules = set()
    for name in _installed_closure(_requirements('requirements.txt')) - academy:
        try:
            modules |= _import_names(metadata.distribution(name))
        except metadata.PackageNotFoundError:
            continue
    return sorted(modules)


def test_standalone_academy_starts_without_lecture_processor_only_packages(tmp_path):
    blocked = lecture_processor_only_modules()
    for distribution, module in (('python-docx', 'docx'), ('stripe', 'stripe'), ('google-genai', 'google.genai')):
        try:
            metadata.distribution(distribution)
        except metadata.PackageNotFoundError:
            continue
        assert module in blocked
    # A fresh interpreter exercises the same first import as the production worker, which
    # has only the packages in requirements-academy.txt.
    probe = """
import json
import sys
from pathlib import Path

for name in json.loads(sys.argv[2]):
    sys.modules[name] = None
from scripts.academy_preview import academy_preview

with academy_preview(Path(sys.argv[1])) as app:
    client = app.test_client()
    assert client.get('/healthz').json == {'status': 'ok'}
    for path in ('/', '/inloggen', '/expedities', '/expedities/course/bewerken', '/doe-mee', '/hulp', '/privacy'):
        assert client.get(path).status_code == 200, path
"""
    subprocess.run([sys.executable, '-c', probe, str(tmp_path / 'synthetic-firebase.json'), json.dumps(blocked)],
                   check=True, cwd=ROOT)


@pytest.fixture()
def academy_client(tmp_path):
    with academy_preview(tmp_path / 'synthetic-firebase.json') as app:
        yield app.test_client()


def test_academy_root_and_pages_use_the_fresh_firebase_project(academy_client):
    dashboard = academy_client.get('/', follow_redirects=True)
    assert dashboard.status_code == 200
    assert dashboard.request.path == '/'
    assert not dashboard.history
    for path in ('/inloggen', '/expedities', '/expedities/course/bewerken', '/expedities/course/resultaten'):
        response = academy_client.get(path)
        assert response.status_code == 200
        page = html.fromstring(response.data)
        assert 'xPED' in page.findtext('.//title')
        assert 'Lecture Processor' not in page.findtext('.//title')
        config = json.loads(page.get_element_by_id('academy-firebase-config').text)
        assert config['projectId'] == 'demo-xped-academy'
        assert config['authDomain'] == 'demo-xped-academy.firebaseapp.com'
        assert config['apiKey'] == 'synthetic-web-api-key'
        assert 'synthetic-private-storage-key' not in response.text


ACADEMY_PAGES = ('/', '/inloggen', '/expedities', '/expedities/course', '/expedities/course/bewerken',
                 '/expedities/course/resultaten', '/expedities/course/presenteren', '/expedities/course/presentator',
                 '/doe-mee', '/doe-mee/ABC234/privacy', '/telefoonvoorbeeld/presentatie', '/telefoonvoorbeeld/zelf', '/resultaten', '/tekeningen',
                 '/vertalingen', '/team', '/hulp', '/instellingen', '/privacy')
# Stylesheets, scripts and images, and scripts a page loads later from a data-*-src attribute.
PAGE_ASSETS = ('//link/@href | //script/@src | //img/@src'
               ' | //@*[starts-with(name(), "data-") and substring(name(), string-length(name()) - 3) = "-src"]')


@pytest.mark.parametrize('minified', ['0', '1'], ids=['source', 'minified'])
def test_every_asset_an_academy_page_names_loads(academy_client, monkeypatch, minified):
    # Production serves the .min.js files; local runs serve the sources.
    monkeypatch.setenv('USE_MINIFIED_JS_ASSETS', minified)
    checked = set()
    for path in ACADEMY_PAGES:
        response = academy_client.get(path)
        assert response.status_code == 200, path
        for url in html.fromstring(response.data).xpath(PAGE_ASSETS):
            if url.startswith('/static/') and url not in checked:
                checked.add(url)
                assert academy_client.get(url).status_code == 200, (path, url)
    own_scripts = {url for url in (url.partition('?')[0] for url in checked) if url.endswith('.js') and '/vendor/' not in url}
    if minified == '1':
        assert '/static/js/academy-summary-card.min.js' in own_scripts
        assert not {url for url in own_scripts if not url.endswith('.min.js')}
    else:
        assert '/static/js/academy-summary-card.js' in own_scripts


def test_academy_excludes_lecture_processor_pages_and_apis(academy_client):
    for path in ('/dashboard', '/lecture-notes', '/admin', '/study', '/api/books', '/api/auth/user',
                 '/static/js/app-shell.js', '/static/css/admin.css', '/static/css/theme.css', '/static/css/shared-ui.css',
                 '/static/css/motion.css', '/static/js/firebase-bootstrap.js', '/static/js/auth-utils.js',
                 '/static/js/i18n.js', '/static/js/preferences.js', '/static/css/app-shell.css',
                 '/static/css/elearning-admin.css', '/static/js/elearning-admin.js',
                 '/static/js/elearning-responses.min.js', '/static/js/elearning-publishing-host.js'):
        assert academy_client.get(path).status_code == 404, path
    assert academy_client.post('/api/tools/extract').status_code == 404
    assert academy_client.get('/healthz').status_code == 200


def test_academy_accepts_its_own_identity_and_starts_with_an_empty_library(academy_client):
    library = '/api/elearning/expeditions'
    assert academy_client.get(library).status_code == 401
    assert academy_client.get(library, headers={'Authorization': 'Bearer unrelated-project'}).status_code == 401
    response = academy_client.get(library, headers={'Authorization': 'Bearer academy-preview-token'})
    assert response.status_code == 200, response.text
    assert response.json == {'expeditions': [], 'storageAvailable': True, 'studioAdmin': True, 'canCreate': True, 'folders': []}
    assert academy_client.get('/api/elearning/admin/statistics').status_code == 401


def test_learner_page_is_public_but_unknown_course_is_unavailable(academy_client):
    player = academy_client.get('/start/synthetic-course-token')
    assert player.status_code == 404
    assert 'Deze deelnemerslink is niet actief' in html.fromstring(player.data).findtext('.//title')
    assert academy_client.get('/api/elearning/public/synthetic-course-token').status_code == 404
    assert academy_client.get('/privacy').status_code == 200


def test_academy_rejects_the_lecture_processor_project(academy_client, monkeypatch):
    from lecture_processor import academy

    monkeypatch.setenv('ACADEMY_FIREBASE_PROJECT_ID', 'lecture-processor-cdff6')
    with pytest.raises(RuntimeError, match='dedicated Academy'):
        academy.create_app()


def test_academy_rejects_credentials_for_another_project(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from lecture_processor import academy

    monkeypatch.delenv('ACADEMY_FIREBASE_CREDENTIALS', raising=False)
    monkeypatch.setattr(academy.credentials, 'Certificate', lambda _path: SimpleNamespace(project_id='unrelated-test'))
    with pytest.raises(RuntimeError, match='credential must belong'):
        academy._firebase_clients('demo-xped-academy', str(tmp_path / 'synthetic-firebase.json'))


@pytest.mark.parametrize(('admin_uid', 'is_admin'), [('', True), ('someone-else', False)])
def test_admin_email_fallback_respects_uid_precedence(academy_client, monkeypatch, admin_uid, is_admin):
    from lecture_processor import academy

    monkeypatch.setenv('XPED_STUDIO_ADMIN_UID', admin_uid)
    monkeypatch.setenv('XPED_STUDIO_ADMIN_EMAIL', 'STUDIO@example.test')
    client = academy.create_app().test_client()
    client.application.testing = True
    response = client.get('/api/elearning/expeditions', headers={'Authorization': 'Bearer academy-preview-token'})
    assert response.status_code == 200
    assert response.json['studioAdmin'] is is_admin


@pytest.mark.parametrize('path', ['/api/academy/authors', '/api/elearning/expeditions', '/api/elearning/admin/statistics'])
def test_unverified_email_cannot_use_studio_admin(academy_client, monkeypatch, path):
    from lecture_processor import academy

    monkeypatch.delenv('XPED_STUDIO_ADMIN_UID')
    monkeypatch.setenv('XPED_STUDIO_ADMIN_EMAIL', 'studio@example.test')
    monkeypatch.setattr(academy.auth, 'verify_id_token', lambda *_args, **_kw: {
        'uid': 'another-id', 'email': 'studio@example.test', 'email_verified': False,
    })
    client = academy.create_app().test_client()
    client.application.testing = True
    response = client.get(path, headers={'Authorization': 'Bearer unverified'})
    assert response.status_code == 403
    assert response.json['error_code'] == 'email_not_verified'
    assert 'verify your email' in response.json['error'].lower()


def test_invalid_inline_credential_is_rejected_without_disclosing_its_value(monkeypatch, tmp_path):
    from lecture_processor import academy

    marker = 'synthetic-secret-do-not-log'
    monkeypatch.setenv('ACADEMY_FIREBASE_CREDENTIALS', marker)
    with pytest.raises(RuntimeError) as error:
        academy._firebase_clients('demo-xped-academy', str(tmp_path / 'synthetic-firebase.json'))
    assert marker not in str(error.value)
    assert error.value.__cause__ is None


def test_inline_service_account_and_firestore_use_the_same_named_project(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import Mock
    from lecture_processor import academy

    project = 'demo-xped-academy'
    service_account = {'project_id': project, 'type': 'service_account'}
    certificate = Mock(return_value=SimpleNamespace(project_id=project))
    sdk_app = object()
    initialize = Mock(return_value=sdk_app)
    firestore_client = Mock()
    monkeypatch.setenv('ACADEMY_FIREBASE_CREDENTIALS', json.dumps(service_account))
    monkeypatch.setattr(academy.credentials, 'Certificate', certificate)
    monkeypatch.setattr(academy.firebase_admin, 'get_app', Mock(side_effect=ValueError('No application')))
    monkeypatch.setattr(academy.firebase_admin, 'initialize_app', initialize)
    monkeypatch.setattr(academy.firestore, 'client', firestore_client)

    database, app = academy._firebase_clients(project, '')
    certificate.assert_called_once_with(service_account)
    initialize.assert_called_once_with(certificate.return_value, {'projectId': project}, name='academy-' + project)
    firestore_client.assert_called_once_with(app=sdk_app)
    assert app is sdk_app and database is firestore_client.return_value


def test_participants_read_their_own_privacy_page_and_find_the_way_back_to_their_session(academy_client, monkeypatch):
    monkeypatch.setenv('LEGAL_CONTACT_EMAIL', 'support@example.test')
    join = html.fromstring(academy_client.get('/doe-mee/abc234').data)
    assert join.xpath('//footer//a/@href') == ['/doe-mee/ABC234/privacy']
    assert html.fromstring(academy_client.get('/doe-mee').data).xpath('//footer//a/@href') == ['/doe-mee/privacy']

    page = html.fromstring(academy_client.get('/doe-mee/ABC234/privacy').data)
    text = page.text_content()
    assert page.findtext('.//h1') == 'Privacy'
    assert 'Meedoen aan een live bijeenkomst' in text and 'Je telefoon bewaart je antwoorden 7 dagen' in text
    # Nothing of the Studio: its header, its account, its fonts or the way back to it.
    assert not page.xpath('//*[contains(@class, "ac-bar") or contains(@class, "ac-rail")]')
    assert 'Studio' not in text and 'Terug naar de studio' not in text
    assert not page.xpath('//a[@href="/" or @href="/instellingen"]')
    back = page.xpath('//main//a[contains(@class, "btn")]')
    assert [(link.get('href'), link.text_content()) for link in back] == [('/doe-mee/ABC234', 'Terug naar de sessie')]
    assert page.xpath('//a[@href="mailto:support@example.test"]')
    assert page.xpath('//*[contains(@class, "xl-code-badge")]')[0].text_content() == 'ABC 234'

    # Without a code, or with something that cannot be one, the way back is the page to type a code.
    for path in ('/doe-mee/privacy', '/doe-mee/not-a-code/privacy'):
        page = html.fromstring(academy_client.get(path).data)
        assert page.xpath('//main//a[contains(@class, "btn")]/@href') == ['/doe-mee'], path
        assert not page.xpath('//*[contains(@class, "xl-code-badge")]'), path


def test_privacy_contact_uses_only_the_deployment_mailbox(academy_client, monkeypatch):
    monkeypatch.setenv('LEGAL_CONTACT_EMAIL', 'support@example.test')
    page = html.fromstring(academy_client.get('/privacy').data)
    assert page.xpath('//a[@href="mailto:support@example.test"]')

    monkeypatch.delenv('LEGAL_CONTACT_EMAIL')
    page = html.fromstring(academy_client.get('/privacy').data)
    assert not page.xpath('//a[starts-with(@href, "mailto:")]')
