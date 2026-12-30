EXPECTED_ROUTES = [
    ('GET', '/batch_status/<batch_id>', 'pages.batch_detail_page'),
    ('PATCH', '/api/batch/jobs/<batch_id>/visibility', 'upload_api.set_batch_visibility'),
    ('GET', '/books', 'books.studio'),
    ('GET', '/books/<book_id>', 'books.studio'),
    ('GET', '/books/shared/<token>', 'books.studio'),
    ('GET', '/api/books', 'books.library'),
    ('POST', '/api/books', 'books.library'),
    ('POST', '/api/books/share-session', 'books.share_session'),
    ('GET', '/api/books/fonts', 'books.book_fonts'),
    ('POST', '/api/books/export', 'books.export_book'),
    ('GET', '/api/books/<book_id>', 'books.book'),
    ('PUT', '/api/books/<book_id>', 'books.book'),
    ('PATCH', '/api/books/<book_id>', 'books.book'),
    ('GET', '/api/books/<book_id>/revision', 'books.revision'),
    ('POST', '/api/books/<book_id>/lease', 'books.lease'),
    ('GET', '/api/books/<book_id>/sharing', 'books.sharing'),
    ('POST', '/api/books/<book_id>/sharing', 'books.sharing'),
    ('GET', '/api/books/<book_id>/comments', 'books.comments'),
    ('POST', '/api/books/<book_id>/comments', 'books.comments'),
    ('GET', '/api/books/<book_id>/history', 'books.history'),
    ('POST', '/api/books/<book_id>/history', 'books.history'),
    ('POST', '/api/books/<book_id>/assets', 'books.upload_asset'),
    ('GET', '/api/books/<book_id>/backup', 'books.backup'),
    ('GET', '/api/books/<book_id>/assets/<asset_id>', 'books.asset'),
    ('DELETE', '/api/books/<book_id>/assets/<asset_id>', 'books.asset'),

    ('GET', '/physio/elearning', 'elearning.studio_dashboard_page'),
    ('GET', '/physio/elearning/<expedition_id>/edit', 'elearning.studio_builder_page'),
    ('GET', '/elearning/translate/<grant_token>', 'elearning.translator_page'),
    ('GET', '/physio/elearning/<expedition_id>/responses', 'elearning.studio_responses_page'),
    ('GET', '/elearning/p/<share_token>', 'elearning.public_player_page'),
    ('GET', '/api/elearning/expeditions', 'elearning.api_expeditions'),
    ('POST', '/api/elearning/expeditions', 'elearning.api_expeditions'),
    ('GET', '/api/elearning/admin/statistics', 'elearning.api_studio_statistics'),
    ('GET', '/api/elearning/admin/expeditions/<expedition_id>/sharing', 'elearning.api_studio_admin_sharing'),
    ('POST', '/api/elearning/admin/expeditions/<expedition_id>/sharing', 'elearning.api_studio_admin_sharing'),
    ('GET', '/api/elearning/expeditions/<expedition_id>/content-export', 'elearning.api_course_content_export'),
    ('POST', '/api/elearning/import-preview', 'elearning.api_import_preview'),
    ('POST', '/api/elearning/grant-session', 'elearning.api_grant_session'),
    ('GET', '/api/elearning/expeditions/<expedition_id>', 'elearning.api_expedition_detail'),
    ('PUT', '/api/elearning/expeditions/<expedition_id>', 'elearning.api_expedition_detail'),
    ('DELETE', '/api/elearning/expeditions/<expedition_id>', 'elearning.api_expedition_detail'),
    ('POST', '/api/elearning/expeditions/<expedition_id>/duplicate', 'elearning.api_expedition_duplicate'),
    ('GET', '/api/elearning/expeditions/<expedition_id>/revision', 'elearning.api_expedition_revision'),
    ('POST', '/api/elearning/expeditions/<expedition_id>/lease', 'elearning.api_expedition_lease'),
    ('GET', '/api/elearning/expeditions/<expedition_id>/sharing', 'elearning.api_expedition_sharing'),
    ('POST', '/api/elearning/expeditions/<expedition_id>/sharing', 'elearning.api_expedition_sharing'),
    ('POST', '/api/elearning/expeditions/<expedition_id>/translations', 'elearning.api_expedition_translations'),
    ('GET', '/api/elearning/expeditions/<expedition_id>/translations/export.csv', 'elearning.api_expedition_translations_export'),
    ('POST', '/api/elearning/expeditions/<expedition_id>/translations/import', 'elearning.api_expedition_translations_import'),
    ('GET', '/api/elearning/expeditions/<expedition_id>/assets', 'elearning.api_expedition_upload_asset'),
    ('POST', '/api/elearning/expeditions/<expedition_id>/assets', 'elearning.api_expedition_upload_asset'),
    ('GET', '/api/elearning/expeditions/<expedition_id>/assets/<asset_id>', 'elearning.api_expedition_asset'),
    ('DELETE', '/api/elearning/expeditions/<expedition_id>/assets/<asset_id>', 'elearning.api_expedition_asset'),
    ('GET', '/api/elearning/expeditions/<expedition_id>/responses', 'elearning.api_expedition_responses'),
    ('GET', '/api/elearning/expeditions/<expedition_id>/responses/export.csv', 'elearning.api_expedition_responses_csv'),
    ('GET', '/api/elearning/public/<share_token>', 'elearning.api_public_expedition'),
    ('GET', '/api/elearning/public/<share_token>/assets/<asset_id>', 'elearning.api_public_asset'),
    ('POST', '/api/elearning/public/<share_token>/responses', 'elearning.api_public_submit'),
    ('GET', '/api/elearning/public/<share_token>/aggregates/<block_id>', 'elearning.api_public_aggregates'),
    ('GET', '/api/elearning/live-sessions/<code>/presenter-state', 'elearning.api_live_session_presenter_state'),
    ('GET', '/api/elearning/public/live/<code>', 'elearning.api_public_live_state'),
    ('GET', '/api/elearning/public/live/<code>/assets/<asset_id>', 'elearning.api_public_live_asset'),
    ('PATCH', '/api/elearning/live-sessions/<code>', 'elearning.api_live_session_update'),
    ('GET', '/api/elearning/expeditions/<expedition_id>/participant-view', 'elearning.api_participant_view'),
    ('GET', '/api/elearning/expeditions/<expedition_id>/live-sessions', 'elearning.api_live_session_running'),
    ('GET', '/api/elearning/expeditions/<expedition_id>/live-status', 'elearning.api_live_session_status'),
    ('POST', '/api/elearning/expeditions/<expedition_id>/live-sessions', 'elearning.api_live_session_create'),
    ('POST', '/api/elearning/public/live/<code>/answer', 'elearning.api_public_live_answer'),

    ('GET', '/', 'pages.index'),
    ('GET', '/admin', 'pages.admin_dashboard'),
    ('GET', '/admin/workout', 'pages.admin_workout_page'),
    ('GET', '/admin/workout/service-worker.js', 'pages.workout_service_worker'),
    ('POST', '/api/account/delete', 'account_api.delete_account_data'),
    ('GET', '/api/account/export', 'account_api.export_account_data'),
    ('POST', '/api/account/export-bundle', 'account_api.export_account_bundle'),
    ('GET', '/api/account/exports/<job_id>', 'account_api.get_account_export_status'),
    ('GET', '/api/account/exports/<job_id>/download', 'account_api.download_account_export'),
    ('GET', '/api/admin/batch-jobs', 'admin_api.admin_batch_jobs'),
    ('GET', '/api/admin/credit-grants', 'admin_api.admin_credit_grants'),
    ('POST', '/api/admin/cost-analysis', 'admin_api.admin_cost_analysis'),
    ('POST', '/api/admin/cost-analysis/export', 'admin_api.admin_cost_analysis_export'),
    ('GET', '/api/admin/export', 'admin_api.admin_export'),
    ('GET', '/api/admin/model-pricing', 'admin_api.admin_model_pricing'),
    ('POST', '/api/admin/maintenance/study-audio/cleanup-stale', 'admin_api.admin_cleanup_stale_study_audio'),
    ('GET', '/api/admin/overview', 'admin_api.admin_overview'),
    ('GET', '/api/admin/prompts', 'admin_api.admin_prompts'),
    ('POST', '/api/admin/users/<uid>/credits/grant', 'admin_api.admin_grant_user_credits'),
    ('PATCH', '/api/admin/users/<uid>/credits/unlimited', 'admin_api.admin_update_user_unlimited'),
    ('GET', '/api/admin/users/search', 'admin_api.admin_user_search'),
    ('GET', '/api/admin/workout/bodyweight', 'admin_api.workout_list_bodyweight'),
    ('PUT', '/api/admin/workout/bodyweight', 'admin_api.workout_upsert_bodyweight'),
    ('GET', '/api/admin/workout/bootstrap', 'admin_api.workout_bootstrap'),
    ('POST', '/api/admin/workout/cycles', 'admin_api.workout_start_cycle'),
    ('PATCH', '/api/admin/workout/cycles/<cycle_id>', 'admin_api.workout_update_cycle'),
    ('DELETE', '/api/admin/workout/cycles/<cycle_id>', 'admin_api.workout_stop_cycle'),
    ('POST', '/api/admin/workout/cycles/reset', 'admin_api.workout_reset_cycle'),
    ('GET', '/api/admin/workout/exercises', 'admin_api.workout_list_exercises'),
    ('POST', '/api/admin/workout/exercises', 'admin_api.workout_create_exercise'),
    ('PATCH', '/api/admin/workout/exercises/<exercise_id>', 'admin_api.workout_update_exercise'),
    ('GET', '/api/admin/workout/occurrences', 'admin_api.workout_list_occurrences'),
    ('PATCH', '/api/admin/workout/occurrences/<occurrence_id>', 'admin_api.workout_update_occurrence'),
    ('PUT', '/api/admin/workout/profile', 'admin_api.workout_update_profile'),
    ('POST', '/api/admin/workout/program/restore', 'admin_api.workout_restore_program'),
    ('GET', '/api/admin/workout/routines', 'admin_api.workout_list_routines'),
    ('POST', '/api/admin/workout/routines', 'admin_api.workout_create_routine'),
    ('PATCH', '/api/admin/workout/routines/<routine_id>', 'admin_api.workout_update_routine'),
    ('DELETE', '/api/admin/workout/routines/<routine_id>', 'admin_api.workout_delete_routine'),
    ('POST', '/api/admin/workout/routines/<routine_id>/duplicate', 'admin_api.workout_duplicate_routine'),
    ('GET', '/api/admin/workout/sessions', 'admin_api.workout_list_sessions'),
    ('POST', '/api/admin/workout/sessions', 'admin_api.workout_start_session'),
    ('PATCH', '/api/admin/workout/sessions/<session_id>', 'admin_api.workout_update_session'),
    ('DELETE', '/api/admin/workout/sessions/<session_id>', 'admin_api.workout_delete_session'),
    ('POST', '/api/admin/workout/sessions/<session_id>/discard', 'admin_api.workout_discard_session'),
    ('POST', '/api/admin/workout/sessions/<session_id>/finish', 'admin_api.workout_finish_session'),
    ('POST', '/api/admin/workout/shares', 'admin_api.workout_create_share'),
    ('DELETE', '/api/admin/workout/shares/<token>', 'admin_api.workout_revoke_share'),
    ('PUT', '/api/admin/workout/start-tests', 'admin_api.workout_update_start_tests'),
    ('GET', '/api/admin/workout/statistics', 'admin_api.workout_statistics'),
    ('GET', '/api/workout-shares/<token>', 'admin_api.workout_public_share'),
    ('POST', '/api/analytics/event', 'auth_api.ingest_analytics_event'),
    ('GET', '/api/batch/jobs', 'upload_api.list_batch_jobs'),
    ('GET', '/api/batch/jobs/<batch_id>', 'upload_api.get_batch_job_status'),
    ('GET', '/api/batch/jobs/<batch_id>/download.zip', 'upload_api.download_batch_zip'),
    ('GET', '/api/batch/jobs/<batch_id>/rows/<row_id>/download-docx', 'upload_api.download_batch_row_docx'),
    ('GET', '/api/batch/jobs/<batch_id>/rows/<row_id>/download-flashcards-csv', 'upload_api.download_batch_row_flashcards_csv'),
    ('GET', '/api/instant-batch/jobs', 'upload_api.list_instant_batch_jobs'),
    ('GET', '/api/instant-batch/jobs/<batch_id>', 'upload_api.get_instant_batch_job_status'),
    ('GET', '/api/instant-batch/jobs/<batch_id>/download.zip', 'upload_api.download_instant_batch_zip'),
    ('GET', '/api/instant-batch/jobs/<batch_id>/rows/<row_id>/download-docx', 'upload_api.download_instant_batch_row_docx'),
    ('GET', '/api/instant-batch/jobs/<batch_id>/rows/<row_id>/download-flashcards-csv', 'upload_api.download_instant_batch_row_flashcards_csv'),
    ('GET', '/api/auth/user', 'auth_api.get_user'),
    ('POST', '/api/batch/jobs', 'upload_api.create_batch_job'),
    ('POST', '/api/instant-batch/jobs', 'upload_api.create_instant_batch_job'),
    ('GET', '/api/config', 'payments_api.get_config'),
    ('GET', '/api/confirm-checkout-session', 'payments_api.confirm_checkout_session'),
    ('POST', '/api/create-checkout-session', 'payments_api.create_checkout_session'),
    ('POST', '/api/dev/sentry-test', 'auth_api.dev_sentry_test'),
    ('POST', '/api/import-audio-url', 'upload_api.import_audio_url'),
    ('POST', '/api/import-audio-url/download', 'upload_api.download_audio_import'),
    ('GET', '/api/import-audio-url/<job_id>', 'upload_api.get_audio_import'),
    ('POST', '/api/import-audio-url/release', 'upload_api.release_audio_import'),
    ('POST', '/api/lp-event', 'auth_api.ingest_analytics_event'),
    ('GET', '/api/physio/cases', 'physio_api.list_physio_cases'),
    ('POST', '/api/physio/cases', 'physio_api.create_physio_case'),
    ('PATCH', '/api/physio/cases/<case_id>', 'physio_api.update_physio_case'),
    ('GET', '/api/physio/cases/<case_id>/sessions', 'physio_api.list_physio_case_sessions'),
    ('POST', '/api/physio/cases/<case_id>/sessions', 'physio_api.create_physio_case_session'),
    ('PATCH', '/api/physio/cases/<case_id>/sessions', 'physio_api.update_physio_case_session'),
    ('POST', '/api/physio/export', 'physio_api.export_physio_payload'),
    ('POST', '/api/physio/knowledge/query', 'physio_api.query_physio_knowledge'),
    ('GET', '/api/physio/knowledge/status', 'physio_api.get_physio_knowledge_status'),
    ('GET', '/api/physio/jobs/<job_id>', 'physio_api.get_physio_generation_job'),
    ('POST', '/api/physio/reasoning', 'physio_api.generate_physio_reasoning'),
    ('POST', '/api/physio/rps', 'physio_api.generate_physio_rps'),
    ('POST', '/api/physio/soap', 'physio_api.generate_physio_soap'),
    ('POST', '/api/physio/transcriptions', 'physio_api.create_physio_transcription'),
    ('GET', '/api/purchase-history', 'payments_api.purchase_history'),
    ('GET', '/api/runtime-jobs/active', 'upload_api.get_active_runtime_jobs'),
    ('DELETE', '/api/planner/sessions/<session_id>', 'study_api.delete_planner_session'),
    ('POST', '/api/planner/extract', 'study_api.extract_planner_items'),
    ('GET', '/api/planner/sessions', 'study_api.list_planner_sessions'),
    ('PUT', '/api/planner/sessions/<session_id>', 'study_api.upsert_planner_session'),
    ('GET', '/api/planner/settings', 'study_api.get_planner_settings'),
    ('PUT', '/api/planner/settings', 'study_api.update_planner_settings'),
    ('GET', '/api/study-plan', 'study_api.get_study_plan'),
    ('POST', '/api/study-plan/apply', 'study_api.apply_study_plan'),
    ('POST', '/api/study-plan/calendar-feeds', 'study_api.create_study_plan_calendar_feed'),
    ('GET', '/api/study-plan/calendar/google', 'study_api.study_google_calendar'),
    ('PATCH', '/api/study-plan/calendar/google', 'study_api.study_google_calendar'),
    ('POST', '/api/study-plan/calendar/google/connect', 'study_api.connect_study_google_calendar'),
    ('GET', '/api/study-plan/calendar/google/callback', 'study_api.callback_study_google_calendar'),
    ('POST', '/api/study-plan/calendar/google/sync', 'study_api.sync_study_google_calendar'),
    ('POST', '/api/study-plan/calendar/google/disconnect', 'study_api.disconnect_study_google_calendar'),
    ('POST', '/internal/study-plan/calendar-sync/drain', 'study_api.drain_study_google_calendar'),

    ('DELETE', '/api/study-plan/calendar-feeds/<feed_id>', 'study_api.revoke_study_plan_calendar_feed'),
    ('POST', '/api/study-plan/calendar-feeds/<feed_id>/rotate', 'study_api.rotate_study_plan_calendar_feed'),
    ('POST', '/api/study-plan/goals', 'study_api.create_study_plan_goal'),
    ('DELETE', '/api/study-plan/goals/<goal_id>', 'study_api.archive_study_plan_goal'),
    ('PATCH', '/api/study-plan/goals/<goal_id>', 'study_api.update_study_plan_goal'),
    ('PUT', '/api/study-plan/items/<session_id>', 'study_api.update_study_plan_item'),
    ('POST', '/api/study-plan/items/<session_id>/run', 'study_api.start_planned_study_run'),
    ('PUT', '/api/study-plan/runs/<run_id>', 'study_api.checkpoint_planned_study_run'),
    ('POST', '/api/study-plan/items/<session_id>/completion', 'study_api.complete_planned_study_session'),
    ('GET', '/api/study-plan/library', 'study_api.get_study_plan_library'),
    ('GET', '/api/study-plan/membership', 'study_api.get_study_plan_membership'),
    ('PUT', '/api/study-plan/preferences', 'study_api.update_study_plan_preferences'),
    ('POST', '/api/study-plan/preview', 'study_api.preview_study_plan'),
    ('POST', '/api/study-plan/reset', 'study_api.reset_study_plan'),
    ('PUT', '/api/study-activity/sessions/<activity_id>', 'study_api.update_study_activity'),
    ('POST', '/api/session/login', 'auth_api.create_admin_session'),
    ('POST', '/api/session/logout', 'auth_api.clear_admin_session'),
    ('POST', '/api/stripe-webhook', 'payments_api.stripe_webhook'),
    ('GET', '/api/interview-coding/packs/<pack_id>', 'study_api.get_interview_coding_state'),
    ('POST', '/api/interview-coding/packs/<pack_id>/ai-runs', 'study_api.start_interview_ai_coding_run'),
    ('GET', '/api/interview-coding/packs/<pack_id>/ai-runs/<run_id>', 'study_api.get_interview_ai_coding_run'),
    ('POST', '/api/interview-coding/packs/<pack_id>/ai-runs/<run_id>/accept', 'study_api.accept_interview_ai_coding_run'),
    ('POST', '/api/interview-coding/packs/<pack_id>/ai-runs/<run_id>/reject', 'study_api.reject_interview_ai_coding_run'),
    ('POST', '/api/interview-coding/packs/<pack_id>/codes', 'study_api.create_interview_code'),
    ('DELETE', '/api/interview-coding/packs/<pack_id>/codes/<code_id>', 'study_api.delete_interview_code'),
    ('PATCH', '/api/interview-coding/packs/<pack_id>/codes/<code_id>', 'study_api.update_interview_code'),
    ('POST', '/api/interview-coding/packs/<pack_id>/codes/<code_id>/merge', 'study_api.merge_interview_code'),
    ('GET', '/api/interview-coding/packs/<pack_id>/export-pdf', 'study_api.export_interview_coding_pdf'),
    ('POST', '/api/interview-coding/packs/<pack_id>/quotations', 'study_api.create_interview_quotation'),
    ('DELETE', '/api/interview-coding/packs/<pack_id>/quotations/<quotation_id>', 'study_api.delete_interview_quotation'),
    ('PATCH', '/api/interview-coding/packs/<pack_id>/quotations/<quotation_id>', 'study_api.update_interview_quotation'),
    ('GET', '/api/study-folders', 'study_api.get_study_folders'),
    ('POST', '/api/study-folders', 'study_api.create_study_folder'),
    ('DELETE', '/api/study-folders/<folder_id>', 'study_api.delete_study_folder'),
    ('PATCH', '/api/study-folders/<folder_id>', 'study_api.update_study_folder'),
    ('GET', '/api/study-folders/<folder_id>/share', 'study_api.get_study_folder_share'),
    ('PUT', '/api/study-folders/<folder_id>/share', 'study_api.update_study_folder_share'),
    ('GET', '/api/study-packs', 'study_api.get_study_packs'),
    ('POST', '/api/study-packs', 'study_api.create_study_pack'),
    ('PATCH', '/api/study-packs/bulk-folder', 'study_api.bulk_move_study_packs'),
    ('DELETE', '/api/study-packs/<pack_id>', 'study_api.delete_study_pack'),
    ('GET', '/api/study-packs/<pack_id>', 'study_api.get_study_pack'),
    ('PATCH', '/api/study-packs/<pack_id>', 'study_api.update_study_pack'),
    ('POST', '/api/study-packs/<pack_id>/images', 'study_api.upload_study_picture'),
    ('GET', '/api/study-packs/<pack_id>/images/<image_id>', 'study_api.get_study_picture'),
    ('GET', '/api/study-packs/<pack_id>/audio', 'study_api.stream_study_pack_audio'),
    ('GET', '/api/study-packs/<pack_id>/audio-stream', 'study_api.stream_study_pack_audio_with_token'),
    ('POST', '/api/study-packs/<pack_id>/audio-token', 'study_api.create_study_pack_audio_token'),
    ('POST', '/api/study-packs/<pack_id>/export-annotated-pdf', 'study_api.export_study_pack_annotated_pdf'),
    ('GET', '/api/study-packs/<pack_id>/export-flashcards-csv', 'study_api.export_study_pack_flashcards_csv'),
    ('GET', '/api/study-packs/<pack_id>/export-notes', 'study_api.export_study_pack_notes'),
    ('GET', '/api/study-packs/<pack_id>/export-pdf', 'study_api.export_study_pack_pdf'),
    ('GET', '/api/study-packs/<pack_id>/export-source', 'study_api.export_study_pack_source'),
    ('GET', '/api/study-packs/<pack_id>/share', 'study_api.get_study_pack_share'),
    ('PUT', '/api/study-packs/<pack_id>/share', 'study_api.update_study_pack_share'),
    ('GET', '/api/study-progress', 'study_api.get_study_progress'),
    ('GET', '/api/study-progress/packs/<pack_id>', 'study_api.get_study_progress_pack'),
    ('PUT', '/api/study-progress', 'study_api.update_study_progress'),
    ('GET', '/api/study-progress/due', 'study_api.get_due_study_cards'),
    ('GET', '/api/study-progress/summary', 'study_api.get_study_progress_summary'),
    ('GET', '/api/shared/<share_token>', 'study_api.get_public_study_share'),
    ('GET', '/api/shared/<share_token>/packs/<pack_id>', 'study_api.get_public_shared_folder_pack'),
    ('GET', '/api/voice-notes', 'study_api.list_voice_notes'),
    ('POST', '/api/voice-notes', 'study_api.create_voice_note'),
    ('GET', '/api/voice-notes/jobs/<job_id>', 'study_api.get_voice_note_job_status'),
    ('PATCH', '/api/voice-notes/<pack_id>/metadata', 'study_api.update_voice_note_metadata'),
    ('POST', '/api/voice-notes/<pack_id>/study-tools', 'study_api.regenerate_voice_note_study_tools'),
    ('POST', '/api/tools/export', 'upload_api.tools_export'),
    ('POST', '/api/tools/extract', 'upload_api.tools_extract'),
    ('POST', '/api/tools/lecture-download', 'upload_api.tools_lecture_download'),
    ('GET', '/api/tools/lecture-download/<job_id>', 'upload_api.get_lecture_download_status'),
    ('GET', '/api/tools/lecture-download/<job_id>/file', 'upload_api.download_lecture_file'),
    ('POST', '/api/tools/transcribe', 'upload_api.tools_transcribe'),
    ('GET', '/api/user-preferences', 'auth_api.get_user_preferences'),
    ('PUT', '/api/user-preferences', 'auth_api.update_user_preferences'),
    ('POST', '/api/verify-email', 'auth_api.verify_email'),
    ('GET', '/buy_credits', 'pages.buy_credits_page'),
    ('GET', '/batch_status', 'pages.batch_status_page'),
    ('GET', '/batch_dashboard', 'pages.batch_dashboard_page'),
    ('GET', '/batch_mode', 'pages.batch_mode_page'),
    ('GET', '/batch_mode_audio_transcription', 'pages.batch_mode_audio_transcription_page'),
    ('GET', '/batch_mode_interview_transcription', 'pages.batch_mode_interview_page'),
    ('GET', '/batch_mode_slides_extraction', 'pages.batch_mode_slides_page'),
    ('GET', '/batch_mode_text_combine', 'pages.batch_mode_text_combine_page'),
    ('GET', '/instant_batch_mode', 'pages.instant_batch_mode_page'),
    ('GET', '/instant_batch_mode_audio_transcription', 'pages.instant_batch_mode_audio_transcription_page'),
    ('GET', '/instant_batch_mode_interview_transcription', 'pages.instant_batch_mode_interview_page'),
    ('GET', '/instant_batch_mode_slides_extraction', 'pages.instant_batch_mode_slides_page'),
    ('GET', '/instant_batch_mode_text_combine', 'pages.instant_batch_mode_text_combine_page'),
    ('GET', '/calendar', 'pages.calendar_dashboard'),
    ('GET', '/calendar/feed/<path:token>.ics', 'study_api.get_study_plan_calendar_feed'),
    ('GET', '/dashboard', 'pages.dashboard'),
    ('GET', '/download-docx/<job_id>', 'upload_api.download_docx'),
    ('GET', '/download-flashcards-csv/<job_id>', 'upload_api.download_flashcards_csv'),
    ('GET', '/document-reader', 'pages.document_reader_page'),
    ('GET', '/features', 'pages.features_page'),
    ('GET', '/FAQ', 'pages.faq_page'),
    ('GET', '/healthz', 'health.healthz'),
    ('GET', '/helpcenter', 'pages.help_center_page'),
    ('GET', '/general-transcriber', 'pages.general_transcriber_page'),
    ('GET', '/image-reader', 'pages.image_reader_page'),
    ('GET', '/interview-transcription', 'pages.interview_transcription_page'),
    ('GET', '/lecture-downloader', 'pages.lecture_downloader_page'),
    ('GET', '/lecture-notes', 'pages.lecture_notes_page'),
    ('GET', '/plan', 'pages.plan_dashboard'),
    ('GET', '/privacy', 'pages.privacy_policy'),
    ('GET', '/faq', 'pages.faq_page_lowercase'),
    ('GET', '/physio', 'pages.physio_page'),
    ('GET', '/physio/cases', 'pages.physio_cases_page'),
    ('GET', '/physio/knowledge', 'pages.physio_knowledge_page'),
    ('GET', '/physio/reasoning', 'pages.physio_reasoning_page'),
    ('GET', '/physio/rps', 'pages.physio_rps_page'),
    ('GET', '/physio/soap', 'pages.physio_soap_page'),
    ('GET', '/slides-extraction', 'pages.slides_extraction_page'),
    ('GET', '/stats', 'pages.stats_dashboard'),
    ('GET', '/status/<job_id>', 'upload_api.get_status'),
    ('GET', '/study', 'pages.study_dashboard'),
    ('GET', '/study-pack-builder', 'pages.study_pack_builder_page'),
    ('GET', '/shared/<share_token>', 'pages.shared_study_page'),
    ('GET', '/settings', 'pages.user_settings'),
    ('GET', '/service-worker.js', 'pages.service_worker'),
    ('GET', '/terms', 'pages.terms_of_service'),
    ('GET', '/tools', 'pages.tools_page'),
    ('GET', '/url-reader', 'pages.url_reader_page'),
    ('GET', '/video-overlay-builder', 'pages.video_overlay_builder_page'),
    ('GET', '/voice-notes', 'pages.voice_notes_page'),
    ('GET', '/workout-shares/<token>', 'pages.workout_share_page'),
    ('POST', '/upload', 'upload_api.upload_file'),
]


