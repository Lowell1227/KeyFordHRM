ALTER TABLE "payroll_adjustments" ADD COLUMN "source_key" VARCHAR(200);

CREATE UNIQUE INDEX "payroll_adjustments_source_key"
  ON "payroll_adjustments"("domain", "subject_id", "employee_id", "source_key");

CREATE TABLE "payroll_adjustment_requests" (
  "domain" VARCHAR(20) NOT NULL,
  "actor_id" UUID NOT NULL,
  "request_id" UUID NOT NULL,
  "adjustment_id" UUID NOT NULL,
  CONSTRAINT "payroll_adjustment_requests_pkey" PRIMARY KEY ("domain", "actor_id", "request_id"),
  CONSTRAINT "payroll_adjustment_requests_adjustment_id_fkey"
    FOREIGN KEY ("adjustment_id") REFERENCES "payroll_adjustments"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "payroll_adjustment_requests_adjustment_id_idx" ON "payroll_adjustment_requests"("adjustment_id");
