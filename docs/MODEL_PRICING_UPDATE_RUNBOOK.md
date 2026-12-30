# Model Pricing Update Runbook

When Google updates Gemini model pricing, follow these steps to update the cost calculator.

## Steps

1. **Check official [models](https://ai.google.dev/gemini-api/docs/models), [pricing](https://ai.google.dev/gemini-api/docs/pricing), and [thinking settings](https://ai.google.dev/gemini-api/docs/thinking)**.

2. **Update `config/model_pricing.json`**. This file is the source of truth for admin cost analysis and the admin Cost Calculator:
   - Update the `version` field to today's date.
   - Update both `models` (calculator) and `pricing_table` (job reports), including standard, batch, audio, and long-context rates.
   - For an announced future rate change, add a `rate_schedule` with its ISO `effective_from` date to both entries. Rates switch automatically by UTC date, including when the config is cached.
   - Retain old model entries so historical jobs still have matching rates. Reports use the job's finish date (creation/start date when unavailable).
   - Update scenario model IDs. Flat short-context entries use `max_input_tokens` and `long_context_model` to select the higher tier in the calculator.

3. **Verify the admin pricing API**:
   - Start the app locally.
   - Open `/api/admin/model-pricing` as an admin user.
   - Confirm `version`, `pricing_as_of`, and the effective model rates. The API resolves today's flat calculator rates and preserves the dated `pricing_table` for historical reports.

4. **Update runtime model constants** (if model names changed):
   - Find `MODEL_SLIDES`, `MODEL_AUDIO`, `MODEL_INTEGRATION`, `MODEL_INTERVIEW`, `MODEL_INTERVIEW_CODING`, `MODEL_STUDY`, and `MODEL_TOOLS` in `lecture_processor/runtime/core.py`.
   - Update model strings and `MODEL_THINKING_POLICY` if needed.

5. **Deploy and verify**:
   - Open `/admin`, scroll to **Cost Calculator**.
   - Check that the calculated costs match your manual calculation.
   - Run `python -m pytest -q tests/test_model_pricing.py tests/test_admin_cost_analyzer.py tests/test_domain_ai_provider.py` and `npm run e2e -- e2e/admin-calculator.spec.js`.

## Current catalog (verified December 30, 2026)

| Stage | Model | Thinking | Standard in/out | Batch in/out |
|-------|-------|----------|-----------------|--------------|
| Slides, study tools, interview summaries and sections, extraction tools | `gemini-3.5-flash-lite` | minimal | $0.30 / $2.50 | $0.15 / $1.25 |
| All audio transcription, interview coding, notes integration | `gemini-helium` | high | $1.50 / $7.50 | $0.75 / $3.75 |

- Gemini Helium is a stable model without an announced shutdown date. It costs the same at every prompt length and for text and audio. Output rates include thinking tokens.
- It replaces Gemini 3.8 Flash, which costs the same from January 1, 2027, and Gemini 3.1 Pro Preview. Both remain in the catalogue for historical jobs, including the dated 3.8 Flash rate change.
- Google's upgrade table names Gemini Neon ($3.00 / $15.00) as the successor of 3.1 Pro Preview. Notes integration uses Helium for its price. If the merged notes disappoint, compare Helium with Neon first.
- `MODEL_THINKING_POLICY` is keyed by model. Stages on Gemini Helium therefore share one thinking level; a different level for one stage needs a per-stage policy first.
- Input, thinking and output share one window of 1,048,576 tokens on Helium, with at most 65,536 output tokens in a request. Audio counts as 32 tokens per second (115,200 per hour), so about 8.5 hours of audio leaves room for a full-length answer.
- Helium ignores `temperature` and `top_p`, and has no explicit context caching. The application sends neither.

## Rate Format

All rates are in **USD per 1 million tokens**. Example:
- `$0.10/M` means $0.10 per 1,000,000 input tokens
- Cost formula: `tokens × rate / 1,000,000`