def test_route_contract_snapshot_stable(app):
    actual = []
    for rule in app.url_map.iter_rules():
        if rule.endpoint == 'static':
            continue
        methods = sorted(rule.methods - {'HEAD', 'OPTIONS'})
        for method in methods:
            actual.append((method, str(rule.rule), str(rule.endpoint)))
    assert sorted(actual) == sorted(EXPECTED_ROUTES)


def test_support_pages_and_shell_footer_render_consistent_links(client):
    for path in ['/', '/features', '/helpcenter', '/FAQ', '/privacy', '/terms', '/dashboard']:
        response = client.get(path)
        assert response.status_code == 200
        html = response.get_data(as_text=True)
        assert 'Help Center' in html
        assert 'FAQ' in html
        assert 'mailto:email@lectureprocessor.com' in html
        assert 'Support' in html


def test_public_pages_share_branding_and_primary_cta(client):
    for path in ['/', '/features', '/helpcenter', '/FAQ']:
        response = client.get(path)
        assert response.status_code == 200
        html = response.get_data(as_text=True)
        assert 'public-header-brand-text">Lecture Processor<' in html
        assert 'Public navigation' in html

    for path in ['/', '/features']:
        response = client.get(path)
        html = response.get_data(as_text=True)
        assert 'Start Studying' in html
        assert 'Start for Free' not in html


