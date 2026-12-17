"""Routes for xPEDitie Pijn E-Learning Studio, Translation Mode, and Public Learner Player."""
from __future__ import annotations

import logging
import os

from flask import Blueprint, current_app, g, jsonify, render_template, request
from google.api_core.exceptions import (
    Aborted, BadGateway, DeadlineExceeded, GoogleAPICallError, InternalServerError, ServiceUnavailable, TooManyRequests,
)
from werkzeug.exceptions import RequestEntityTooLarge

from lecture_processor.domains.books.model import BookError
from lecture_processor.domains.elearning.model import ElearningError
from lecture_processor.domains.rate_limit import limiter
from lecture_processor.runtime.container import get_runtime
from lecture_processor.runtime.http_security import build_content_security_policy
from lecture_processor.services import academy_limits, elearning_live, elearning_service as service

elearning_bp = Blueprint('elearning', __name__)
logger = logging.getLogger(__name__)

_VIDEO_FRAME_SOURCES = (
    'https://www.youtube-nocookie.com',
    'https://player.vimeo.com',
)
# Media bytes behind an asset id never change, so their responses may stay in the browser cache.
_CACHEABLE_ASSET_ENDPOINTS = ('elearning.api_public_asset', 'elearning.api_expedition_asset', 'elearning.api_public_live_asset')
PUBLIC_WRITES_PER_LEARNER = 60
PUBLIC_WRITES_PER_ADDRESS = 600


def _public_write_limit(runtime, address):
    """A classroom shares one school address, so each learner session has its own bucket."""
    # The address ceiling comes first, so a flood is refused before its bodies are parsed.
    allowed, retry = limiter.check_rate_limit(
        key='elearning:public-ip:' + address, limit=PUBLIC_WRITES_PER_ADDRESS, window_seconds=60, runtime=runtime,
    )
    if not allowed or request.endpoint == 'elearning.api_public_group_start':
        # Starting a group carries no learner id, including when a whole class
        # starts privately on the same connection. Keep the classroom ceiling.
        return allowed, retry
    body = service.request_json()
    session = body.get('sessionId') if isinstance(body, dict) else None
    if isinstance(session, str) and service._SESSION_ID_RE.fullmatch(session):
        return limiter.check_rate_limit(
            key='elearning:learner:' + (request.view_args or {}).get('share_token', '') + ':' + session,
            limit=PUBLIC_WRITES_PER_LEARNER, window_seconds=60, runtime=runtime, local_only=True,
        )
    # A request without a learner session keeps the original per-address limit.
    return limiter.check_rate_limit(key='elearning:public:' + address, limit=60, window_seconds=60, runtime=runtime)


@elearning_bp.before_request
def _guard_rate_limits():
    if request.path.startswith('/api/elearning') and request.method in ('POST', 'PUT', 'PATCH', 'DELETE'):
        runtime = get_runtime()
        # Bound public submissions independently of the app-wide lecture upload limit.
        if request.endpoint == 'elearning.api_expedition_upload_asset':
            request.max_content_length = service.MAX_AUDIO_BYTES + 1024 * 1024
        elif (request.endpoint == 'elearning.api_expedition_translations_import'
              and current_app.config.get('XPED_ACADEMY') and request.mimetype == 'multipart/form-data'):
            # A full-size file still needs room for its multipart headers and the encoding choice.
            request.max_content_length = service.MAX_TRANSLATION_CSV_BYTES + 64 * 1024
        elif request.endpoint in ('elearning.api_public_submit', 'elearning.api_public_live_answer'):
            request.max_content_length = 512 * 1024
        else:
            request.max_content_length = 2 * 1024 * 1024
        is_public = request.path.startswith('/api/elearning/public/')
        address = academy_limits.network(request.remote_addr)
        if request.endpoint == 'elearning.api_public_live_answer':
            # A room on one venue network shares an address, so live answers get their own
            # wider bucket here and the live service also limits each phone.
            allowed, retry = limiter.check_rate_limit(
                key='elearning:live:' + address, limit=elearning_live.ANSWERS_PER_NETWORK_PER_MINUTE, window_seconds=60,
                runtime=runtime, local_only=True,
            )
        elif is_public:
            allowed, retry = _public_write_limit(runtime, address)
        elif (request.endpoint == 'elearning.api_live_session_update'
              and (code := elearning_live.steered_session((request.view_args or {}).get('code')))):
            # A presenter's slide changes count per session, so authors on the same network never stop them.
            allowed, retry = limiter.check_rate_limit(
                key='elearning:live-presenter:' + code, limit=elearning_live.PRESENTER_CHANGES_PER_MINUTE,
                window_seconds=60, runtime=runtime, local_only=True,
            )
        else:
            allowed, retry = limiter.check_rate_limit(
                key='elearning:write:' + address,
                limit=180,
                window_seconds=60,
                runtime=runtime,
            )
        if not allowed:
            return jsonify(error='Please wait a moment before trying again.'), 429, {'Retry-After': str(retry)}


