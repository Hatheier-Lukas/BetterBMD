CREATE TABLE "tenant_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_feedback_message_length_check" CHECK (length("tenant_feedback"."message") between 1 and 2000)
);
--> statement-breakpoint
ALTER TABLE "tenant_feedback" ADD CONSTRAINT "tenant_feedback_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tenant_feedback" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_feedback" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_feedback_insert_member ON "tenant_feedback" FOR INSERT
  WITH CHECK (
    "tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND "user_id" = current_setting('app.user_id', true)
    AND EXISTS (
      SELECT 1 FROM "tenant_memberships" AS membership
      WHERE membership.tenant_id = "tenant_feedback"."tenant_id"
        AND membership.user_id = current_setting('app.user_id', true)
    )
  );
--> statement-breakpoint
CREATE POLICY tenant_feedback_select_admin ON "tenant_feedback" FOR SELECT
  USING (
    "tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM "tenant_memberships" AS membership
      WHERE membership.tenant_id = "tenant_feedback"."tenant_id"
        AND membership.user_id = current_setting('app.user_id', true)
        AND membership.role = 'admin'
    )
  );