def test_lowercase_faq_redirects_to_canonical_route(client):
    response = client.get('/faq')

    assert response.status_code == 302
    assert response.headers['Location'].endswith('/FAQ')


def test_shared_study_page_renders_public_shell(client):
    response = client.get('/shared/demo-token')

    assert response.status_code == 200
    html = response.get_data(as_text=True)
    assert 'SharedStudyConfig' in html
    assert 'demo-token' in html


def test_pricing_pages_render_runtime_bundle_catalog(client, runtime, monkeypatch):
    monkeypatch.setattr(runtime, 'CREDIT_BUNDLES', {
        'lecture_5': {
            'name': 'Lecture Notes - 5 Pack',
            'description': '5 audit lecture credits',
            'credits': {'lecture_credits_standard': 5},
            'price_cents': 1234,
            'currency': 'eur',
        },
        'lecture_10': {
            'name': 'Lecture Notes - 10 Pack',
            'description': '10 audit lecture credits (best value)',
            'credits': {'lecture_credits_standard': 10},
            'price_cents': 1999,
            'currency': 'eur',
        },
        'slides_10': {
            'name': 'Slides - 10 Pack',
            'description': '10 audit slides credits',
            'credits': {'slides_credits': 10},
            'price_cents': 555,
            'currency': 'eur',
        },
        'slides_25': {
            'name': 'Slides - 25 Pack',
            'description': '25 audit slides credits (best value)',
            'credits': {'slides_credits': 25},
            'price_cents': 999,
            'currency': 'eur',
        },
        'interview_3': {
            'name': 'Interview - 3 Pack',
            'description': '3 audit interview credits',
            'credits': {'interview_credits_short': 3},
            'price_cents': 789,
            'currency': 'eur',
        },
        'interview_8': {
            'name': 'Interview - 8 Pack',
            'description': '8 audit interview credits (best value)',
            'credits': {'interview_credits_short': 8},
            'price_cents': 1799,
            'currency': 'eur',
        },
    })

    # Buy Credits is the only pricing page; the old in-page pricing dialog on
    # Lecture Notes was removed (its buttons already linked to Buy Credits).
    lecture_html = client.get('/lecture-notes').get_data(as_text=True)
    assert 'id="pricing-overlay"' not in lecture_html
    assert 'id="history-overlay"' not in lecture_html
    for path in ['/buy_credits']:
        response = client.get(path)
        assert response.status_code == 200
        html = response.get_data(as_text=True)
        assert 'data-bundle-id="lecture_5"' in html
        assert 'data-bundle-id="slides_10"' in html
        assert 'data-bundle-id="interview_8"' in html
        assert '5 audit lecture credits' in html
        assert 'Slides extraction / add-ons' in html
        assert 'data-bundle-name="Slides - 10 Pack"' in html
        assert '3 audit interview credits' in html
        assert 'data-price-cents="1234"' in html
        assert 'data-currency="EUR"' in html
        assert 'best value' in html.lower()


