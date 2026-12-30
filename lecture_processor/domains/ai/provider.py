import os
import random
import time

from lecture_processor.runtime.environment import parse_int
from lecture_processor.runtime.container import resolve_runtime as _resolve_runtime
from lecture_processor.domains.ai.providers import gemini
from lecture_processor.domains.ai.providers.contracts import GenerationResult
from lecture_processor.domains.ai.providers.errors import ProviderRequestError
from lecture_processor.domains.ai.providers.usage import finite_cost_usd

try:
    from google.genai import types as genai_types
except Exception:
    genai_types = None


def _get_types_module(runtime):
    return getattr(runtime, 'types', None) or genai_types


def _safe_int_env(runtime, name, default=0, minimum=1, maximum=100000):
    os_module = getattr(runtime, 'os', os)
    return parse_int(os_module.getenv(name, str(default)), default, minimum, maximum)


def _build_thinking_config(model_name, runtime=None):
    """Build a ThinkingConfig for the given model based on MODEL_THINKING_POLICY."""
    return gemini.build_thinking_config(model_name, _resolve_runtime(runtime))


def get_provider_status_code(error, runtime=None):
    _ = runtime
    if isinstance(error, ProviderRequestError):
        return error.provider_code or error.status_code
    if error is None:
        return None
    for attr in ('status_code', 'code'):
        value = getattr(error, attr, None)
        if isinstance(value, int) and value > 0:
            return value
        if isinstance(value, str) and value.isdigit():
            return int(value)
    response = getattr(error, 'response', None)
    if response is not None:
        value = getattr(response, 'status_code', None)
        if isinstance(value, int) and value > 0:
            return value
    return None


def classify_provider_error_code(error, runtime=None):
    if isinstance(error, ProviderRequestError):
        return error.error_code
    status_code = get_provider_status_code(error, runtime=runtime)
    if status_code:
        return f'HTTP_{status_code}'
    text = str(error or '').lower()
    if 'timeout' in text or 'timed out' in text or 'deadline exceeded' in text:
        return 'TIMEOUT'
    if 'resource exhausted' in text or 'rate limit' in text or 'too many requests' in text:
        return 'RATE_LIMIT'
    if 'unavailable' in text or 'temporarily unavailable' in text:
        return 'UNAVAILABLE'
    if 'connection reset' in text:
        return 'CONNECTION_RESET'
    return 'GENERIC'


def is_transient_provider_error(error, runtime=None):
    if isinstance(error, ProviderRequestError):
        return error.retryable
    resolved_runtime = _resolve_runtime(runtime)
    status_code = get_provider_status_code(error, runtime=resolved_runtime)
    transient_codes = getattr(resolved_runtime, 'PROVIDER_TRANSIENT_STATUS_CODES', {408, 409, 425, 429, 500, 502, 503, 504})
    if status_code is not None and 400 <= status_code < 600:
        return status_code in transient_codes
    if isinstance(error, (TimeoutError, ConnectionError)):
        return True
    hints = getattr(
        resolved_runtime,
        'PROVIDER_TRANSIENT_MESSAGE_HINTS',
        (
            'timeout',
            'timed out',
            'temporarily unavailable',
            'try again',
            'resource exhausted',
            'unavailable',
            'internal error',
            'connection reset',
            'deadline exceeded',
        ),
    )
    text = str(error or '').lower()
    return any((fragment in text for fragment in hints))


def run_with_provider_retry(operation_name, func, retry_tracker=None, runtime=None, max_attempts=None):
    resolved_runtime = _resolve_runtime(runtime)
    attempts = max(
        1,
        int(
            getattr(
                resolved_runtime,
                'PROVIDER_RETRY_MAX_ATTEMPTS',
                _safe_int_env(resolved_runtime, 'PROVIDER_RETRY_MAX_ATTEMPTS', 3, minimum=1, maximum=6),
            )
            or 1
        ),
    )
    if max_attempts is not None:
        attempts = max(1, min(attempts, int(max_attempts)))
    base_seconds = float(getattr(resolved_runtime, 'PROVIDER_RETRY_BASE_SECONDS', 1.2) or 1.2)
    max_seconds = float(getattr(resolved_runtime, 'PROVIDER_RETRY_MAX_SECONDS', 10.0) or 10.0)
    rng = getattr(resolved_runtime, 'random', random)
    logger = getattr(resolved_runtime, 'logger', None)
    time_module = getattr(resolved_runtime, 'time', time)

    last_error = None
    for attempt in range(1, attempts + 1):
        try:
            result = func()
            if retry_tracker is not None:
                retry_tracker[operation_name] = max(retry_tracker.get(operation_name, 0), attempt - 1)
            return result
        except Exception as error:
            last_error = error
            transient = is_transient_provider_error(error, runtime=resolved_runtime)
            if retry_tracker is not None:
                retry_tracker[operation_name] = max(retry_tracker.get(operation_name, 0), attempt)
            if (not transient) or attempt >= attempts:
                raise
            delay = min(max_seconds, base_seconds * 2 ** (attempt - 1))
            delay += rng.uniform(0.0, 0.4)
            if logger is not None:
                logger.warning(
                    'Transient provider error during %s (attempt %s/%s, code=%s): %s. Retrying in %.1fs',
                    operation_name,
                    attempt,
                    attempts,
                    classify_provider_error_code(error, runtime=resolved_runtime),
                    error,
                    delay,
                )
            time_module.sleep(delay)
    if last_error is not None:
        raise last_error


