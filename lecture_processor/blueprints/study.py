from flask import Blueprint, request
from lecture_processor.domains.books.model import BookError

from lecture_processor.runtime.container import get_runtime
from lecture_processor.services import (
    interview_coding_service,
    planner_api_service,
    planner_extraction_service,
    study_api_service,
    study_progress_service,
    study_plan_service,
    study_run_service,
    study_picture_service,
    voice_note_service,
)

study_bp = Blueprint('study_api', __name__)

@study_bp.route('/api/study-plan/items/<session_id>/run', methods=['POST'])
def start_planned_study_run(session_id):
    return study_run_service.start_run(get_runtime(), request, session_id)


@study_bp.route('/api/study-plan/runs/<run_id>', methods=['PUT'])
def checkpoint_planned_study_run(run_id):
    return study_run_service.checkpoint_run(get_runtime(), request, run_id)


@study_bp.route('/api/study-plan/items/<session_id>/completion', methods=['POST'])
def complete_planned_study_session(session_id):
    return study_run_service.completion(get_runtime(), request, session_id)


@study_bp.route('/api/study-packs/<pack_id>/images', methods=['POST'])
def upload_study_picture(pack_id):
    try:
        return study_picture_service.upload(get_runtime(), request, pack_id)
    except BookError as error:
        return {'error': str(error)}, error.status


@study_bp.route('/api/study-packs/<pack_id>/images/<image_id>', methods=['GET'])
def get_study_picture(pack_id, image_id):
    try:
        return study_picture_service.get_image(get_runtime(), request, pack_id, image_id)
    except BookError as error:
        return {'error': str(error)}, error.status


@study_bp.route('/api/study-plan', methods=['GET'])
def get_study_plan():
    runtime = get_runtime()
    return study_plan_service.get_bootstrap(runtime, request)


@study_bp.route('/api/study-plan/membership', methods=['GET'])
def get_study_plan_membership():
    runtime = get_runtime()
    return study_plan_service.get_membership(runtime, request)


@study_bp.route('/api/study-plan/library', methods=['GET'])
def get_study_plan_library():
    runtime = get_runtime()
    return study_plan_service.get_library_page(runtime, request)


@study_bp.route('/api/study-plan/preferences', methods=['PUT'])
def update_study_plan_preferences():
    runtime = get_runtime()
    return study_plan_service.update_preferences(runtime, request)


@study_bp.route('/api/study-plan/goals', methods=['POST'])
def create_study_plan_goal():
    runtime = get_runtime()
    return study_plan_service.create_goal(runtime, request)


@study_bp.route('/api/study-plan/reset', methods=['POST'])
def reset_study_plan():
    return study_plan_service.reset_plan(get_runtime(), request)


@study_bp.route('/api/study-plan/goals/<goal_id>', methods=['PATCH'])
def update_study_plan_goal(goal_id):
    runtime = get_runtime()
    return study_plan_service.update_goal(runtime, request, goal_id)


@study_bp.route('/api/study-plan/goals/<goal_id>', methods=['DELETE'])
def archive_study_plan_goal(goal_id):
    runtime = get_runtime()
    return study_plan_service.archive_goal(runtime, request, goal_id)


@study_bp.route('/api/study-plan/preview', methods=['POST'])
def preview_study_plan():
    runtime = get_runtime()
    return study_plan_service.preview_plan(runtime, request)


@study_bp.route('/api/study-plan/apply', methods=['POST'])
def apply_study_plan():
    runtime = get_runtime()
    return study_plan_service.apply_plan(runtime, request)


@study_bp.route('/api/study-plan/items/<session_id>', methods=['PUT'])
def update_study_plan_item(session_id):
    runtime = get_runtime()
    return study_plan_service.update_plan_item(runtime, request, session_id)


@study_bp.route('/api/study-activity/sessions/<activity_id>', methods=['PUT'])
def update_study_activity(activity_id):
    runtime = get_runtime()
    return study_plan_service.update_activity(runtime, request, activity_id)


@study_bp.route('/api/study-plan/calendar-feeds', methods=['POST'])
def create_study_plan_calendar_feed():
    runtime = get_runtime()
    return study_plan_service.create_calendar_feed(runtime, request)


@study_bp.route('/api/study-plan/calendar-feeds/<feed_id>', methods=['DELETE'])
def revoke_study_plan_calendar_feed(feed_id):
    runtime = get_runtime()
    return study_plan_service.revoke_calendar_feed(runtime, request, feed_id)


