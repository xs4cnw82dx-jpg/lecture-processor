"""Quick capture: turn the user's words into planner tasks and events with one short AI call."""

from __future__ import annotations

from werkzeug.exceptions import RequestEntityTooLarge

from lecture_processor.domains.ai import provider as ai_provider
from lecture_processor.domains.ai.providers import factory as provider_factory
from lecture_processor.domains.ai.providers.contracts import TextPart
from lecture_processor.domains.analytics import events as analytics_events
from lecture_processor.domains.planner import extraction
from lecture_processor.domains.rate_limit import limiter as rate_limiter
from lecture_processor.services import access_service, upload_batch_support

STAGE = 'planner_extraction'
# Someone is waiting: one attempt, and the app keeps its own reading of the text when it fails.
REQUEST_TIMEOUT_MS = 20_000
RETRY_AFTER_SECONDS = 5
MAX_OUTPUT_TOKENS = 8192
# Room for the longest text, lists and calendars with every character escaped in JSON.
MAX_BODY_BYTES = 256 * 1024


def _read_json(request):
    request.max_content_length = MAX_BODY_BYTES
    try:
        return request.get_json(silent=True)
    except RequestEntityTooLarge:
        return None


def _failure(app_ctx, status, code):
    if status == 503:
        response = app_ctx.jsonify({
            'error': 'The planner assistant is busy right now. Please try again in a moment.',
            'error_code': code, 'retry_after_seconds': RETRY_AFTER_SECONDS,
        })
        response.headers['Retry-After'] = str(RETRY_AFTER_SECONDS)
        return response, 503
    return app_ctx.jsonify({
        'error': 'The planner assistant could not read this text. Please try again.', 'error_code': code,
    }), status


def _record_usage(app_ctx, decoded_token, tokens, started_at, failure_code):
    """Add the call to the admin cost reports. Never pass the text, the items or a raw error on."""
    if not tokens.stages:
        return
    app_ctx.save_job_log(
        str(app_ctx.uuid.uuid4()),
        {
            'user_id': decoded_token['uid'],
            'user_email': decoded_token.get('email', ''),
            'mode': 'planner-extract',
            'source_type': 'text',
            'status': 'error' if failure_code else 'complete',
            'error': failure_code,
            'failed_stage': STAGE if failure_code else '',
            'billing_mode': 'standard',
            'started_at': started_at,
            **tokens.as_dict(),
        },
        app_ctx.time.time(),
        # Costs belong in the reports; a quick capture is not a processed document.
        record_metrics=False,
    )


@access_service.require_user(
    allowlist=True, writes=True,
    unauthorized_error='Please sign in to continue', email_not_allowed_message='',
)
def extract_planner_items(app_ctx, request, decoded_token):
    try:
        capture = extraction.parse_request(_read_json(request))
    except extraction.ExtractionInputError as error:
        return app_ctx.jsonify({'error': str(error), 'error_code': 'invalid_request'}), 400

    not_ready = upload_batch_support.require_ai_processing_ready(app_ctx)
    if not_ready is not None:
        return not_ready

    uid = decoded_token['uid']
    allowed, retry_after = rate_limiter.check_rate_limit(
        key=f"planner_extract:{rate_limiter.normalize_rate_limit_key_part(uid, fallback='anon_uid', runtime=app_ctx)}",
        limit=app_ctx.PLANNER_EXTRACT_RATE_LIMIT_MAX_REQUESTS,
        window_seconds=app_ctx.PLANNER_EXTRACT_RATE_LIMIT_WINDOW_SECONDS,
        runtime=app_ctx,
    )
    if not allowed:
        analytics_events.log_rate_limit_hit('tools', retry_after, runtime=app_ctx)
        return rate_limiter.build_rate_limited_response(
            'Too many planner requests right now. Please wait and try again.', retry_after, runtime=app_ctx,
        )

    started_at = app_ctx.time.time()
    tokens = ai_provider.TokenAccumulator(runtime=app_ctx)
    items, status, failure_code = [], 200, ''
    try:
        instructions, data = extraction.build_prompt(app_ctx.PROMPT_PLANNER_EXTRACTION, capture)
        with provider_factory.open_provider_session(
            app_ctx, timeout_ms=REQUEST_TIMEOUT_MS, max_attempts=1,
        ) as session:
            result = session.generate(
                STAGE, [TextPart(instructions), TextPart(data)], schema=extraction.RESPONSE_SCHEMA,
                max_output_tokens=MAX_OUTPUT_TOKENS, operation_name='planner_extract',
                record_discarded=tokens.record_result,
            )
        tokens.record_result('planner_extract', result)
        items = extraction.parse_answer(result.text, capture)
    except extraction.UnusableAnswerError:
        status, failure_code = 502, 'unusable_answer'
    except Exception as error:
        busy = ai_provider.is_transient_provider_error(error, runtime=app_ctx)
        status, failure_code = (503, 'ai_unavailable') if busy else (502, 'ai_failed')
        # Tracebacks and provider messages can hold the text, so only the classified code is logged.
        app_ctx.logger.warning('Planner extraction failed (%s).',
                               ai_provider.classify_provider_error_code(error, runtime=app_ctx))
    _record_usage(app_ctx, decoded_token, tokens, started_at, failure_code)
    if failure_code:
        return _failure(app_ctx, status, failure_code)
    return app_ctx.jsonify({'items': items})