@elearning_bp.after_request
def _apply_video_frame_csp(response):
    if not (request.endpoint in _CACHEABLE_ASSET_ENDPOINTS and request.method in ('GET', 'HEAD')
            and response.status_code in (200, 206, 304)):
        response.headers['Cache-Control'] = 'private, no-store'
    response.headers['Referrer-Policy'] = 'strict-origin'
    if not request.path.startswith('/api/') and not current_app.config.get('XPED_ACADEMY'):
        runtime = get_runtime()
        response.headers['Content-Security-Policy'] = build_content_security_policy(
            sentry_frontend_dsn=runtime.SENTRY_FRONTEND_DSN,
            script_nonce=getattr(g, 'csp_nonce', ''),
            extra_frame_sources=_VIDEO_FRAME_SOURCES,
        )
    return response


@elearning_bp.errorhandler(RequestEntityTooLarge)
def _request_too_large(_error):
    if request.endpoint == 'elearning.api_expedition_translations_import' and current_app.config.get('XPED_ACADEMY'):
        from lecture_processor.blueprints.academy_language import translate
        return jsonify(error=translate('builder.csvFileTooLarge')), 413
    messages = {
        'elearning.api_public_submit': 'This learning response is too large to save.',
        'elearning.api_expedition_upload_asset': 'Choose an image of at most 10 MB or audio of at most 15 MB.',
    }
    return jsonify(error=messages.get(request.endpoint, 'This expedition update is too large to save.')), 413


@elearning_bp.errorhandler(BookError)
@elearning_bp.errorhandler(ElearningError)
def _handle_elearning_error(error: ElearningError):
    if error.status >= 409:
        logger.info('E-learning request declined: status=%s endpoint=%s', error.status, request.endpoint)
    details = {'error': str(error)}
    if current_app.config.get('XPED_ACADEMY') and getattr(error, 'code', ''):
        details['error_code'] = error.code
    return jsonify(details), error.status


UNAVAILABLE_MESSAGE = 'Cloud saving is temporarily unavailable. Please try again in a moment.'
# Database errors that pass by themselves. Anything else, such as a missing index or a refused
# request, needs a fix: retrying cannot help, so it is a server error.
PASSING_DATABASE_ERRORS = (Aborted, BadGateway, DeadlineExceeded, InternalServerError, ServiceUnavailable,
                           TooManyRequests)
# These are RuntimeErrors too, but no outage: code that recursed too deep or is missing fails the same way again.
CODE_FAULTS = (RecursionError, NotImplementedError)


def storage_error_response(error, message=UNAVAILABLE_MESSAGE):
    """503 for an outage that passes, 500 for a fault; both logged with the reason."""
    if isinstance(error, CODE_FAULTS) or (isinstance(error, GoogleAPICallError)
                                          and not isinstance(error, PASSING_DATABASE_ERRORS)):
        logger.error('E-learning request failed: endpoint=%s', request.endpoint, exc_info=error)
        return jsonify(error='The request could not be completed. Please try again.'), 500
    logger.warning('E-learning storage unavailable: endpoint=%s', request.endpoint, exc_info=error)
    return jsonify(error=message), 503


