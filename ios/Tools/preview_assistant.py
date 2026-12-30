"""Stand-ins for the Claude and OpenAI APIs, as strict as the real ones about what the app sends.

They follow one script: look at the planning, propose changes with what they found, and close with a sentence.
"""

import base64
import json
import time
from datetime import date, timedelta

SIGNATURE = 'preview-signature'
_seen = {}


def _event(value):
    return f"event: {value['type']}\ndata: {json.dumps(value, ensure_ascii=False)}\n\n"


def _pieces(text, size=14):
    return [text[i:i + size] for i in range(0, len(text), size)]


def _plan(planning):
    """Move what is late to tomorrow, plan a loose task and add one appointment."""
    tomorrow = (date.today() + timedelta(days=1)).isoformat()
    changes = [{'action': 'update', 'ref': item['ref'], 'date': tomorrow, 'time': '09:00'} for item in planning.get('overdue', [])[:2]]
    changes += [{'action': 'update', 'ref': item['ref'], 'date': tomorrow, 'time': '14:00', 'priority': 2} for item in planning.get('tasks_without_date', [])[:1]]
    changes.append({'action': 'create', 'kind': 'appointment', 'title': 'Weekplanning doornemen', 'date': tomorrow, 'time': '17:00', 'duration_minutes': 30, 'location': 'Thuis'})
    return {'summary': 'Zet wat te laat is op morgen en maakt ruimte vrij', 'changes': changes}


def _run():
    """What a model would read from screenshots of a made-up run."""
    day = date.today() - timedelta(days=1)
    splits = [{'km': 1, 'seconds': seconds, 'heart_rate': rate, 'cadence': 164} for seconds, rate in zip((338, 335, 352, 349, 344, 341, 340, 336), (138, 149, 147, 148, 150, 152, 153, 154))]
    splits.append({'km': 0.3, 'seconds': 97, 'heart_rate': 155, 'cadence': 167})
    return {'summary': 'Bewaart je run van gisteren', 'user_max_heart_rate': 198, 'runs': [{
        'date': day.isoformat(), 'time': '07:10', 'distance_km': 8.3, 'duration_seconds': sum(item['seconds'] for item in splits), 'kind': 'easy',
        'average_heart_rate': 149, 'max_heart_rate': 158, 'cadence': 164, 'ascent_m': 18, 'calories': 510, 'vo2max': 52, 'recovery_hours': 14, 'splits': splits}]}


def _step(results, has_images=False):
    """The next move: a text and maybe a tool call."""
    if not results and has_images:
        return 'Ik vergelijk de screenshots met je eerdere runs.', ('get_running', {})
    if results and results[-1][0] == 'get_running':
        return 'De screenshots horen bij één run.', ('propose_runs', _run())
    if results and results[-1][0] == 'propose_runs' and ': done' in results[-1][1]:
        return 'Bewaard. Je hartslag bleef **onder 80%** van je maximum en liep nauwelijks op, dus dit tempo past bij rustige kilometers. Houd de volgende run ook rustig, want vrijdag staan er zware benen op het programma.', None
    if not results:
        start = date.today()
        return 'Ik kijk eerst wat er de komende week staat.', ('get_planning', {'from': start.isoformat(), 'to': (start + timedelta(days=7)).isoformat()})
    name, output = results[-1]
    if name == 'get_planning':
        return 'Morgen heb je de meeste ruimte, dus daar zet ik het naartoe.', ('propose_changes', _plan(json.loads(output)))
    if 'declined this proposal' in output:
        return 'Goed, ik laat alles staan zoals het is.', None
    done = sum(': done' in line for line in output.splitlines())
    return f'Klaar: **{done} wijzigingen** staan in je planning. Vrijdag blijft vol, dus plan daar niets meer bij.', None


def _claude_error(jsonify, message, status=400, kind='invalid_request_error'):
    return jsonify({'type': 'error', 'error': {'type': kind, 'message': message}}), status


