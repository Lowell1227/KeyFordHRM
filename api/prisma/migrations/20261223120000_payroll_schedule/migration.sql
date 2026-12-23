-- A plan is separate from verified attendance. Work dates are local to Shanghai.
CREATE TABLE "payroll_schedule_days" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "subject_id" UUID NOT NULL,
  "domain" VARCHAR(20) NOT NULL,
  "month" VARCHAR(7) NOT NULL,
  "employee_id" UUID NOT NULL,
  "employee_no" VARCHAR(30) NOT NULL,
  "name" VARCHAR(50) NOT NULL,
  "work_date" DATE NOT NULL,
  "shift" VARCHAR(40) NOT NULL,
  "start_at" TIMESTAMPTZ(6),
  "end_at" TIMESTAMPTZ(6),
  "is_rest" BOOLEAN NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "payroll_schedule_days_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payroll_schedule_days_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "contract_subjects"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payroll_schedule_days_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payroll_schedule_days_scope" CHECK ("domain" IN ('validation','formal')
    AND "month" = to_char("work_date", 'YYYY-MM') AND "version" > 0),
  CONSTRAINT "payroll_schedule_days_interval" CHECK (
    ("is_rest" AND "shift" = '休息' AND "start_at" IS NULL AND "end_at" IS NULL) OR
    (NOT "is_rest" AND "shift" <> '休息' AND "start_at" IS NOT NULL AND "end_at" IS NOT NULL
     AND "work_date" = ("start_at" AT TIME ZONE 'Asia/Shanghai')::date
     AND "end_at" > "start_at" AND "end_at" < "start_at" + INTERVAL '24 hours'))
);
CREATE UNIQUE INDEX "payroll_schedule_employee_day" ON "payroll_schedule_days" ("domain", "subject_id", "employee_id", "work_date");
CREATE INDEX "payroll_schedule_month" ON "payroll_schedule_days" ("domain", "subject_id", "month", "work_date");

CREATE TABLE "payroll_schedule_changes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "day_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "actor_id" UUID NOT NULL,
  "source_hash" VARCHAR(64) NOT NULL,
  "sheet" VARCHAR(31) NOT NULL,
  "row" INTEGER NOT NULL,
  "reason" VARCHAR(200),
  "before" JSONB,
  "after" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payroll_schedule_changes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payroll_schedule_changes_day_id_fkey" FOREIGN KEY ("day_id") REFERENCES "payroll_schedule_days"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payroll_schedule_changes_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payroll_schedule_changes_version" CHECK (
    ("version" = 1 AND "before" IS NULL) OR
    ("version" > 1 AND "before" IS NOT NULL AND "reason" IS NOT NULL AND length(trim("reason")) > 0))
);
CREATE UNIQUE INDEX "payroll_schedule_changes_day_id_version_key" ON "payroll_schedule_changes" ("day_id", "version");