@study_bp.route('/api/study-plan/calendar-feeds/<feed_id>/rotate', methods=['POST'])
def rotate_study_plan_calendar_feed(feed_id):
    runtime = get_runtime()
    return study_plan_service.rotate_calendar_feed(runtime, request, feed_id)


@study_bp.route('/calendar/feed/<path:token>.ics', methods=['GET'])
def get_study_plan_calendar_feed(token):
    runtime = get_runtime()
    return study_plan_service.get_calendar_feed(runtime, request, token)


@study_bp.route('/api/study-progress', methods=['GET'])
def get_study_progress():
    runtime = get_runtime()
    return study_api_service.get_study_progress(runtime, request)


@study_bp.route('/api/planner/settings', methods=['GET'])
def get_planner_settings():
    runtime = get_runtime()
    return planner_api_service.get_planner_settings(runtime, request)


@study_bp.route('/api/planner/settings', methods=['PUT'])
def update_planner_settings():
    runtime = get_runtime()
    return planner_api_service.update_planner_settings(runtime, request)


@study_bp.route('/api/planner/extract', methods=['POST'])
def extract_planner_items():
    runtime = get_runtime()
    return planner_extraction_service.extract_planner_items(runtime, request)


@study_bp.route('/api/planner/sessions', methods=['GET'])
def list_planner_sessions():
    runtime = get_runtime()
    return planner_api_service.list_planner_sessions(runtime, request)


@study_bp.route('/api/planner/sessions/<session_id>', methods=['PUT'])
def upsert_planner_session(session_id):
    runtime = get_runtime()
    return planner_api_service.upsert_planner_session(runtime, request, session_id)


@study_bp.route('/api/planner/sessions/<session_id>', methods=['DELETE'])
def delete_planner_session(session_id):
    runtime = get_runtime()
    return planner_api_service.delete_planner_session(runtime, request, session_id)


@study_bp.route('/api/study-progress', methods=['PUT'])
def update_study_progress():
    runtime = get_runtime()
    return study_api_service.update_study_progress(runtime, request)


@study_bp.route('/api/study-progress/due', methods=['GET'])
def get_due_study_cards():
    return study_progress_service.get_due_study_cards(get_runtime(), request)


@study_bp.route('/api/study-progress/summary', methods=['GET'])
def get_study_progress_summary():
    runtime = get_runtime()
    return study_api_service.get_study_progress_summary(runtime, request)


@study_bp.route('/api/study-progress/packs/<pack_id>', methods=['GET'])
def get_study_progress_pack(pack_id):
    runtime = get_runtime()
    return study_api_service.get_study_progress_pack(runtime, request, pack_id)


@study_bp.route('/api/study-packs', methods=['GET'])
def get_study_packs():
    runtime = get_runtime()
    return study_api_service.get_study_packs(runtime, request)


@study_bp.route('/api/study-packs', methods=['POST'])
def create_study_pack():
    runtime = get_runtime()
    return study_api_service.create_study_pack(runtime, request)


@study_bp.route('/api/study-packs/bulk-folder', methods=['PATCH'])
def bulk_move_study_packs():
    runtime = get_runtime()
    return study_api_service.bulk_move_study_packs(runtime, request)


@study_bp.route('/api/study-packs/<pack_id>', methods=['GET'])
def get_study_pack(pack_id):
    runtime = get_runtime()
    return study_api_service.get_study_pack(runtime, request, pack_id)


@study_bp.route('/api/study-packs/<pack_id>', methods=['PATCH'])
def update_study_pack(pack_id):
    runtime = get_runtime()
    return study_api_service.update_study_pack(runtime, request, pack_id)


@study_bp.route('/api/study-packs/<pack_id>', methods=['DELETE'])
def delete_study_pack(pack_id):
    runtime = get_runtime()
    return study_api_service.delete_study_pack(runtime, request, pack_id)


@study_bp.route('/api/study-folders', methods=['GET'])
def get_study_folders():
    runtime = get_runtime()
    return study_api_service.get_study_folders(runtime, request)


@study_bp.route('/api/study-packs/<pack_id>/audio', methods=['GET'])
def stream_study_pack_audio(pack_id):
    runtime = get_runtime()
    return study_api_service.stream_study_pack_audio(runtime, request, pack_id)


@study_bp.route('/api/study-packs/<pack_id>/audio-token', methods=['POST'])
def create_study_pack_audio_token(pack_id):
    runtime = get_runtime()
    return study_api_service.create_study_pack_audio_token(runtime, request, pack_id)


