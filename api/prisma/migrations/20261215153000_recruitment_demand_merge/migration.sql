BEGIN;

ALTER TABLE recruitment_demands ADD COLUMN merged_into_id uuid;
CREATE UNIQUE INDEX recruitment_demands_merged_into_id_key ON recruitment_demands(merged_into_id);
ALTER TABLE recruitment_demands ADD CONSTRAINT recruitment_demands_merged_into_id_fkey
  FOREIGN KEY (merged_into_id) REFERENCES recruitment_demands(id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION recruitment_demand_merge_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE main recruitment_demands;
BEGIN
  IF NEW.merged_into_id IS NOT NULL
    AND (NEW.source_state <> 'approved' OR NEW.source_kind <> 'local' OR NEW.deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'A merged demand must remain an approved HRM demand' USING ERRCODE = '23514';
  END IF;
  IF (NEW.deleted_at IS NOT NULL OR NEW.source_state <> 'approved')
    AND EXISTS (SELECT 1 FROM recruitment_demands d WHERE d.merged_into_id = NEW.id) THEN
    RAISE EXCEPTION 'Unmerge the recruitment demands before closing the main approval' USING ERRCODE = '23514';
  END IF;
  IF NEW.merged_into_id IS NOT NULL AND NEW.merged_into_id IS DISTINCT FROM OLD.merged_into_id THEN
    IF OLD.merged_into_id IS NOT NULL OR NEW.merged_into_id = NEW.id
      OR EXISTS (SELECT 1 FROM recruitment_demands d WHERE d.merged_into_id = NEW.id) THEN
      RAISE EXCEPTION 'A recruitment demand can belong to only one merge pair' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO main FROM recruitment_demands WHERE id = NEW.merged_into_id FOR UPDATE;
    IF NOT FOUND OR main.source_kind <> 'local' OR main.source_state <> 'approved' OR main.deleted_at IS NOT NULL
      OR main.merged_into_id IS NOT NULL OR main.dept_id IS DISTINCT FROM NEW.dept_id
      OR main.approved_headcount IS DISTINCT FROM NEW.approved_headcount THEN
      RAISE EXCEPTION 'Both demands must have matching department and approved capacity' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER recruitment_demand_merge_guard BEFORE UPDATE ON recruitment_demands
  FOR EACH ROW WHEN (OLD.merged_into_id IS DISTINCT FROM NEW.merged_into_id
    OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at OR OLD.source_state IS DISTINCT FROM NEW.source_state)
  EXECUTE FUNCTION recruitment_demand_merge_guard();

COMMIT;