@elearning_bp.errorhandler(GoogleAPICallError)
@elearning_bp.errorhandler(RuntimeError)
def _handle_unavailable(error):
    return storage_error_response(error)


# --- Page Routes ---


def _studio_context(runtime):
    if current_app.config.get('XPED_ACADEMY'):
        return {}
    from lecture_processor.web.pages import _shell_context

    return _shell_context(runtime=runtime, page_key='physio-elearning')


@elearning_bp.route('/physio/elearning')
def studio_dashboard_page(template='elearning_dashboard.html', **page_context):
    runtime = get_runtime()
    return render_template(
        template,
        **page_context,
        elearning_model_js=runtime.resolve_js_asset('js/elearning-model.js'),
        elearning_icons_js=runtime.resolve_js_asset('js/elearning-icons.js'),
        elearning_admin_js=runtime.resolve_js_asset('js/elearning-admin.js'),
        elearning_dashboard_js=runtime.resolve_js_asset('js/elearning-dashboard.js'),
        **_studio_context(runtime),
    )


@elearning_bp.route('/physio/elearning/<expedition_id>/edit')
def studio_builder_page(expedition_id: str, template='elearning_builder.html', initial_mode='edit'):
    runtime = get_runtime()
    return render_template(
        template,
        expedition_id=expedition_id,
        grant_token='',
        initial_mode=initial_mode,
        elearning_model_js=runtime.resolve_js_asset('js/elearning-model.js'),
        elearning_icons_js=runtime.resolve_js_asset('js/elearning-icons.js'),
        elearning_qr_js=runtime.resolve_js_asset('js/elearning-qr.js'),
        elearning_route_map_js=runtime.resolve_js_asset('js/elearning-route-map.js'),
        xped_balance_js=runtime.resolve_js_asset('js/xped-balance.js'),
        elearning_blocks_js=runtime.resolve_js_asset('js/elearning-blocks.js'),
        elearning_share_dialog_js=runtime.resolve_js_asset('js/elearning-share-dialog.js'),
        elearning_builder_js=runtime.resolve_js_asset('js/elearning-builder.js'),
        **_studio_context(runtime),
    )


@elearning_bp.route('/elearning/translate/<grant_token>')
def translator_page(grant_token: str, template='elearning_builder.html'):
    runtime = get_runtime()
    return render_template(
        template,
        expedition_id='',
        grant_token=grant_token,
        initial_mode='translate',
        elearning_model_js=runtime.resolve_js_asset('js/elearning-model.js'),
        elearning_icons_js=runtime.resolve_js_asset('js/elearning-icons.js'),
        elearning_qr_js=runtime.resolve_js_asset('js/elearning-qr.js'),
        elearning_route_map_js=runtime.resolve_js_asset('js/elearning-route-map.js'),
        xped_balance_js=runtime.resolve_js_asset('js/xped-balance.js'),
        elearning_blocks_js=runtime.resolve_js_asset('js/elearning-blocks.js'),
        elearning_share_dialog_js=runtime.resolve_js_asset('js/elearning-share-dialog.js'),
        elearning_builder_js=runtime.resolve_js_asset('js/elearning-builder.js'),
        **_studio_context(runtime),
    )


@elearning_bp.route('/physio/elearning/<expedition_id>/responses')
def studio_responses_page(expedition_id: str, template='elearning_responses.html'):
    runtime = get_runtime()
    report_js = 'js/academy-report.js' if current_app.config.get('XPED_ACADEMY') else 'js/elearning-responses.js'
    return render_template(
        template,
        expedition_id=expedition_id,
        elearning_model_js=runtime.resolve_js_asset('js/elearning-model.js'),
        elearning_icons_js=runtime.resolve_js_asset('js/elearning-icons.js'),
        elearning_report_charts_js=runtime.resolve_js_asset('js/elearning-report-charts.js'),
        elearning_responses_js=runtime.resolve_js_asset(report_js),
        **_studio_context(runtime),
    )


