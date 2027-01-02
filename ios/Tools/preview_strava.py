"""A small Strava for the preview server: signing in, uploads and the list of activities, all in memory.

It checks a strength file the way developers.strava.com/docs/uploads describes it, so a wrong file fails here too.
A test build sends everything for Strava to this server and never to Strava itself.
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone
from urllib.parse import urlencode

from flask import jsonify, redirect, request

SECRET = 'preview-secret'


def _problem(data) -> str | None:
    if data.get('version') != '1.0':
        return 'version must be "1.0"'
    for key in ('utc_offset', 'elapsed_time'):
        if not isinstance(data.get(key), int):
            return f'{key} must be an integer'
    if not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+-]\d\d:\d\d)', str(data.get('start_time'))):
        return 'start_time must be ISO 8601 with a timezone'
    sets = data.get('sets')
    if not isinstance(sets, list) or not sets:
        return 'sets must contain at least one set'
    for item in sets:
        if not re.fullmatch(r'[A-Z][A-Z0-9_]+', str(item.get('exercise_type'))):
            return 'unknown exercise_type'
        if any(key in item and not isinstance(item[key], int) for key in ('repetitions', 'duration')):
            return 'repetitions and duration must be integers'
    return None


def install_strava(app):
    uploads, activities = {}, []
    app.config['PREVIEW_STRAVA'] = activities

    def allowed():
        return request.headers.get('Authorization') == 'Bearer preview-access'

    @app.get('/strava/oauth/authorize')
    @app.get('/strava/oauth/mobile/authorize')
    def _strava_authorize():
        answer = {'state': request.args.get('state', ''), 'code': 'preview-code', 'scope': 'read,' + request.args.get('scope', '')}
        return redirect(request.args['redirect_uri'] + '?' + urlencode(answer))

    @app.post('/strava/oauth/token')
    def _strava_token():
        if request.form.get('client_secret') != SECRET:
            return jsonify({'message': 'Bad Request', 'errors': [{'resource': 'Application', 'field': 'client_id', 'code': 'invalid'}]}), 400
        return jsonify({'token_type': 'Bearer', 'access_token': 'preview-access', 'refresh_token': 'preview-refresh', 'expires_at': int(time.time()) + 21600,
                        'expires_in': 21600, 'scope': 'read activity:write activity:read', 'athlete': {'firstname': 'Sam', 'lastname': 'Example'}})

    @app.post('/strava/oauth/revoke')
    def _strava_revoke():
        return '', 200

    @app.get('/strava/api/v3/athlete/activities')
    def _strava_activities():
        if not allowed():
            return jsonify({'message': 'Authorization Error'}), 401
        return jsonify(activities)

    @app.post('/strava/api/v3/uploads')
    def _strava_upload():
        if not allowed():
            return jsonify({'message': 'Authorization Error'}), 401
        data = json.loads(request.files['file'].read())
        number, name = 9000 + len(uploads), request.form.get('external_id', '')
        # Strava knows an upload by its external id: after the activity was deleted, the same one only gets the old answer.
        old = next((item for item in uploads.values() if item['external_id'] == name and item['activity_id'] and not any(a['id'] == item['activity_id'] for a in activities)), None)
        if old:
            return _strava_upload_state(str(old['id'])), 201
        known = next((item for item in activities if item['external_id'] == name), None)
        error = f'{name} duplicate of activity {known["id"]}' if known else _problem(data)
        uploads[str(number)] = {'id': number, 'id_str': str(number), 'external_id': name, 'error': error, 'activity_id': None, 'asked': 0,
                                'status': 'There was an error processing your activity.' if error else 'Your activity is still being processed.',
                                'made': {**{key: request.form.get(key) for key in ('name', 'description', 'sport_type', 'visibility')}, 'external_id': name,
                                         'start_date': data.get('start_time'), 'elapsed_time': data.get('elapsed_time'), 'sets': data.get('sets')}}
        print(datetime.now(timezone.utc).isoformat(), 'strava upload', json.dumps(uploads[str(number)]['made'])[:1500], flush=True)
        return jsonify({key: value for key, value in uploads[str(number)].items() if key not in ('made', 'asked')}), 201

    @app.get('/strava/api/v3/uploads/<number>')
    def _strava_upload_state(number):
        item = uploads.get(number)
        if not item:
            return jsonify({'message': 'Record Not Found'}), 404
        item['asked'] += 1
        if item['activity_id'] and not any(a['id'] == item['activity_id'] for a in activities):
            return jsonify({'id': item['id'], 'id_str': item['id_str'], 'external_id': item['external_id'], 'error': None, 'activity_id': None, 'status': 'The created activity has been deleted.'})
        # As at Strava, reading the file takes a moment.
        if not item['error'] and item['asked'] >= 2 and not item['activity_id']:
            item.update(activity_id=7000000000 + int(number), status='Your activity is ready.')
            activities.append({**item['made'], 'id': item['activity_id']})
        return jsonify({key: value for key, value in item.items() if key not in ('made', 'asked')})

    @app.delete('/strava/activities/<int:number>')
    def _strava_delete(number):
        # What the user does on the website of Strava.
        activities[:] = [item for item in activities if item['id'] != number]
        return '', 204