def test_processing_pages_render_updated_shell_labels(client):
    lecture_response = client.get('/lecture-notes')
    assert lecture_response.status_code == 200
    lecture_html = lecture_response.get_data(as_text=True)
    assert '>Lecture Notes<' in lecture_html
    assert '>New Lecture<' not in lecture_html
    assert 'href="/interview-transcription" class="app-shell-link"' in lecture_html
    assert 'href="/batch_status" class="app-shell-link"' in lecture_html
    assert lecture_html.index('href="/voice-notes"') < lecture_html.index('href="/interview-transcription"') < lecture_html.index('href="/batch_mode"') < lecture_html.index('href="/batch_status"')
    assert 'href="/instant_batch_mode" class="app-shell-link"' not in lecture_html

    batch_response = client.get('/batch_mode')
    assert batch_response.status_code == 200
    batch_html = batch_response.get_data(as_text=True)
    assert 'Batch Processing · Lecture Notes' in batch_html
    assert 'Batch Mode Lectures' not in batch_html
    assert 'id="batch-speed-switch" role="switch"' in batch_html
    assert 'aria-checked="false"' in batch_html

    audio_batch_response = client.get('/batch_mode_audio_transcription')
    assert audio_batch_response.status_code == 200
    audio_batch_html = audio_batch_response.get_data(as_text=True)
    assert 'Batch Processing · Audio Transcription' in audio_batch_html
    assert 'Audio Transcription' in audio_batch_html

    combine_batch_response = client.get('/batch_mode_text_combine')
    assert combine_batch_response.status_code == 200
    combine_batch_html = combine_batch_response.get_data(as_text=True)
    assert 'Batch Processing · Combine Text' in combine_batch_html
    assert 'Combine Text' in combine_batch_html

    instant_batch_response = client.get('/instant_batch_mode')
    assert instant_batch_response.status_code == 200
    instant_batch_html = instant_batch_response.get_data(as_text=True)
    assert 'Instant Batch · Lecture Notes' in instant_batch_html
    assert 'data-instant-batch="1"' in instant_batch_html
    assert 'Starts now. Standard credit cost.' in instant_batch_html
    assert 'aria-checked="true"' in instant_batch_html
    assert 'd="m3 7 9 6 9-6"' not in instant_batch_html


