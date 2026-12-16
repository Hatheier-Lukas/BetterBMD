CREATE TABLE "payment_methods" (
	"tenant_id" uuid NOT NULL,
	"id" text NOT NULL,
	"label" text NOT NULL,
	"booking_symbol" text NOT NULL,
	"counterparty_account_code" text NOT NULL,
	CONSTRAINT "payment_methods_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "payment_methods_tenant_label_unique" UNIQUE("tenant_id","label"),
	CONSTRAINT "payment_methods_symbol_length_check" CHECK (length("payment_methods"."booking_symbol") between 1 and 12)
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "account_role" text DEFAULT 'general' NOT NULL;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "payment_method_id" text;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "booking_symbol" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_counterparty_account_fk" FOREIGN KEY ("tenant_id","counterparty_account_code") REFERENCES "public"."accounts"("tenant_id","code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_payment_method_fk" FOREIGN KEY ("tenant_id","payment_method_id") REFERENCES "public"."payment_methods"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_role_check" CHECK ("accounts"."account_role" in ('general', 'receivable', 'payable'));--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_role_type_check" CHECK (("accounts"."account_role" <> 'receivable' or "accounts"."account_type" = 'asset') and ("accounts"."account_role" <> 'payable' or "accounts"."account_type" = 'liability'));
--> statement-breakpoint
UPDATE "accounts" SET "account_role" = 'receivable'
WHERE "code" = '2000' AND "account_type" = 'asset' AND "is_sample" = 1 AND "account_role" = 'general';
--> statement-breakpoint
UPDATE "accounts" SET "account_role" = 'payable'
WHERE "code" = '3300' AND "account_type" = 'liability' AND "is_sample" = 1 AND "account_role" = 'general';
--> statement-breakpoint
INSERT INTO "payment_methods" ("tenant_id", "id", "label", "booking_symbol", "counterparty_account_code")
SELECT "tenant_id", 'cash', 'Bar', 'KA', "code" FROM "accounts" WHERE "code" = '1000'
ON CONFLICT ("tenant_id", "id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "payment_methods" ("tenant_id", "id", "label", "booking_symbol", "counterparty_account_code")
SELECT "tenant_id", 'bank', 'Bank', 'BA', "code" FROM "accounts" WHERE "code" = '1200'
ON CONFLICT ("tenant_id", "id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "payment_methods" ("tenant_id", "id", "label", "booking_symbol", "counterparty_account_code")
SELECT "tenant_id", 'receivable', 'Offene Forderung', 'FO', "code" FROM "accounts" WHERE "code" = '2000'
ON CONFLICT ("tenant_id", "id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "payment_methods" ("tenant_id", "id", "label", "booking_symbol", "counterparty_account_code")
SELECT "tenant_id", 'payable', 'Offene Verbindlichkeit', 'VB', "code" FROM "accounts" WHERE "code" = '3300'
ON CONFLICT ("tenant_id", "id") DO NOTHING;
--> statement-breakpoint
ALTER TABLE "payment_methods" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_methods" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payment_methods_tenant_isolation ON "payment_methods" FOR ALL
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);