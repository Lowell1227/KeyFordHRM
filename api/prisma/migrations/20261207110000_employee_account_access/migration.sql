ALTER TABLE "users"
  ADD COLUMN "account_access_state" varchar(16) NOT NULL DEFAULT 'pending',
  ADD COLUMN "auth_version" integer NOT NULL DEFAULT 0,
  ADD COLUMN "personal_password_verified_at" timestamptz;

ALTER TABLE "users" ADD CONSTRAINT "users_account_access_state_check"
  CHECK ("account_access_state" IN ('pending', 'enabled', 'paused'));
ALTER TABLE "users" ADD CONSTRAINT "users_auth_version_check" CHECK ("auth_version" >= 0);

-- Only existing explicit DingTalk authorization constitutes delivery. This does not alter
-- employee status, bindings, roles, historical passwords or any employee business data.
UPDATE "users" AS u SET "account_access_state" = 'enabled'
WHERE u."account_type" = 'employee' AND EXISTS (
  SELECT 1 FROM "external_identity_bindings" AS b
  WHERE b."user_id" = u."id" AND b."provider" = 'dingtalk'
    AND b."status" = 'enabled' AND b."ended_at" IS NULL
);