@elearning_bp.route('/elearning/p/<share_token>')
def public_player_page(share_token: str):
    runtime = get_runtime()
    initial_course = None
    player_error = None
    if current_app.config.get('XPED_ACADEMY'):
        from lecture_processor.blueprints.academy_language import learner_language
        try:
            initial_course = service.public_payload(runtime, share_token)
        except ElearningError as exc:
            player_error = {'status': exc.status, 'message': str(exc), 'code': getattr(exc, 'code', '')}
        except (GoogleAPICallError, RuntimeError):
            player_error = {'status': 503, 'message': '', 'code': 'temporarily_unavailable'}
        if player_error:
            from lecture_processor.blueprints.academy_pages import render_learner_error
            return render_learner_error(share_token, player_error), player_error['status']
        available = initial_course['enabledLanguages'] if initial_course else ('nl', 'de')
        g.academy_player_language = learner_language(available)
    return render_template(
        'academy/player.html' if current_app.config.get('XPED_ACADEMY') else 'elearning_player.html',
        share_token=share_token,
        academy_initial_course=initial_course,
        elearning_model_js=runtime.resolve_js_asset('js/elearning-model.js'),
        elearning_icons_js=runtime.resolve_js_asset('js/elearning-icons.js'),
        elearning_route_map_js=runtime.resolve_js_asset('js/elearning-route-map.js'),
        xped_balance_js=runtime.resolve_js_asset('js/xped-balance.js'),
        elearning_blocks_js=runtime.resolve_js_asset('js/elearning-blocks.js'),
        elearning_player_js=runtime.resolve_js_asset('js/elearning-player.js'),
        public_base_url=os.getenv('PUBLIC_BASE_URL', ''),
    )


# --- Studio REST API ---

@elearning_bp.route('/api/elearning/expeditions', methods=['GET', 'POST'])
def api_expeditions():
    runtime = get_runtime()
    if request.method == 'POST':
        return service.create_expedition(runtime)
    return service.list_expeditions(runtime)


@elearning_bp.get('/api/elearning/admin/statistics')
def api_studio_statistics():
    return service.studio_statistics(get_runtime())


@elearning_bp.route('/api/elearning/admin/expeditions/<expedition_id>/sharing', methods=['GET', 'POST'])
def api_studio_admin_sharing(expedition_id: str):
    return service.sharing(get_runtime(), expedition_id, admin=True)


