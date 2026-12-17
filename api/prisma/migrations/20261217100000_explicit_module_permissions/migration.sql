-- One-time expansion of the pre-module policy. No runtime legacy-role fallback.
BEGIN;
DO $$
DECLARE
  member users%ROWTYPE;
  capability text;
  allowed boolean;
  expanded text[];
  normalized text[];
  target_role sys_role;
  changed_count integer := 0;
  old_capabilities text[] := ARRAY['employee_account_manage','employee_archive_edit','employee_archive_review','organization_edit','cycle_plan_edit','cycle_plan_review','cycle_terminate','cycle_delete','performance_calibration','performance_publish','performance_lifecycle_view','performance_lifecycle_terminate','performance_lifecycle_delete','confirmation_manage','talent_hiring_confirm','recruitment_view','recruitment_edit','recruitment_demand_review'];
BEGIN
  LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM system_configs WHERE key='explicit_module_permissions_v1') THEN RETURN; END IF;
  FOR member IN SELECT * FROM users WHERE deleted_at IS NULL ORDER BY id FOR UPDATE LOOP
    expanded := ARRAY[]::text[];
    FOREACH capability IN ARRAY old_capabilities LOOP
      allowed := CASE
        WHEN capability='employee_account_manage' THEN member.sys_role='system_admin' OR (member.sys_role IN ('hr','hr_user') AND capability=ANY(member.hr_capabilities::text[]))
        WHEN capability IN ('cycle_terminate','cycle_delete') THEN member.sys_role IN ('hr','hr_user','system_admin') AND capability=ANY(member.hr_capabilities::text[])
        WHEN capability IN ('recruitment_edit','recruitment_demand_review') THEN capability=ANY(member.hr_capabilities::text[])
        WHEN capability='recruitment_view' THEN member.sys_role IN ('hr','system_admin') OR capability=ANY(member.hr_capabilities::text[]) OR 'recruitment_edit'=ANY(member.hr_capabilities::text[])
        WHEN capability='talent_hiring_confirm' THEN member.sys_role='hr' OR capability=ANY(member.hr_capabilities::text[])
        ELSE member.sys_role IN ('hr','system_admin') OR (member.sys_role='hr_user' AND capability=ANY(member.hr_capabilities::text[])) END;
      IF allowed THEN expanded:=array_append(expanded,capability); END IF;
    END LOOP;
    -- Old archive permissions included these writes/reads. Expand them once, visibly.
    IF 'employee_archive_edit'=ANY(expanded) THEN
      expanded:=expanded||ARRAY['employee_archive_view','employee_contract_manage','employee_lifecycle_manage','personnel_reference_edit','employee_archive_export','recruitment_view','recruitment_edit','recruitment_manage','recruitment_export'];
    END IF;
    IF 'employee_archive_review'=ANY(expanded) THEN expanded:=expanded||ARRAY['employee_archive_view','employee_archive_export','recruitment_view','recruitment_export']; END IF;
    IF 'organization_edit'=ANY(expanded) THEN expanded:=expanded||ARRAY['employee_directory_export']; END IF;
    IF member.sys_role IN ('hr','system_admin') THEN expanded:=expanded||ARRAY['performance_global_manage','organization_review']; END IF;
    IF member.is_assessor_only THEN expanded:=ARRAY[]::text[]; END IF;
    SELECT COALESCE(array_agg(DISTINCT v ORDER BY v), ARRAY[]::text[]) INTO normalized FROM unnest(expanded) v;
    target_role:=CASE WHEN member.sys_role='system_admin' THEN 'system_admin'::sys_role ELSE 'employee'::sys_role END;
    IF member.hr_capabilities::text[] IS DISTINCT FROM normalized OR member.sys_role IS DISTINCT FROM target_role THEN
      UPDATE users SET hr_capabilities=normalized,sys_role=target_role,auth_version=auth_version+1 WHERE id=member.id;
      INSERT INTO audit_logs(action,entity_type,entity_id,old_value,new_value)
      VALUES('initialize_explicit_module_permissions','user',member.id,
        jsonb_build_object('sysRole',member.sys_role,'capabilities',member.hr_capabilities,'version',member.auth_version),
        jsonb_build_object('sysRole',target_role,'capabilities',normalized,'version',member.auth_version+1,'source','one_time_policy_expansion'));
      changed_count:=changed_count+1;
    END IF;
  END LOOP;
  INSERT INTO system_configs(key,value,description) VALUES('explicit_module_permissions_v1',jsonb_build_object('version',1,'changed',changed_count),'One-time explicit module permission initialization');
END $$;
COMMIT;
