"""Public page URLs for the standalone Academy. The shared APIs keep their contracts."""
import re

from flask import Blueprint, abort, g, redirect, render_template, request, url_for

from lecture_processor.blueprints import elearning
from lecture_processor.blueprints.academy_language import LANGUAGES, learner_language
from lecture_processor.runtime.container import get_runtime
from lecture_processor.services import elearning_live

academy_pages = Blueprint('academy', __name__)
# Six letters and digits, as a live session code is typed; the join page explains a code that cannot exist.
_SESSION_CODE = re.compile(r'[A-Za-z0-9]{6}')

# Bookmarks, printed QR codes and previously created translator links.
_LEGACY_ENDPOINTS = {
    'elearning.studio_dashboard_page': 'academy.library',
    'elearning.studio_builder_page': 'academy.builder',
    'elearning.studio_responses_page': 'academy.report',
    'elearning.public_player_page': 'academy.player',
    'elearning.translator_page': 'academy.translator',
    'academy_account.account_page': 'academy.settings',
}


@academy_pages.before_app_request
def legacy_page():
    destination = _LEGACY_ENDPOINTS.get(request.endpoint)
    if destination:
        return _redirect_page(destination, **(request.view_args or {}))


def _redirect_page(destination, **route_args):
    path = url_for(destination, **route_args)
    if request.query_string:
        path += '?' + request.query_string.decode('latin-1')
    return redirect(path, code=301)


@academy_pages.get('/')
def home():
    return elearning.studio_dashboard_page('academy/home.html', academy_view='home')


@academy_pages.get('/expedities')
def library():
    return elearning.studio_dashboard_page('academy/library.html', academy_view='library')


@academy_pages.get('/expedities/<expedition_id>')
def course(expedition_id):
    return elearning.studio_dashboard_page(
        'academy/course.html', academy_view='course', expedition_id=expedition_id,
    )


@academy_pages.get('/expedities/<expedition_id>/bewerken')
def builder(expedition_id):
    modus = request.args.get('modus')
    initial_mode = 'translate' if modus == 'vertalen' else ('preview' if modus == 'voorbeeld' else 'edit')
    return elearning.studio_builder_page(
        expedition_id, 'academy/builder.html',
        initial_mode=initial_mode,
    )


@academy_pages.get('/expedities/<expedition_id>/resultaten')
def report(expedition_id):
    return elearning.studio_responses_page(expedition_id, 'academy/report.html')


@academy_pages.get('/expedities/<expedition_id>/presenteren')
def presenter(expedition_id):
    runtime = get_runtime()
    return elearning.studio_dashboard_page(
        'academy/presenter.html',
        academy_view='presenter',
        expedition_id=expedition_id,
        elearning_qr_js=runtime.resolve_js_asset('js/elearning-qr.js'),
        elearning_blocks_js=runtime.resolve_js_asset('js/elearning-blocks.js'),
    )


@academy_pages.get('/expedities/<expedition_id>/presentator')
def presenter_notes(expedition_id):
    runtime = get_runtime()
    return elearning.studio_dashboard_page(
        'academy/presenter_notes.html', academy_view='presenter_notes', expedition_id=expedition_id,
        elearning_qr_js=runtime.resolve_js_asset('js/elearning-qr.js'),
        elearning_blocks_js=runtime.resolve_js_asset('js/elearning-blocks.js'),
    )


def _live_page_language(runtime, code):
    """A live page speaks the language the session is presented in; without one, the language the link asks for,
    then the phone's own. The Studio's language choice is the author's, not the participant's."""
    g.academy_player_language = (code and elearning_live.session_language(runtime, code)) or learner_language(LANGUAGES)


@academy_pages.get('/doe-mee')
@academy_pages.get('/doe-mee/<code>')
def live_join(code=''):
    runtime = get_runtime()
    _live_page_language(runtime, code)
    return render_template(
        'academy/live_join.html',
        academy_view='live_join',
        live_code=code.upper(),
        elearning_model_js=runtime.resolve_js_asset('js/elearning-model.js'),
        elearning_icons_js=runtime.resolve_js_asset('js/elearning-icons.js'),
        elearning_blocks_js=runtime.resolve_js_asset('js/elearning-blocks.js'),
    )


