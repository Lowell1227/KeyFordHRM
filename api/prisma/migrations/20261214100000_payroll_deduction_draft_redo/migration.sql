ALTER TABLE "payroll_deduction_profiles"
  DROP CONSTRAINT "payroll_deduction_profiles_status_check",
  ADD CONSTRAINT "payroll_deduction_profiles_status_check"
    CHECK ("status" IN ('draft', 'pending', 'returned', 'active', 'disabled'));
