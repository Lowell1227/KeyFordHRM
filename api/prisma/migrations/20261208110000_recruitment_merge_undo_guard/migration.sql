-- Restore linkage only when a same-transaction undo receipt proves the exact new values.
CREATE OR REPLACE FUNCTION protect_recruitment_intake_origin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE deletion_changed boolean; undo_allowed boolean;
BEGIN
 IF NEW.material_expired_at IS DISTINCT FROM OLD.material_expired_at THEN
  IF current_setting('app.recruitment_retention',true) IS DISTINCT FROM 'on' OR OLD.material_expired_at IS NOT NULL OR NEW.material_expired_at IS NULL OR NEW.material_removed_at IS NOT NULL
   OR OLD.transport<>'email' OR OLD.created_at>now()-interval '30 days' OR OLD.parse_status='processing' OR OLD.candidate_id IS NOT NULL OR OLD.application_id IS NOT NULL OR OLD.associated_to_id IS NOT NULL
   OR EXISTS(SELECT 1 FROM recruitment_intakes WHERE associated_to_id=OLD.id)
   OR EXISTS(SELECT 1 FROM recruitment_intake_events WHERE intake_id=OLD.id AND action IN ('undo_merge','undo_merge_source') AND created_at>now()-interval '30 days')
   OR EXISTS(SELECT 1 FROM recruitment_intake_files f JOIN talent_resume_files t ON t.object_key=f.object_key WHERE f.intake_id=OLD.id)
   OR EXISTS(SELECT 1 FROM recruitment_intake_files f JOIN recruitment_intake_files other ON other.object_key=f.object_key AND other.intake_id<>OLD.id JOIN recruitment_intakes origin ON origin.id=other.intake_id WHERE f.intake_id=OLD.id AND origin.material_removed_at IS NULL)
   OR NEW.body_text IS NOT NULL OR NEW.parse_result IS NOT NULL OR NEW.revision<>OLD.revision+1
   OR (to_jsonb(NEW)-ARRAY['material_expired_at','body_text','parse_result','revision','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['material_expired_at','body_text','parse_result','revision','updated_at'])
  THEN RAISE EXCEPTION 'Recruitment material retention scope is protected'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.material_removed_at IS DISTINCT FROM OLD.material_removed_at THEN
  IF current_setting('app.recruitment_retention',true) IS DISTINCT FROM 'on' OR OLD.material_expired_at IS NULL OR OLD.material_removed_at IS NOT NULL OR NEW.material_removed_at IS NULL OR NEW.revision<>OLD.revision+1
   OR (to_jsonb(NEW)-ARRAY['material_removed_at','revision','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['material_removed_at','revision','updated_at'])
  THEN RAISE EXCEPTION 'Recruitment material removal transition is protected'; END IF;
  RETURN NEW;
 END IF;
 IF ROW(NEW.transport,NEW.mailbox_key,NEW.message_id,NEW.source_part_id,NEW.received_at,NEW.subject,NEW.body_text,NEW.request_id,NEW.creation_fingerprint,NEW.created_by_id)
  IS DISTINCT FROM ROW(OLD.transport,OLD.mailbox_key,OLD.message_id,OLD.source_part_id,OLD.received_at,OLD.subject,OLD.body_text,OLD.request_id,OLD.creation_fingerprint,OLD.created_by_id)
 THEN RAISE EXCEPTION 'Recruitment intake provenance is immutable'; END IF;
 deletion_changed := ROW(NEW.deleted_at,NEW.deleted_by_id) IS DISTINCT FROM ROW(OLD.deleted_at,OLD.deleted_by_id);
 IF deletion_changed AND ((NEW.deleted_at IS NULL)=(OLD.deleted_at IS NULL) OR NEW.revision<>OLD.revision+1
  OR (to_jsonb(NEW)-ARRAY['deleted_at','deleted_by_id','revision','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['deleted_at','deleted_by_id','revision','updated_at']))
 THEN RAISE EXCEPTION 'Recruitment intake deletion may only change deletion metadata'; END IF;
 undo_allowed := false;
 IF current_setting('app.recruitment_merge_undo',true)='on' AND OLD.state IN ('completed','closed') AND OLD.candidate_id IS NOT NULL
  AND OLD.deleted_at IS NULL AND OLD.material_expired_at IS NULL AND OLD.parse_status<>'processing' AND NEW.revision=OLD.revision+1
  AND NEW.state IN ('awaiting_resume','pending_review','needs_material','closed') AND NEW.candidate_id IS NULL AND NEW.application_id IS NULL
  AND NEW.confirm_request_id IS NULL AND NEW.confirm_fingerprint IS NULL AND NEW.confirmed_by_id IS NULL
  AND (to_jsonb(NEW)-ARRAY['state','candidate_id','application_id','associated_to_id','close_reason','confirm_request_id','confirm_fingerprint','confirmed_by_id','revision','updated_at'])
   IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','candidate_id','application_id','associated_to_id','close_reason','confirm_request_id','confirm_fingerprint','confirmed_by_id','revision','updated_at'])
 THEN
  SELECT EXISTS(SELECT 1 FROM recruitment_intake_events e JOIN recruitment_intake_events m ON m.id=(e.metadata->>'mergeEventId')::uuid
   WHERE e.intake_id=OLD.id AND e.revision=NEW.revision AND e.action IN ('undo_merge','undo_merge_source') AND length(trim(e.reason))>0
   AND m.action IN ('merge_intakes','confirm_intake') AND m.metadata->>'candidateId'=OLD.candidate_id::text
   AND e.metadata->>'previousRevision'=OLD.revision::text
   AND e.metadata->'restore'=jsonb_build_object('state',NEW.state,'candidateId',NEW.candidate_id,'applicationId',NEW.application_id,'associatedToId',NEW.associated_to_id,'closeReason',NEW.close_reason,'confirmRequestId',NEW.confirm_request_id,'confirmFingerprint',NEW.confirm_fingerprint,'confirmedById',NEW.confirmed_by_id)) INTO undo_allowed;
 END IF;
 IF (OLD.state IN ('completed','closed') OR OLD.deleted_at IS NOT NULL OR OLD.material_expired_at IS NOT NULL) AND NEW IS DISTINCT FROM OLD AND NOT deletion_changed AND NOT undo_allowed
 THEN RAISE EXCEPTION 'Completed or deleted recruitment intake is immutable'; END IF;
 IF NEW.associated_to_id IS NOT NULL AND EXISTS(SELECT 1 FROM recruitment_intakes WHERE id=NEW.associated_to_id AND material_expired_at IS NOT NULL)
 THEN RAISE EXCEPTION 'Recruitment material has expired'; END IF;
 RETURN NEW;
END $$;

CREATE UNIQUE INDEX recruitment_merge_undo_request_uq ON recruitment_intake_events ((metadata->>'requestId')) WHERE action='undo_merge';
CREATE UNIQUE INDEX recruitment_merge_undo_event_uq ON recruitment_intake_events ((metadata->>'mergeEventId')) WHERE action='undo_merge';
