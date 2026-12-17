CREATE TABLE "budget_alerts" (
	"tenant_id" text NOT NULL,
	"month" date NOT NULL,
	"level" integer NOT NULL,
	"spent_usd" numeric(12, 6) NOT NULL,
	"budget_usd" numeric(10, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "budget_alerts_pk" PRIMARY KEY("tenant_id","month","level"),
	CONSTRAINT "budget_alerts_level_check" CHECK ("budget_alerts"."level" in (80, 100))
);
--> statement-breakpoint
ALTER TABLE "budget_alerts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "budget_alerts" ADD CONSTRAINT "budget_alerts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "messages_pending_idx" ON "messages" USING btree ("tenant_id","created_at") WHERE "messages"."status" = 'pending';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "budget_alerts" AS PERMISSIVE FOR ALL TO public USING ("budget_alerts"."tenant_id" = (select current_setting('app.tenant_id', true)));