def test_more_tools_pages_and_links_render(client):
    tools_response = client.get('/tools')
    assert tools_response.status_code == 200
    tools_html = tools_response.get_data(as_text=True)
    assert 'Lecture Downloader' in tools_html
    assert 'General Transcriber' in tools_html
    assert 'Video Overlay Builder' in tools_html
    assert 'Batch Transcriber' in tools_html
    assert 'Batch Combine Text' in tools_html
    assert 'Instant Batch' in tools_html

    downloader_response = client.get('/lecture-downloader')
    assert downloader_response.status_code == 200
    downloader_html = downloader_response.get_data(as_text=True)
    assert 'id="shell-more-tools-link"' in downloader_html
    assert 'id="shell-tool-favorites" hidden' in downloader_html
    assert 'id="shell-more-tools-panel"' not in downloader_html
    assert 'href="/batch_mode"' in downloader_html
    assert 'href="/instant_batch_mode" class="app-shell-link"' not in downloader_html
    assert 'href="/batch_mode_audio_transcription"' not in downloader_html
    assert 'href="/batch_mode_text_combine"' not in downloader_html
    assert 'href="/instant_batch_mode_audio_transcription"' not in downloader_html
    assert 'href="/instant_batch_mode_text_combine"' not in downloader_html
    assert "'batch-mode-audio'" not in downloader_html
    assert "'batch-mode-combine'" not in downloader_html
    assert "'instant-batch-mode-audio'" not in downloader_html
    assert "'instant-batch-mode-combine'" not in downloader_html

    transcriber_response = client.get('/general-transcriber')
    assert transcriber_response.status_code == 200
    transcriber_html = transcriber_response.get_data(as_text=True)
    assert 'Check the cost below before you start.' in transcriber_html

    overlay_response = client.get('/video-overlay-builder')
    assert overlay_response.status_code == 200
    overlay_html = overlay_response.get_data(as_text=True)
    assert 'Video Overlay Builder' in overlay_html
    assert 'href="/study?folder=video-overlays"' in overlay_html
    assert 'overlay-table-rows' in overlay_html
    assert 'overlay-record-screen' in overlay_html
    assert 'overlay-add-arrow' in overlay_html
    assert 'overlay-add-shape' in overlay_html
    assert 'overlay-zoom-input' in overlay_html
    assert 'app-shell-sidebar' not in overlay_html


