ALTER TABLE "accounts" ADD COLUMN "account_class" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "accounts" SET "account_class" = substring("code" from 1 for 1)::integer WHERE "code" ~ '^[0-9]';--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_class_check" CHECK ("accounts"."account_class" between 0 and 9);