def extract_token_usage(response, runtime=None):
    _ = runtime
    """Extract token counts from a Gemini response's usage_metadata."""
    meta = getattr(response, 'usage_metadata', None)
    if not meta:
        return {'input_tokens': 0, 'output_tokens': 0, 'total_tokens': 0}
    return {
        'input_tokens': getattr(meta, 'prompt_token_count', 0) or 0,
        'output_tokens': (getattr(meta, 'candidates_token_count', 0) or 0)
        + (getattr(meta, 'thoughts_token_count', 0) or 0),
        'total_tokens': getattr(meta, 'total_token_count', 0) or 0,
    }


class TokenAccumulator:
    """Accumulates token usage across multiple AI calls in a processing job."""

    def __init__(self, runtime=None):
        self._runtime = _resolve_runtime(runtime)
        self.stages = {}
        self.input_total = 0
        self.output_total = 0
        self.total = 0

    def record(self, stage_name, response, model=None, billing_mode='standard', input_modality='text'):
        usage = extract_token_usage(response, runtime=self._runtime)
        return self.record_usage(
            stage_name,
            usage,
            model=model,
            billing_mode=billing_mode,
            input_modality=input_modality,
        )

    def record_result(self, stage_name, result, *, billing_mode='standard', input_modality='text'):
        if not isinstance(stage_name, str) or not stage_name.strip():
            raise ValueError('A generation stage name is required.')
        if stage_name in self.stages:
            raise ValueError('This generation stage is already recorded.')
        if not isinstance(result, GenerationResult) or result.provider not in {'gemini', 'fake', 'openrouter'}:
            raise ValueError('Unsupported generation result provider.')
        usage = {
            'input_tokens': result.usage.input_tokens,
            'output_tokens': result.usage.output_tokens,
            'total_tokens': result.usage.total_tokens,
        }
        if result.provider == 'openrouter':
            usage.update(provider='openrouter', thinking_tokens=result.usage.thinking_tokens,
                         cost_usd=result.usage.cost_usd)
        return self.record_usage(stage_name, usage, model=result.model,
                                 billing_mode=billing_mode, input_modality=input_modality)

    def record_usage(self, stage_name, usage, model=None, billing_mode='standard', input_modality='text'):
        normalized = {
            'input_tokens': int((usage or {}).get('input_tokens', 0) or 0),
            'output_tokens': int((usage or {}).get('output_tokens', 0) or 0),
            'total_tokens': int((usage or {}).get('total_tokens', 0) or 0),
            'model': str(model or '').strip(),
            'billing_mode': str(billing_mode or 'standard').strip() or 'standard',
            'input_modality': str(input_modality or 'text').strip() or 'text',
        }
        if (usage or {}).get('provider') == 'openrouter':
            normalized['provider'] = 'openrouter'
            normalized['thinking_tokens'] = max(0, int((usage or {}).get('thinking_tokens', 0) or 0))
            cost = finite_cost_usd((usage or {}).get('cost_usd'))
            if cost is not None:
                normalized['cost_usd'] = cost
        self.stages[stage_name] = normalized
        self.input_total += normalized['input_tokens']
        self.output_total += normalized['output_tokens']
        self.total += normalized['total_tokens']
        return normalized

    def as_dict(self):
        return {
            'token_usage_by_stage': self.stages,
            'token_input_total': self.input_total,
            'token_output_total': self.output_total,
            'token_total': self.total,
        }


def generate_with_policy(model, contents, max_output_tokens=65536, retry_tracker=None, operation_name=None, runtime=None):
    """Unified generation wrapper that applies model-specific thinking config."""
    resolved_runtime = _resolve_runtime(runtime)
    prepared = gemini.prepare_native_call(resolved_runtime, model, max_output_tokens)
    return run_with_provider_retry(
        operation_name or f'generate_content:{model}',
        lambda: gemini.generate_native_once(prepared, model, contents),
        retry_tracker=retry_tracker,
        runtime=resolved_runtime,
    )


def generate_with_optional_thinking(
    model,
    prompt_text,
    max_output_tokens=65536,
    retry_tracker=None,
    operation_name=None,
    runtime=None,
):
    """Convenience wrapper for text-only prompts. Uses model policy for thinking config."""
    resolved_runtime = _resolve_runtime(runtime)
    types_module = _get_types_module(resolved_runtime)
    if types_module and hasattr(types_module, 'Content') and hasattr(types_module, 'Part'):
        contents = [
            types_module.Content(
                role='user',
                parts=[types_module.Part.from_text(text=prompt_text)],
            )
        ]
    else:
        contents = [prompt_text]

    return generate_with_policy(
        model,
        contents,
        max_output_tokens=max_output_tokens,
        retry_tracker=retry_tracker,
        operation_name=operation_name,
        runtime=resolved_runtime,
    )
