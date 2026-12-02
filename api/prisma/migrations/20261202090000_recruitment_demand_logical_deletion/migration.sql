ALTER TABLE recruitment_demands
  ADD COLUMN deleted_at timestamptz(6),
  ADD COLUMN deleted_by_id uuid,
  ADD COLUMN deletion_reason varchar(1000);
CREATE INDEX recruitment_demands_deleted_at_updated_at_idx ON recruitment_demands(deleted_at, updated_at DESC);
ALTER TABLE recruitment_demands ADD CONSTRAINT recruitment_demand_deletion_metadata CHECK (
  (deleted_at IS NULL AND deleted_by_id IS NULL AND deletion_reason IS NULL)
  OR (deleted_at IS NOT NULL AND deleted_by_id IS NOT NULL AND deletion_reason IS NOT NULL
      AND length(btrim(deletion_reason)) BETWEEN 1 AND 1000)
);

CREATE FUNCTION recruitment_demand_deletion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'RECRUITMENT_DEMAND_DELETED: use logical deletion and retain history' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'RECRUITMENT_DEMAND_DELETED: new demands cannot start deleted' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.deleted_at IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'RECRUITMENT_DEMAND_DELETED: history is read-only' USING ERRCODE = '23514';
  END IF;
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    IF NEW.revision <> OLD.revision + 1 OR
      (to_jsonb(NEW) - ARRAY['deleted_at','deleted_by_id','deletion_reason','revision','updated_at'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['deleted_at','deleted_by_id','deletion_reason','revision','updated_at']) THEN
      RAISE EXCEPTION 'RECRUITMENT_DEMAND_DELETED: deletion must retain business facts' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER recruitment_demand_logical_deletion_guard BEFORE INSERT OR UPDATE OR DELETE ON recruitment_demands
  FOR EACH ROW EXECUTE FUNCTION recruitment_demand_deletion_guard();

CREATE FUNCTION recruitment_demand_deletion_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM recruitment_demand_events WHERE demand_id=NEW.id AND revision=NEW.revision
      AND actor_id=NEW.deleted_by_id AND action='logical_delete' AND reason=NEW.deletion_reason
  ) THEN
    RAISE EXCEPTION 'RECRUITMENT_DEMAND_DELETED: deletion requires its audit event' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER recruitment_demand_deletion_event_required AFTER UPDATE ON recruitment_demands
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION recruitment_demand_deletion_event_guard();

CREATE FUNCTION recruitment_demand_new_reference_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE field_name text; target_id uuid; ended_at timestamptz; requires_check boolean;
BEGIN
  FOREACH field_name IN ARRAY CASE WHEN TG_TABLE_NAME='talent_applications'
    THEN ARRAY['intent_demand_id','recruitment_demand_id']
    WHEN TG_TABLE_NAME='recruitment_intakes' THEN ARRAY['demand_id','posting_id'] ELSE ARRAY['demand_id'] END
  LOOP
    target_id := (to_jsonb(NEW)->>field_name)::uuid;
    requires_check := TG_OP='INSERT' OR (to_jsonb(NEW)->>field_name) IS DISTINCT FROM (to_jsonb(OLD)->>field_name)
      OR (TG_TABLE_NAME='talent_applications' AND to_jsonb(NEW)->>'stage'='hiring_review'
          AND to_jsonb(OLD)->>'stage' IS DISTINCT FROM 'hiring_review');
    IF target_id IS NOT NULL AND requires_check THEN
      IF TG_TABLE_NAME='recruitment_intakes' AND field_name='posting_id' THEN
        SELECT demand_id INTO target_id FROM recruitment_postings WHERE id=target_id FOR SHARE;
      END IF;
      SELECT deleted_at INTO ended_at FROM recruitment_demands WHERE id=target_id FOR SHARE;
      IF ended_at IS NOT NULL THEN
        RAISE EXCEPTION 'RECRUITMENT_DEMAND_DELETED: choose a current demand for a new association or hiring submission' USING ERRCODE = '23514';
      END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
CREATE TRIGGER recruitment_application_active_demand BEFORE INSERT OR UPDATE ON talent_applications
  FOR EACH ROW EXECUTE FUNCTION recruitment_demand_new_reference_guard();
CREATE TRIGGER recruitment_posting_active_demand BEFORE INSERT OR UPDATE ON recruitment_postings
  FOR EACH ROW EXECUTE FUNCTION recruitment_demand_new_reference_guard();
CREATE TRIGGER recruitment_intake_active_demand BEFORE INSERT OR UPDATE ON recruitment_intakes
  FOR EACH ROW EXECUTE FUNCTION recruitment_demand_new_reference_guard();