@academy_pages.get('/doe-mee/privacy')
@academy_pages.get('/doe-mee/<code>/privacy')
def live_privacy(code=''):
    """Privacy for people who take part in a live session, in the session's own look, with the way back to it."""
    code = code.upper() if _SESSION_CODE.fullmatch(code) else ''
    if request.args.get('lang') in LANGUAGES:
        # A participant may already have switched away from the projector's language.
        g.academy_player_language = request.args['lang']
    else:
        _live_page_language(get_runtime(), code)
    return render_template('academy/participant_privacy.html', academy_view='live_join', live_code=code)


@academy_pages.get('/telefoonvoorbeeld/<side>')
def phone_preview(side):
    """The participant's own pages, empty. The editor shows them in a frame and fills in the course."""
    if side not in ('presentatie', 'zelf'):
        abort(404)
    g.phone_preview = True
    g.academy_player_language = request.args.get('lang') if request.args.get('lang') in ('nl', 'de') else 'nl'
    runtime = get_runtime()
    scripts = {f'elearning_{name}_js': runtime.resolve_js_asset(f'js/elearning-{name.replace("_", "-")}.js')
               for name in ('model', 'icons', 'route_map', 'blocks', 'player')}
    if side == 'presentatie':
        return render_template('academy/live_join.html', academy_view='live_join', live_code='ABC234', phone_preview=True, **scripts)
    return render_template('academy/player.html', share_token='voorbeeld', academy_initial_course=None, phone_preview=True, **scripts)


@academy_pages.get('/resultaten')
def results():
    return render_template('academy/results_index.html', academy_view='results')


@academy_pages.get('/tekeningen')
def drawings():
    return render_template('academy/drawings.html', academy_view='drawings')


@academy_pages.get('/vertalingen')
def translations():
    return render_template('academy/translations_index.html', academy_view='translations')


@academy_pages.get('/team')
def team():
    return elearning.studio_dashboard_page('academy/team.html', academy_view='team')


@academy_pages.get('/hulp')
def help_page():
    return render_template('academy/help.html', academy_view='help')


@academy_pages.get('/instellingen')
def settings():
    return render_template('academy/settings.html', academy_view='settings')


@academy_pages.get('/start/<share_token>')
def player(share_token):
    return elearning.public_player_page(share_token)


def _course_link(share_token):
    """Keep only the course and its original group when opening or leaving the notice."""
    # A pasted link may include a space. Match the player's validation and retain its original return path.
    if not re.fullmatch(r'[a-zA-Z0-9_-]{8,96}', share_token.strip()):
        return {}
    cohort = (request.args.get('cohort') or request.args.get('groep') or '').strip()
    return dict(share_token=share_token, cohort=cohort if re.fullmatch(r'[a-zA-Z0-9_.-]{1,48}', cohort) else None)


def render_learner_error(share_token, error):
    g.academy_player_language = learner_language(LANGUAGES)
    privacy_url = url_for('academy.player_privacy', lang=g.academy_player_language, **_course_link(share_token))
    return render_template('academy/learner_error.html', academy_player_error=error, privacy_url=privacy_url)


@academy_pages.get('/start/privacy')
@academy_pages.get('/start/<share_token>/privacy')
def player_privacy(share_token=''):
    # A broken link still offers the course notice, without a return link to an invalid address.
    course = _course_link(share_token)
    if share_token and not course:
        abort(404)
    g.academy_player_language = learner_language(LANGUAGES)
    back = url_for('academy.player', lang=g.academy_player_language, **course) if course else None
    return render_template('academy/participant_privacy.html', academy_view='live_join', course_back=back)


@academy_pages.get('/vertalen/<grant_token>')
def translator(grant_token):
    return elearning.translator_page(grant_token, 'academy/builder.html')


@academy_pages.get('/inloggen')
def signin():
    return render_template('academy/signin.html', academy_view='signin')


@academy_pages.get('/signin')
def legacy_signin():
    return _redirect_page('academy.signin')