@study_bp.route('/api/study-packs/<pack_id>/audio-stream', methods=['GET'])
def stream_study_pack_audio_with_token(pack_id):
    runtime = get_runtime()
    return study_api_service.stream_study_pack_audio_with_token(runtime, request, pack_id)


@study_bp.route('/api/study-packs/<pack_id>/share', methods=['GET'])
def get_study_pack_share(pack_id):
    runtime = get_runtime()
    return study_api_service.get_study_pack_share(runtime, request, pack_id)


@study_bp.route('/api/study-packs/<pack_id>/share', methods=['PUT'])
def update_study_pack_share(pack_id):
    runtime = get_runtime()
    return study_api_service.update_study_pack_share(runtime, request, pack_id)


@study_bp.route('/api/study-folders', methods=['POST'])
def create_study_folder():
    runtime = get_runtime()
    return study_api_service.create_study_folder(runtime, request)


@study_bp.route('/api/study-folders/<folder_id>', methods=['PATCH'])
def update_study_folder(folder_id):
    runtime = get_runtime()
    return study_api_service.update_study_folder(runtime, request, folder_id)


@study_bp.route('/api/study-folders/<folder_id>', methods=['DELETE'])
def delete_study_folder(folder_id):
    runtime = get_runtime()
    return study_api_service.delete_study_folder(runtime, request, folder_id)


@study_bp.route('/api/study-folders/<folder_id>/share', methods=['GET'])
def get_study_folder_share(folder_id):
    runtime = get_runtime()
    return study_api_service.get_study_folder_share(runtime, request, folder_id)


@study_bp.route('/api/study-folders/<folder_id>/share', methods=['PUT'])
def update_study_folder_share(folder_id):
    runtime = get_runtime()
    return study_api_service.update_study_folder_share(runtime, request, folder_id)


@study_bp.route('/api/shared/<share_token>', methods=['GET'])
def get_public_study_share(share_token):
    runtime = get_runtime()
    return study_api_service.get_public_study_share(runtime, request, share_token)


@study_bp.route('/api/shared/<share_token>/packs/<pack_id>', methods=['GET'])
def get_public_shared_folder_pack(share_token, pack_id):
    runtime = get_runtime()
    return study_api_service.get_public_shared_folder_pack(runtime, request, share_token, pack_id)


@study_bp.route('/api/study-packs/<pack_id>/export-flashcards-csv', methods=['GET'])
def export_study_pack_flashcards_csv(pack_id):
    runtime = get_runtime()
    return study_api_service.export_study_pack_flashcards_csv(runtime, request, pack_id)


@study_bp.route('/api/study-packs/<pack_id>/export-notes', methods=['GET'])
def export_study_pack_notes(pack_id):
    runtime = get_runtime()
    return study_api_service.export_study_pack_notes(runtime, request, pack_id)


@study_bp.route('/api/study-packs/<pack_id>/export-source', methods=['GET'])
def export_study_pack_source(pack_id):
    runtime = get_runtime()
    return study_api_service.export_study_pack_source(runtime, request, pack_id)


@study_bp.route('/api/study-packs/<pack_id>/export-pdf', methods=['GET'])
def export_study_pack_pdf(pack_id):
    runtime = get_runtime()
    return study_api_service.export_study_pack_pdf(runtime, request, pack_id)


