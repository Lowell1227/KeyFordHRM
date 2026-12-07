CREATE TABLE "payroll_payslip_publications" (
    "version_id" UUID NOT NULL,
    "published_by_id" UUID NOT NULL,
    "published_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_payslip_publications_pkey" PRIMARY KEY ("version_id"),
    CONSTRAINT "payroll_payslip_publications_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "payroll_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "payroll_payslips" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "version_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "viewed_at" TIMESTAMPTZ(6),

    CONSTRAINT "payroll_payslips_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payroll_payslips_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "payroll_payslip_publications"("version_id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "payroll_payslips_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "payroll_payslips_version_id_employee_id_key" ON "payroll_payslips"("version_id", "employee_id");
CREATE INDEX "payroll_payslips_employee_id_idx" ON "payroll_payslips"("employee_id");
