BEGIN;

CREATE OR REPLACE FUNCTION recruitment_demand_origin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source_kind IS DISTINCT FROM OLD.source_kind THEN
    RAISE EXCEPTION 'Recruitment demand source kind is immutable';
  END IF;
  IF OLD.source_kind = 'local' THEN
    IF OLD.source_state = 'withdrawn' AND NEW.source_state <> 'withdrawn' THEN
      IF OLD.deleted_at IS NOT NULL OR NEW.revision <> OLD.revision + 1
        OR NEW.source_state <> (CASE WHEN OLD.approved_at IS NULL THEN 'draft' ELSE 'approved' END)
        OR (to_jsonb(NEW) - ARRAY['source_state', 'revision', 'updated_at'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['source_state', 'revision', 'updated_at']) THEN
        RAISE EXCEPTION 'Recruitment demand restoration must preserve the original business facts' USING ERRCODE = '23514';
      END IF;
      IF (SELECT e.action FROM recruitment_demand_events e
          WHERE e.demand_id = OLD.id AND e.revision <= OLD.revision
            AND e.action IN ('local_withdraw', 'local_restore')
          ORDER BY e.revision DESC LIMIT 1) IS DISTINCT FROM 'local_withdraw' THEN
        RAISE EXCEPTION 'Recruitment demand restoration requires an original withdrawal event' USING ERRCODE = '23514';
      END IF;
      IF NEW.source_state = 'approved' AND NOT EXISTS (
        SELECT 1 FROM recruitment_demand_events e
        WHERE e.demand_id = OLD.id AND e.revision <= OLD.revision
          AND e.action IN ('local_approve', 'local_submit_approve') AND e.actor_id = OLD.approved_by_id
          AND e.snapshot->>'sourceState' = 'approved'
          AND e.snapshot->>'deptId' = OLD.dept_id::text AND e.snapshot->>'positionId' = OLD.position_id::text
          AND e.snapshot->>'approvedHeadcount' = OLD.approved_headcount::text
          AND e.snapshot->>'sourceFingerprint' = OLD.source_fingerprint::text
          AND e.snapshot->>'approvedAt' = to_char(OLD.approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      ) THEN
        RAISE EXCEPTION 'Recruitment demand restoration requires its original approval evidence' USING ERRCODE = '23514';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM recruitment_demand_events e
        WHERE e.demand_id = NEW.id AND e.revision = NEW.revision AND e.action = 'local_restore'
          AND e.snapshot->>'sourceState' = NEW.source_state
          AND length(btrim(e.reason)) BETWEEN 1 AND 1000
      ) THEN
        RAISE EXCEPTION 'Recruitment demand restoration requires its action record' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    IF (NEW.local_request_id, NEW.local_creation_fingerprint, NEW.created_by_id, NEW.created_at)
       IS DISTINCT FROM (OLD.local_request_id, OLD.local_creation_fingerprint, OLD.created_by_id, OLD.created_at) THEN
      RAISE EXCEPTION 'Local recruitment demand creation intent is immutable';
    END IF;
    IF OLD.source_state NOT IN ('draft', 'rejected') AND (NEW.dept_id, NEW.position_id, NEW.requested_headcount, NEW.request_reason, NEW.source_fingerprint)
       IS DISTINCT FROM (OLD.dept_id, OLD.position_id, OLD.requested_headcount, OLD.request_reason, OLD.source_fingerprint) THEN
      RAISE EXCEPTION 'Submitted recruitment demand business fields are immutable';
    END IF;
    IF OLD.source_state NOT IN ('draft', 'rejected') AND NEW.submitted_by_id IS DISTINCT FROM OLD.submitted_by_id THEN
      RAISE EXCEPTION 'Submitted recruitment demand author is immutable';
    END IF;
    IF OLD.source_state IN ('approved', 'withdrawn') AND (NEW.approved_by_id, NEW.approved_at, NEW.approved_headcount, NEW.mapped_fingerprint, NEW.approval_mode)
       IS DISTINCT FROM (OLD.approved_by_id, OLD.approved_at, OLD.approved_headcount, OLD.mapped_fingerprint, OLD.approval_mode) THEN
      RAISE EXCEPTION 'Recruitment demand approval evidence is immutable';
    END IF;
    IF (OLD.source_state = 'draft' AND NEW.source_state NOT IN ('draft', 'pending', 'approved', 'withdrawn'))
      OR (OLD.source_state = 'pending' AND NEW.source_state NOT IN ('pending', 'rejected', 'approved', 'withdrawn'))
      OR (OLD.source_state = 'rejected' AND NEW.source_state NOT IN ('rejected', 'pending', 'approved', 'withdrawn'))
      OR (OLD.source_state = 'approved' AND NEW.source_state NOT IN ('approved', 'withdrawn')) THEN
      RAISE EXCEPTION 'Invalid local recruitment demand state transition';
    END IF;
    IF OLD.source_state IN ('draft', 'rejected') AND NEW.source_state = 'approved'
       AND (NEW.approval_mode IS DISTINCT FROM 'self_created' OR NEW.created_by_id IS DISTINCT FROM NEW.submitted_by_id
         OR NEW.submitted_by_id IS DISTINCT FROM NEW.approved_by_id) THEN
      RAISE EXCEPTION 'Combined approval requires an explicit self-created approval';
    END IF;
    IF NEW.source_state = 'approved' AND OLD.source_state <> 'approved' AND NEW.approval_mode = 'self_created' THEN
      PERFORM id FROM users WHERE id = NEW.approved_by_id AND status IN ('active', 'probation')
        AND archived_at IS NULL AND deleted_at IS NULL AND NOT is_assessor_only
        AND 'recruitment_demand_review' = ANY(hr_capabilities)
        AND (OLD.source_state = 'pending' OR sys_role IN ('hr', 'system_admin')
          OR 'recruitment_edit' = ANY(hr_capabilities)
          OR (sys_role = 'hr_user' AND 'employee_archive_edit' = ANY(hr_capabilities))) FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Self-created approval requires current reviewer and action permissions'; END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Only a new approval uses the current reviewer and a new approval event.
-- A restore keeps the old approval and requires its own action record.
DROP TRIGGER recruitment_demand_self_approval_evidence_guard ON recruitment_demands;
CREATE CONSTRAINT TRIGGER recruitment_demand_self_approval_evidence_guard
  AFTER UPDATE ON recruitment_demands DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.source_state <> 'withdrawn')
  EXECUTE FUNCTION recruitment_demand_self_approval_evidence_guard();

COMMIT;
