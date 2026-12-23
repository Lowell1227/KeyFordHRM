CREATE TABLE "payroll_memos" (
  "id" UUID NOT NULL PRIMARY KEY,
  "subject_id" UUID NOT NULL REFERENCES "contract_subjects"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  "actor_id" UUID NOT NULL REFERENCES "users"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  "domain" VARCHAR(20) NOT NULL CHECK ("domain" IN ('formal','validation')),
  "month" VARCHAR(7) NOT NULL CHECK ("month" ~ '^[2-9][0-9]{3}-(0[1-9]|1[0-2])$'),
  "title" VARCHAR(80) NOT NULL CHECK (btrim("title") <> ''),
  "note" VARCHAR(1200) NOT NULL,
  "done" BOOLEAN NOT NULL DEFAULT FALSE,
  "version" INTEGER NOT NULL DEFAULT 1 CHECK ("version" > 0),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "payroll_memos_scope" ON "payroll_memos" ("subject_id","actor_id","domain","month","done","updated_at");
