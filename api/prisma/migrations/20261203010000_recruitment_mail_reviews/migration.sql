CREATE TABLE "recruitment_mail_reviews" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "revision" INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  "mailbox_id" VARCHAR(80) NOT NULL,
  "mailbox_key" VARCHAR(200) NOT NULL,
  "message_id" VARCHAR(500) NOT NULL,
  "authorized_from" TIMESTAMPTZ(6) NOT NULL,
  "received_at" TIMESTAMPTZ(6) NOT NULL,
  "subject" VARCHAR(500) NOT NULL,
  "sender" VARCHAR(500) NOT NULL,
  "attachment_names" VARCHAR(255)[] NOT NULL DEFAULT ARRAY[]::VARCHAR(255)[],
  "classification" VARCHAR(16) NOT NULL CHECK (classification IN ('resume','uncertain','other')),
  "classification_reason" VARCHAR(200) NOT NULL,
  "classified_by_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recruitment_mail_reviews_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recruitment_mail_reviews_range" CHECK (received_at >= authorized_from)
);
CREATE UNIQUE INDEX "recruitment_mail_reviews_mailbox_key_message_id_key" ON "recruitment_mail_reviews"("mailbox_key","message_id");
CREATE INDEX "recruitment_mail_reviews_classification_received_at_idx" ON "recruitment_mail_reviews"("classification","received_at");
