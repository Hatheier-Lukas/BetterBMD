CREATE TABLE "accounts" (
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"account_type" text NOT NULL,
	"group_name" text NOT NULL,
	"is_sample" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "accounts_tenant_id_code_pk" PRIMARY KEY("tenant_id","code"),
	CONSTRAINT "accounts_type_check" CHECK ("accounts"."account_type" in ('asset', 'liability', 'income', 'expense', 'tax')),
	CONSTRAINT "accounts_is_sample_check" CHECK ("accounts"."is_sample" in (0, 1))
);
--> statement-breakpoint
CREATE TABLE "fiscal_periods" (
	"tenant_id" uuid NOT NULL,
	"id" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "fiscal_periods_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "fiscal_periods_status_check" CHECK ("fiscal_periods"."status" in ('open', 'closed')),
	CONSTRAINT "fiscal_periods_date_check" CHECK ("fiscal_periods"."starts_on" <= "fiscal_periods"."ends_on")
);
--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"tenant_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"voucher_id" uuid NOT NULL,
	"period_id" text NOT NULL,
	"description" text NOT NULL,
	"booking_type" text NOT NULL,
	"tax_code_id" text NOT NULL,
	"net_cents" integer NOT NULL,
	"tax_cents" integer NOT NULL,
	"gross_cents" integer NOT NULL,
	CONSTRAINT "journal_entries_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "journal_entries_tenant_voucher_unique" UNIQUE("tenant_id","voucher_id"),
	CONSTRAINT "journal_entries_type_check" CHECK ("journal_entries"."booking_type" in ('purchase', 'sale')),
	CONSTRAINT "journal_entries_net_check" CHECK ("journal_entries"."net_cents" > 0),
	CONSTRAINT "journal_entries_tax_check" CHECK ("journal_entries"."tax_cents" >= 0),
	CONSTRAINT "journal_entries_gross_check" CHECK ("journal_entries"."gross_cents" = "journal_entries"."net_cents" + "journal_entries"."tax_cents")
);
--> statement-breakpoint
CREATE TABLE "journal_lines" (
	"tenant_id" uuid NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"line_number" integer NOT NULL,
	"account_code" text NOT NULL,
	"debit_cents" integer DEFAULT 0 NOT NULL,
	"credit_cents" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "journal_lines_tenant_id_journal_entry_id_line_number_pk" PRIMARY KEY("tenant_id","journal_entry_id","line_number"),
	CONSTRAINT "journal_lines_amount_check" CHECK ("journal_lines"."debit_cents" >= 0 and "journal_lines"."credit_cents" >= 0 and not ("journal_lines"."debit_cents" > 0 and "journal_lines"."credit_cents" > 0) and ("journal_lines"."debit_cents" > 0 or "journal_lines"."credit_cents" > 0))
);
--> statement-breakpoint
CREATE TABLE "tax_codes" (
	"tenant_id" uuid NOT NULL,
	"id" text NOT NULL,
	"label" text NOT NULL,
	"rate_percent" integer NOT NULL,
	"purchase_tax_account_code" text,
	"sales_tax_account_code" text,
	CONSTRAINT "tax_codes_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "tax_codes_rate_check" CHECK ("tax_codes"."rate_percent" in (0, 10, 13, 20)),
	CONSTRAINT "tax_codes_accounts_check" CHECK (("tax_codes"."rate_percent" = 0 and "tax_codes"."purchase_tax_account_code" is null and "tax_codes"."sales_tax_account_code" is null) or ("tax_codes"."rate_percent" > 0 and "tax_codes"."purchase_tax_account_code" is not null and "tax_codes"."sales_tax_account_code" is not null))
);
--> statement-breakpoint
CREATE TABLE "tenant_memberships" (
	"tenant_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	CONSTRAINT "tenant_memberships_tenant_id_user_id_pk" PRIMARY KEY("tenant_id","user_id"),
	CONSTRAINT "tenant_memberships_role_check" CHECK ("tenant_memberships"."role" in ('admin', 'accountant', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "voucher_sequences" (
	"tenant_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"next_number" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "voucher_sequences_tenant_id_year_pk" PRIMARY KEY("tenant_id","year"),
	CONSTRAINT "voucher_sequences_next_number_check" CHECK ("voucher_sequences"."next_number" > 0)
);
--> statement-breakpoint
CREATE TABLE "vouchers" (
	"tenant_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"voucher_number" text NOT NULL,
	"booking_date" date NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vouchers_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "vouchers_tenant_number_unique" UNIQUE("tenant_id","voucher_number")
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_periods" ADD CONSTRAINT "fiscal_periods_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_voucher_fk" FOREIGN KEY ("tenant_id","voucher_id") REFERENCES "public"."vouchers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_period_fk" FOREIGN KEY ("tenant_id","period_id") REFERENCES "public"."fiscal_periods"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_tax_code_fk" FOREIGN KEY ("tenant_id","tax_code_id") REFERENCES "public"."tax_codes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entry_fk" FOREIGN KEY ("tenant_id","journal_entry_id") REFERENCES "public"."journal_entries"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_account_fk" FOREIGN KEY ("tenant_id","account_code") REFERENCES "public"."accounts"("tenant_id","code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_codes" ADD CONSTRAINT "tax_codes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_codes" ADD CONSTRAINT "tax_codes_purchase_account_fk" FOREIGN KEY ("tenant_id","purchase_tax_account_code") REFERENCES "public"."accounts"("tenant_id","code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_codes" ADD CONSTRAINT "tax_codes_sales_account_fk" FOREIGN KEY ("tenant_id","sales_tax_account_code") REFERENCES "public"."accounts"("tenant_id","code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_sequences" ADD CONSTRAINT "voucher_sequences_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
ALTER TABLE "tenant_memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_memberships" FORCE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_periods" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_periods" FORCE ROW LEVEL SECURITY;
ALTER TABLE "accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounts" FORCE ROW LEVEL SECURITY;
ALTER TABLE "tax_codes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tax_codes" FORCE ROW LEVEL SECURITY;
ALTER TABLE "vouchers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vouchers" FORCE ROW LEVEL SECURITY;
ALTER TABLE "voucher_sequences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "voucher_sequences" FORCE ROW LEVEL SECURITY;
ALTER TABLE "journal_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "journal_entries" FORCE ROW LEVEL SECURITY;
ALTER TABLE "journal_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "journal_lines" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenants_select_member ON tenants FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM tenant_memberships m
    WHERE m.tenant_id = tenants.id
      AND m.user_id = current_setting('app.user_id', true)
  ));
CREATE POLICY tenants_insert_creator ON tenants FOR INSERT
  WITH CHECK (
    id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND created_by = current_setting('app.user_id', true)
  );
CREATE POLICY tenant_memberships_select_self ON tenant_memberships FOR SELECT
  USING (user_id = current_setting('app.user_id', true));
CREATE POLICY tenant_memberships_insert_self ON tenant_memberships FOR INSERT
  WITH CHECK (
    user_id = current_setting('app.user_id', true)
    AND tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY fiscal_periods_tenant_isolation ON fiscal_periods FOR ALL
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY accounts_tenant_isolation ON accounts FOR ALL
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tax_codes_tenant_isolation ON tax_codes FOR ALL
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY vouchers_tenant_isolation ON vouchers FOR ALL
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY voucher_sequences_tenant_isolation ON voucher_sequences FOR ALL
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY journal_entries_tenant_isolation ON journal_entries FOR ALL
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY journal_lines_tenant_isolation ON journal_lines FOR ALL
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE FUNCTION reject_posted_entry_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Gebuchte Buchungsdaten sind unveränderlich; Korrekturen müssen als Storno erfasst werden.';
END;
$$;
CREATE TRIGGER vouchers_immutable BEFORE UPDATE OR DELETE ON vouchers
  FOR EACH ROW EXECUTE FUNCTION reject_posted_entry_mutation();
CREATE TRIGGER journal_entries_immutable BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION reject_posted_entry_mutation();
CREATE TRIGGER journal_lines_immutable BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION reject_posted_entry_mutation();
--> statement-breakpoint
CREATE FUNCTION assert_entry_is_balanced(target_entry_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  line_count integer;
  debit_total bigint;
  credit_total bigint;
BEGIN
  SELECT count(*), coalesce(sum(debit_cents), 0), coalesce(sum(credit_cents), 0)
    INTO line_count, debit_total, credit_total
    FROM journal_lines
    WHERE journal_entry_id = target_entry_id;
  IF line_count < 2 OR debit_total <> credit_total THEN
    RAISE EXCEPTION 'Buchung muss mindestens zwei Zeilen enthalten und ausgeglichen sein.';
  END IF;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION check_entry_balance_after_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM assert_entry_is_balanced(NEW.id);
  RETURN NEW;
END;
$$;
CREATE FUNCTION check_line_balance_after_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM assert_entry_is_balanced(NEW.journal_entry_id);
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER journal_entries_balanced
  AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_entry_balance_after_insert();
CREATE CONSTRAINT TRIGGER journal_lines_balanced
  AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_line_balance_after_insert();