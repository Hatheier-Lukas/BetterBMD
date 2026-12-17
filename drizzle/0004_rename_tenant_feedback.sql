ALTER TABLE "tenant_feedback" RENAME TO "feedback_items";
--> statement-breakpoint
ALTER TABLE "feedback_items" RENAME CONSTRAINT "tenant_feedback_message_length_check" TO "feedback_items_message_length_check";
--> statement-breakpoint
ALTER TABLE "feedback_items" RENAME CONSTRAINT "tenant_feedback_tenant_id_tenants_id_fk" TO "feedback_items_tenant_id_tenants_id_fk";
--> statement-breakpoint
ALTER POLICY tenant_feedback_insert_member ON "feedback_items" RENAME TO feedback_items_insert_member;
--> statement-breakpoint
ALTER POLICY tenant_feedback_select_admin ON "feedback_items" RENAME TO feedback_items_select_admin;
