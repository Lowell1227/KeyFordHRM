ALTER TABLE recruitment_intakes ADD COLUMN deleted_at timestamptz(6), ADD COLUMN deleted_by_id uuid;
ALTER TABLE recruitment_intakes ADD CONSTRAINT recruitment_intake_deletion_pair CHECK ((deleted_at IS NULL) = (deleted_by_id IS NULL));
CREATE INDEX recruitment_intakes_deleted_at_state_idx ON recruitment_intakes(deleted_at,state);
ALTER TABLE recruitment_mailbox_states ADD COLUMN read_progress jsonb;

CREATE OR REPLACE FUNCTION protect_recruitment_intake_origin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE deletion_changed boolean;
BEGIN
 IF ROW(NEW.transport,NEW.mailbox_key,NEW.message_id,NEW.source_part_id,NEW.received_at,NEW.subject,NEW.body_text,NEW.request_id,NEW.creation_fingerprint,NEW.created_by_id)
  IS DISTINCT FROM ROW(OLD.transport,OLD.mailbox_key,OLD.message_id,OLD.source_part_id,OLD.received_at,OLD.subject,OLD.body_text,OLD.request_id,OLD.creation_fingerprint,OLD.created_by_id)
 THEN RAISE EXCEPTION 'Recruitment intake provenance is immutable'; END IF;
 deletion_changed := ROW(NEW.deleted_at,NEW.deleted_by_id) IS DISTINCT FROM ROW(OLD.deleted_at,OLD.deleted_by_id);
 IF deletion_changed AND ((NEW.deleted_at IS NULL) = (OLD.deleted_at IS NULL) OR NEW.revision <> OLD.revision+1
  OR (to_jsonb(NEW)-ARRAY['deleted_at','deleted_by_id','revision','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['deleted_at','deleted_by_id','revision','updated_at']))
 THEN RAISE EXCEPTION 'Recruitment intake deletion may only change deletion metadata'; END IF;
 IF (OLD.state IN ('completed','closed') OR OLD.deleted_at IS NOT NULL) AND NEW IS DISTINCT FROM OLD AND NOT deletion_changed
 THEN RAISE EXCEPTION 'Completed or deleted recruitment intake is immutable'; END IF;
 RETURN NEW;
END $$;