@elearning_bp.get('/api/elearning/expeditions/<expedition_id>/content-export')
def api_course_content_export(expedition_id: str):
    return service.export_course_content(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/import-preview', methods=['POST'])
def api_import_preview():
    return service.preview_import(get_runtime())


@elearning_bp.route('/api/elearning/grant-session', methods=['POST'])
def api_grant_session():
    return service.exchange_grant(get_runtime())


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>', methods=['GET', 'PUT', 'DELETE'])
def api_expedition_detail(expedition_id: str):
    runtime = get_runtime()
    if request.method == 'PUT':
        return service.save_expedition(runtime, expedition_id)
    if request.method == 'DELETE':
        return service.delete_expedition(runtime, expedition_id)
    return service.get_expedition(runtime, expedition_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/duplicate', methods=['POST'])
def api_expedition_duplicate(expedition_id: str):
    return service.duplicate_expedition(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/revision', methods=['GET'])
def api_expedition_revision(expedition_id: str):
    return service.revision(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/lease', methods=['POST'])
def api_expedition_lease(expedition_id: str):
    return service.lease(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/sharing', methods=['GET', 'POST'])
def api_expedition_sharing(expedition_id: str):
    return service.sharing(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/translations', methods=['POST'])
def api_expedition_translations(expedition_id: str):
    return service.save_translations(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/translations/export.csv', methods=['GET'])
def api_expedition_translations_export(expedition_id: str):
    return service.export_translations_csv(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/translations/import', methods=['POST'])
def api_expedition_translations_import(expedition_id: str):
    return service.import_translations_csv(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/assets', methods=['GET', 'POST'])
def api_expedition_upload_asset(expedition_id: str):
    if request.method == 'POST':
        return service.upload_asset(get_runtime(), expedition_id)
    return service.unused_assets(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/assets/<asset_id>', methods=['GET', 'DELETE'])
def api_expedition_asset(expedition_id: str, asset_id: str):
    runtime = get_runtime()
    if request.method == 'DELETE':
        return service.delete_asset(runtime, expedition_id, asset_id)
    return service.get_asset(runtime, expedition_id, asset_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/responses', methods=['GET'])
def api_expedition_responses(expedition_id: str):
    return service.get_responses(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/responses/export.csv', methods=['GET'])
def api_expedition_responses_csv(expedition_id: str):
    return service.export_responses_csv(get_runtime(), expedition_id)


# --- Public Zero-Login Learner API ---

@elearning_bp.route('/api/elearning/public/<share_token>', methods=['GET'])
def api_public_expedition(share_token: str):
    return service.public_get_expedition(get_runtime(), share_token)


@elearning_bp.route('/api/elearning/public/<share_token>/assets/<asset_id>', methods=['GET'])
def api_public_asset(share_token: str, asset_id: str):
    return service.public_get_asset(get_runtime(), share_token, asset_id)


def api_public_group_start(share_token: str):
    return service.public_start_group(get_runtime(), share_token)


@elearning_bp.record_once
def _register_academy_group_start(setup):
    # Keep the Academy-only route under this blueprint's public rate limits,
    # error handling and no-store policy without adding a Lecture Processor API.
    if setup.app.config.get('XPED_ACADEMY'):
        setup.add_url_rule('/api/elearning/public/<share_token>/start', view_func=api_public_group_start, methods=['POST'])


@elearning_bp.route('/api/elearning/public/<share_token>/responses', methods=['POST'])
def api_public_submit(share_token: str):
    return service.public_submit_response(get_runtime(), share_token)


@elearning_bp.route('/api/elearning/public/<share_token>/aggregates/<block_id>', methods=['GET'])
def api_public_aggregates(share_token: str, block_id: str):
    return service.public_get_aggregates(get_runtime(), share_token, block_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/participant-view', methods=['GET'])
def api_participant_view(expedition_id: str):
    return elearning_live.participant_view(get_runtime(), expedition_id)


# --- Live Interactive Presentation API ---

@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/live-sessions', methods=['POST'])
def api_live_session_create(expedition_id: str):
    return elearning_live.create_or_resume_live_session(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/live-sessions', methods=['GET'])
def api_live_session_running(expedition_id: str):
    return elearning_live.get_running_session(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/expeditions/<expedition_id>/live-status', methods=['GET'])
def api_live_session_status(expedition_id: str):
    return elearning_live.get_course_live_status(get_runtime(), expedition_id)


@elearning_bp.route('/api/elearning/live-sessions/<code>', methods=['PATCH'])
def api_live_session_update(code: str):
    return elearning_live.update_live_session(get_runtime(), code)


@elearning_bp.route('/api/elearning/live-sessions/<code>/presenter-state', methods=['GET'])
def api_live_session_presenter_state(code: str):
    return elearning_live.get_presenter_state(get_runtime(), code)


@elearning_bp.route('/api/elearning/public/live/<code>', methods=['GET'])
def api_public_live_state(code: str):
    return elearning_live.public_get_live_state(get_runtime(), code)


@elearning_bp.route('/api/elearning/public/live/<code>/assets/<asset_id>', methods=['GET'])
def api_public_live_asset(code: str, asset_id: str):
    return elearning_live.public_get_live_asset(get_runtime(), code, asset_id)


@elearning_bp.route('/api/elearning/public/live/<code>/answer', methods=['POST'])
def api_public_live_answer(code: str):
    return elearning_live.public_submit_live_answer(get_runtime(), code)
