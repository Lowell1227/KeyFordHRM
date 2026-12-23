-- Drafts can only be withdrawn. They never enter payroll parameter releases.
CREATE TABLE "payroll_special_plans" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "subject_id" UUID NOT NULL,
  "domain" VARCHAR(20) NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "scope" VARCHAR(20) NOT NULL,
  "target_id" UUID NOT NULL,
  "target_label" VARCHAR(240) NOT NULL,
  "starts_on" DATE NOT NULL,
  "ends_on" DATE,
  "note" VARCHAR(500) NOT NULL,
  "status" VARCHAR(12) NOT NULL DEFAULT 'draft',
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_by_id" UUID NOT NULL,
  "updated_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payroll_special_plans_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payroll_special_plans_domain" CHECK ("domain" IN ('validation', 'formal')),
  CONSTRAINT "payroll_special_plans_status" CHECK ("status" IN ('draft', 'void') AND "version" > 0),
  CONSTRAINT "payroll_special_plans_dates" CHECK ("ends_on" IS NULL OR "ends_on" >= "starts_on"),
  CONSTRAINT "payroll_special_plans_scope" CHECK (
    ("scope" = 'company' AND "target_id" = "subject_id") OR "scope" IN ('department', 'position', 'employee')
  ),
  CONSTRAINT "payroll_special_plans_name" CHECK (length(trim("name")) > 0)
);
CREATE INDEX "payroll_special_plan_period" ON "payroll_special_plans" ("subject_id", "domain", "starts_on", "ends_on");