def test_voice_notes_page_renders_pwa_assets(client):
    response = client.get('/voice-notes')

    assert response.status_code == 200
    html = response.get_data(as_text=True)
    assert '<title>Voice Notes · Lecture Processor</title>' in html
    assert 'rel="manifest"' in html
    assert '/service-worker.js' in client.get('/service-worker.js').get_data(as_text=True)
    assert 'voice-notes.min.js' in html or 'voice-notes.js' in html
    assert 'Transcript' in html
    assert 'Advanced prompt' in html
    assert 'href="/study?folder=voice-notes"' in html
    assert 'voice-pane-flashcards' not in html
    assert 'voice-pane-test' not in html


def test_study_pack_builder_page_primes_direct_builder_entry(client):
    response = client.get('/study-pack-builder')
    assert response.status_code == 200
    html = response.get_data(as_text=True)
    assert '<title>Study Pack Builder · Lecture Processor</title>' in html
    assert 'data-study-entry-mode="create-pack"' in html
    assert 'href="/study-pack-builder"' in html


def test_shell_overlay_and_study_plan_redirects(client):
    buy_response = client.get('/buy_credits')
    assert buy_response.status_code == 200
    buy_html = buy_response.get_data(as_text=True)
    assert 'id="shell-export-overlay" hidden aria-hidden="true"' in buy_html

    calendar_response = client.get('/calendar')
    stats_response = client.get('/stats')
    assert calendar_response.status_code == 302
    assert calendar_response.headers['Location'].endswith('/plan?view=schedule')
    assert stats_response.status_code == 302
    assert stats_response.headers['Location'].endswith('/plan?view=progress')


def test_physio_pages_render_open_physio_sidebar_group(client):
    response = client.get('/physio/soap')

    assert response.status_code == 200
    html = response.get_data(as_text=True)
    assert 'data-companion-url="http://127.0.0.1:8765/physio"' in html
    assert 'Open je klinische werkruimte' in html
    assert '<div class="app-shell-group app-shell-group-secondary is-open" id="shell-physio-group"' in html
    assert 'aria-controls="shell-physio-panel"' in html
    assert '<a href="/physio" class="app-shell-link sub">Clinical workspace</a>' in html
    assert '/physio/cases' not in html
