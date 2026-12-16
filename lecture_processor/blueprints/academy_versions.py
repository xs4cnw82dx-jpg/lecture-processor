"""Browse, compare, copy and remove saved course versions."""
from flask import Blueprint, jsonify, request
from google.api_core.exceptions import GoogleAPICallError

from lecture_processor.blueprints.elearning import storage_error_response
from lecture_processor.domains.elearning import model
from lecture_processor.runtime.container import get_runtime
from lecture_processor.services import academy_versions

academy_versions_bp = Blueprint('academy_versions', __name__, url_prefix='/api/academy/courses/<expedition_id>/versions')


@academy_versions_bp.errorhandler(model.ElearningError)
def _declined(error):
    return jsonify(error=str(error)), error.status


@academy_versions_bp.errorhandler(GoogleAPICallError)
def _unavailable(error):
    return storage_error_response(error)


@academy_versions_bp.get('')
def list_versions(expedition_id):
    return academy_versions.list_versions(get_runtime(), expedition_id, request.args.get('before'))


@academy_versions_bp.get('/<version_id>')
def version_changes(expedition_id, version_id):
    return academy_versions.version_changes(get_runtime(), expedition_id, version_id)


@academy_versions_bp.post('/<version_id>/copy')
def copy_version(expedition_id, version_id):
    return academy_versions.copy_version(get_runtime(), expedition_id, version_id)


@academy_versions_bp.delete('/<version_id>')
def delete_version(expedition_id, version_id):
    return academy_versions.delete_version(get_runtime(), expedition_id, version_id)