def install_assistants(app):
    from flask import Response, jsonify, request

    @app.get('/preview-anthropic/v1/models')
    @app.get('/preview-openai/v1/models')
    def preview_models():
        key = request.headers.get('x-api-key') or request.headers.get('Authorization', '').removeprefix('Bearer ')
        return jsonify({'data': []}) if key.startswith('preview-only') else _claude_error(jsonify, 'invalid x-api-key', 401, 'authentication_error')

    @app.post('/preview-anthropic/v1/messages')
    def preview_claude():
        body = request.get_json(force=True)
        if request.headers.get('x-api-key') != 'preview-only' or request.headers.get('anthropic-version') != '2026-10-21':
            return _claude_error(jsonify, 'missing key or version', 401, 'authentication_error')
        messages = body.get('messages') or []
        if not body.get('max_tokens') or not messages or messages[0]['role'] != 'user' or not body.get('stream'):
            return _claude_error(jsonify, 'max_tokens, stream and a first user message are required')
        if 'fallbacks' in body and 'server-side-fallback-2026-07-01' not in request.headers.get('anthropic-beta', ''):
            return _claude_error(jsonify, 'fallbacks: Extra inputs are not permitted')
        names, open_calls, results, has_images = {}, set(), [], False
        for message in messages:
            answered = {block.get('tool_use_id') for block in message['content'] if block['type'] == 'tool_result'}
            if open_calls and answered != open_calls:
                return _claude_error(jsonify, 'tool_use ids were found without tool_result blocks immediately after')
            open_calls = set()
            for block in message['content']:
                if block['type'] == 'thinking' and block.get('signature') != SIGNATURE:
                    return _claude_error(jsonify, 'Invalid signature in thinking block')
                if block['type'] == 'tool_use':
                    names[block['id']] = block['name']
                    open_calls.add(block['id'])
                if block['type'] == 'tool_result':
                    results.append((names[block['tool_use_id']], block['content']))
                if block['type'] == 'image':
                    source = block.get('source', {})
                    if source.get('type') != 'base64' or not base64.b64decode(source.get('data', ''), validate=True).startswith(b'\xff\xd8'):
                        return _claude_error(jsonify, 'image: Could not process image')
                    has_images = True
                if block['type'] == 'text' and message['role'] == 'user':
                    results = []
        # The real API ties thinking to everything before it.
        prefix = json.dumps([body['system'][0]['text'], body['tools'], messages[0]], sort_keys=True)
        if len(messages) > 1 and prefix not in _seen:
            return _claude_error(jsonify, 'The block is bound to a different conversation')
        _seen[prefix] = True
        text, call = _step(results, has_images)

        def stream():
            yield _event({'type': 'message_start', 'message': {'id': 'msg_1', 'usage': {'input_tokens': 900, 'cache_read_input_tokens': 2100 if results else 0, 'cache_creation_input_tokens': 0 if results else 2100, 'output_tokens': 1}}})
            yield _event({'type': 'content_block_start', 'index': 0, 'content_block': {'type': 'thinking', 'thinking': '', 'signature': ''}})
            yield _event({'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'signature_delta', 'signature': SIGNATURE}})
            yield _event({'type': 'content_block_stop', 'index': 0})
            yield _event({'type': 'content_block_start', 'index': 1, 'content_block': {'type': 'text', 'text': ''}})
            for piece in _pieces(text):
                time.sleep(0.03)
                yield _event({'type': 'content_block_delta', 'index': 1, 'delta': {'type': 'text_delta', 'text': piece}})
            yield _event({'type': 'content_block_stop', 'index': 1})
            if call:
                yield _event({'type': 'content_block_start', 'index': 2, 'content_block': {'type': 'tool_use', 'id': f'toolu_{len(messages)}', 'name': call[0], 'input': {}}})
                for piece in _pieces(json.dumps(call[1], ensure_ascii=False), 40):
                    yield _event({'type': 'content_block_delta', 'index': 2, 'delta': {'type': 'input_json_delta', 'partial_json': piece}})
                yield _event({'type': 'content_block_stop', 'index': 2})
            yield _event({'type': 'message_delta', 'delta': {'stop_reason': 'tool_use' if call else 'end_turn'}, 'usage': {'output_tokens': 240}})
            yield _event({'type': 'message_stop'})
        return Response(stream(), mimetype='text/event-stream')

    @app.post('/preview-openai/v1/responses')
    def preview_openai():
        body = request.get_json(force=True)
        if request.headers.get('Authorization') != 'Bearer preview-only':
            return jsonify({'error': {'code': 'invalid_api_key', 'message': 'Incorrect API key provided'}}), 401
        if body.get('store') is not False or not body.get('stream') or not body.get('instructions'):
            return jsonify({'error': {'code': None, 'message': 'store must be false here'}}), 400
        names, open_calls, results, has_images = {}, set(), [], False
        for item in body['input']:
            kind = item.get('type', 'message')
            if kind == 'reasoning' and item.get('encrypted_content') != SIGNATURE:
                return jsonify({'error': {'code': 'invalid_encrypted_content', 'message': 'The encrypted content could not be verified.'}}), 400
            if kind == 'function_call':
                names[item['call_id']] = item['name']
                open_calls.add(item['call_id'])
            if kind == 'function_call_output':
                open_calls.discard(item['call_id'])
                results.append((names[item['call_id']], item['output']))
            if kind == 'message' and item['role'] == 'user':
                results = []
                has_images = has_images or any(part.get('type') == 'input_image' and part.get('image_url', '').startswith('data:image/jpeg;base64,') for part in item['content'] if isinstance(part, dict))
        if open_calls:
            return jsonify({'error': {'code': None, 'message': 'No tool output found for function call'}}), 400
        text, call = _step(results, has_images)

        def stream():
            output = [{'type': 'reasoning', 'id': 'rs_1', 'summary': [], 'encrypted_content': SIGNATURE},
                      {'type': 'message', 'id': 'msg_1', 'role': 'assistant', 'status': 'completed', 'content': [{'type': 'output_text', 'text': text, 'annotations': []}]}]
            for piece in _pieces(text):
                time.sleep(0.03)
                yield _event({'type': 'response.output_text.delta', 'item_id': 'msg_1', 'delta': piece})
            if call:
                item = {'type': 'function_call', 'id': 'fc_1', 'call_id': f"call_{len(body['input'])}", 'name': call[0], 'arguments': json.dumps(call[1], ensure_ascii=False), 'status': 'completed'}
                yield _event({'type': 'response.output_item.added', 'item': {**item, 'arguments': ''}})
                output.append(item)
            yield _event({'type': 'response.completed', 'response': {'id': 'resp_1', 'status': 'completed', 'output': output, 'usage': {'input_tokens': 3000, 'input_tokens_details': {'cached_tokens': 2100 if results else 0}, 'output_tokens': 240}}})
        return Response(stream(), mimetype='text/event-stream')
