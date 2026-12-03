ALTER TABLE recruitment_intakes ADD COLUMN material_expired_at timestamptz(6), ADD COLUMN material_removed_at timestamptz(6);
ALTER TABLE recruitment_intakes ADD CONSTRAINT recruitment_material_lifecycle CHECK (material_removed_at IS NULL OR material_expired_at IS NOT NULL);
CREATE INDEX recruitment_intakes_retention_idx ON recruitment_intakes(transport,created_at) WHERE material_removed_at IS NULL;
CREATE TABLE recruitment_mailbox_automations (
 mailbox_id varchar(80) PRIMARY KEY, revision integer NOT NULL DEFAULT 1, read_enabled boolean NOT NULL DEFAULT false, cleanup_enabled boolean NOT NULL DEFAULT false,
 authorized_by_id uuid NOT NULL,scope_key varchar(200) NOT NULL,state_id varchar(20) NOT NULL,next_read_at timestamptz(6),next_cleanup_at timestamptz(6),cleanup_approved_at timestamptz(6),paused_reason varchar(200),lease_token uuid,lease_until timestamptz(6),updated_at timestamptz(6) NOT NULL DEFAULT now(),
 CHECK(revision>0),CHECK(NOT cleanup_enabled OR cleanup_approved_at IS NOT NULL));
CREATE TABLE recruitment_mailbox_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), mailbox_id varchar(80) NOT NULL, kind varchar(16) NOT NULL CHECK(kind IN ('read','cleanup')),trigger varchar(16) NOT NULL CHECK(trigger IN ('manual','scheduled')),
 status varchar(16) NOT NULL CHECK(status IN ('running','completed','failed','partial','paused','interrupted')),actor_id uuid NOT NULL,started_at timestamptz(6) NOT NULL DEFAULT now(),finished_at timestamptz(6),counts jsonb NOT NULL DEFAULT '{}',message varchar(200));
CREATE INDEX recruitment_mailbox_runs_mailbox_id_started_at_idx ON recruitment_mailbox_runs(mailbox_id,started_at);
CREATE TABLE recruitment_material_objects(object_key varchar(500) PRIMARY KEY,file_size integer NOT NULL CHECK(file_size>0),created_at timestamptz(6) NOT NULL DEFAULT now(),removed_at timestamptz(6));
CREATE INDEX recruitment_material_objects_created_at_removed_at_idx ON recruitment_material_objects(created_at,removed_at);

CREATE OR REPLACE FUNCTION protect_recruitment_intake_origin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE deletion_changed boolean;
BEGIN
 IF NEW.material_expired_at IS DISTINCT FROM OLD.material_expired_at THEN
  IF current_setting('app.recruitment_retention',true) IS DISTINCT FROM 'on' OR OLD.material_expired_at IS NOT NULL OR NEW.material_expired_at IS NULL OR NEW.material_removed_at IS NOT NULL
   OR OLD.transport<>'email' OR OLD.created_at>now()-interval '30 days' OR OLD.parse_status='processing' OR OLD.candidate_id IS NOT NULL OR OLD.application_id IS NOT NULL OR OLD.associated_to_id IS NOT NULL
   OR EXISTS(SELECT 1 FROM recruitment_intakes WHERE associated_to_id=OLD.id)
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
 IF (OLD.state IN ('completed','closed') OR OLD.deleted_at IS NOT NULL OR OLD.material_expired_at IS NOT NULL) AND NEW IS DISTINCT FROM OLD AND NOT deletion_changed
 THEN RAISE EXCEPTION 'Completed or deleted recruitment intake is immutable'; END IF;
 IF NEW.associated_to_id IS NOT NULL AND EXISTS(SELECT 1 FROM recruitment_intakes WHERE id=NEW.associated_to_id AND material_expired_at IS NOT NULL)
 THEN RAISE EXCEPTION 'Recruitment material has expired'; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION protect_retained_intake_file_reference() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expired timestamptz;
BEGIN
 IF TG_TABLE_NAME='talent_resume_files' THEN
  SELECT i.material_expired_at INTO expired FROM recruitment_intake_files f JOIN recruitment_intakes i ON i.id=f.intake_id WHERE f.object_key=NEW.object_key FOR SHARE OF i;
 ELSE SELECT material_expired_at INTO expired FROM recruitment_intakes WHERE id=NEW.intake_id FOR SHARE; END IF;
 IF expired IS NOT NULL THEN RAISE EXCEPTION 'Recruitment material has expired'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER talent_resume_file_retention_guard BEFORE INSERT OR UPDATE OF object_key ON talent_resume_files FOR EACH ROW EXECUTE FUNCTION protect_retained_intake_file_reference();
CREATE TRIGGER intake_file_retention_guard BEFORE INSERT ON recruitment_intake_files FOR EACH ROW EXECUTE FUNCTION protect_retained_intake_file_reference();