@study_bp.route('/api/study-packs/<pack_id>/export-annotated-pdf', methods=['POST'])
def export_study_pack_annotated_pdf(pack_id):
    runtime = get_runtime()
    return study_api_service.export_study_pack_annotated_pdf(runtime, request, pack_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>', methods=['GET'])
def get_interview_coding_state(pack_id):
    runtime = get_runtime()
    return interview_coding_service.get_coding_state(runtime, request, pack_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>/codes', methods=['POST'])
def create_interview_code(pack_id):
    runtime = get_runtime()
    return interview_coding_service.create_code(runtime, request, pack_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>/codes/<code_id>', methods=['PATCH'])
def update_interview_code(pack_id, code_id):
    runtime = get_runtime()
    return interview_coding_service.update_code(runtime, request, pack_id, code_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>/codes/<code_id>', methods=['DELETE'])
def delete_interview_code(pack_id, code_id):
    runtime = get_runtime()
    return interview_coding_service.delete_code(runtime, request, pack_id, code_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>/codes/<code_id>/merge', methods=['POST'])
def merge_interview_code(pack_id, code_id):
    runtime = get_runtime()
    return interview_coding_service.merge_code(runtime, request, pack_id, code_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>/quotations', methods=['POST'])
def create_interview_quotation(pack_id):
    runtime = get_runtime()
    return interview_coding_service.create_quotation(runtime, request, pack_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>/quotations/<quotation_id>', methods=['PATCH'])
def update_interview_quotation(pack_id, quotation_id):
    runtime = get_runtime()
    return interview_coding_service.update_quotation(runtime, request, pack_id, quotation_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>/quotations/<quotation_id>', methods=['DELETE'])
def delete_interview_quotation(pack_id, quotation_id):
    runtime = get_runtime()
    return interview_coding_service.delete_quotation(runtime, request, pack_id, quotation_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>/ai-runs', methods=['POST'])
def start_interview_ai_coding_run(pack_id):
    runtime = get_runtime()
    return interview_coding_service.start_ai_coding_run(runtime, request, pack_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>/ai-runs/<run_id>/accept', methods=['POST'])
def accept_interview_ai_coding_run(pack_id, run_id):
    runtime = get_runtime()
    return interview_coding_service.accept_ai_coding_run(runtime, request, pack_id, run_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>/ai-runs/<run_id>', methods=['GET'])
def get_interview_ai_coding_run(pack_id, run_id):
    runtime = get_runtime()
    return interview_coding_service.get_ai_coding_run(runtime, request, pack_id, run_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>/ai-runs/<run_id>/reject', methods=['POST'])
def reject_interview_ai_coding_run(pack_id, run_id):
    runtime = get_runtime()
    return interview_coding_service.reject_ai_coding_run(runtime, request, pack_id, run_id)


@study_bp.route('/api/interview-coding/packs/<pack_id>/export-pdf', methods=['GET'])
def export_interview_coding_pdf(pack_id):
    runtime = get_runtime()
    return interview_coding_service.export_coding_pdf(runtime, request, pack_id)


@study_bp.route('/api/voice-notes', methods=['POST'])
def create_voice_note():
    runtime = get_runtime()
    return voice_note_service.create_voice_note(runtime, request)


@study_bp.route('/api/voice-notes', methods=['GET'])
def list_voice_notes():
    runtime = get_runtime()
    return voice_note_service.list_voice_notes(runtime, request)


@study_bp.route('/api/voice-notes/jobs/<job_id>', methods=['GET'])
def get_voice_note_job_status(job_id):
    runtime = get_runtime()
    return voice_note_service.get_voice_note_job_status(runtime, request, job_id)


@study_bp.route('/api/voice-notes/<pack_id>/metadata', methods=['PATCH'])
def update_voice_note_metadata(pack_id):
    runtime = get_runtime()
    return voice_note_service.update_voice_note_metadata(runtime, request, pack_id)


@study_bp.route('/api/voice-notes/<pack_id>/study-tools', methods=['POST'])
def regenerate_voice_note_study_tools(pack_id):
    runtime = get_runtime()
    return voice_note_service.regenerate_voice_note_study_tools(runtime, request, pack_id)


@study_bp.route('/api/study-plan/calendar/google', methods=['GET', 'PATCH'])
def study_google_calendar():
    from lecture_processor.services import calendar_sync_service
    return calendar_sync_service.handle(get_runtime(), request, 'status' if request.method == 'GET' else 'settings')


@study_bp.route('/api/study-plan/calendar/google/connect', methods=['POST'])
def connect_study_google_calendar():
    from lecture_processor.services import calendar_sync_service
    return calendar_sync_service.handle(get_runtime(), request, 'connect')


@study_bp.route('/api/study-plan/calendar/google/callback', methods=['GET'])
def callback_study_google_calendar():
    from lecture_processor.services import calendar_sync_service
    return calendar_sync_service.callback(get_runtime(), request)


@study_bp.route('/api/study-plan/calendar/google/sync', methods=['POST'])
def sync_study_google_calendar():
    from lecture_processor.services import calendar_sync_service
    return calendar_sync_service.handle(get_runtime(), request, 'sync')


@study_bp.route('/api/study-plan/calendar/google/disconnect', methods=['POST'])
def disconnect_study_google_calendar():
    from lecture_processor.services import calendar_sync_service
    return calendar_sync_service.handle(get_runtime(), request, 'disconnect')


@study_bp.route('/internal/study-plan/calendar-sync/drain', methods=['POST'])
def drain_study_google_calendar():
    from lecture_processor.services import calendar_sync_service
    return calendar_sync_service.internal_drain(get_runtime(), request)
