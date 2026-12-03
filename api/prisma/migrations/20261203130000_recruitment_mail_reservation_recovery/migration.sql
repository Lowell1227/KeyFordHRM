ALTER TABLE recruitment_material_objects ADD COLUMN scope_key varchar(200), ADD COLUMN expired_at timestamptz(6);
CREATE INDEX recruitment_material_objects_scope_retention_idx ON recruitment_material_objects(scope_key,created_at) WHERE removed_at IS NULL;
CREATE FUNCTION protect_expired_intake_upload() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE reservation record;
BEGIN
 SELECT expired_at,removed_at INTO reservation FROM recruitment_material_objects WHERE object_key=NEW.object_key FOR SHARE;
 IF FOUND AND (reservation.expired_at IS NOT NULL OR reservation.removed_at IS NOT NULL) THEN
  RAISE EXCEPTION 'Recruitment temporary upload has expired';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER intake_upload_reservation_guard BEFORE INSERT ON recruitment_intake_files FOR EACH ROW EXECUTE FUNCTION protect_expired_intake_upload();
CREATE TRIGGER talent_upload_reservation_guard BEFORE INSERT OR UPDATE OF object_key ON talent_resume_files FOR EACH ROW EXECUTE FUNCTION protect_expired_intake_upload();
