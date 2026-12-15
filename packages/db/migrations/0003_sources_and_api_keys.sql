CREATE TABLE "api_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"site_id" text NOT NULL,
	"source_id" text NOT NULL,
	"key_hash" text NOT NULL,
	"hint" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_keys_key_hash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
ALTER TABLE "api_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP INDEX "data_sources_site_idx";--> statement-breakpoint
ALTER TABLE "data_sources" ADD COLUMN "next_sync_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "data_sources" ADD COLUMN "sync_state" jsonb;--> statement-breakpoint
ALTER TABLE "data_sources" ADD COLUMN "last_message" text;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "source_id" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "source_id" text;--> statement-breakpoint
ALTER TABLE "data_sources" ADD CONSTRAINT "data_sources_site_id_unique" UNIQUE("tenant_id","site_id","id");--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_site_fk" FOREIGN KEY ("tenant_id","site_id") REFERENCES "public"."sites"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_source_fk" FOREIGN KEY ("tenant_id","site_id","source_id") REFERENCES "public"."data_sources"("tenant_id","site_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_source_fk" FOREIGN KEY ("tenant_id","site_id","source_id") REFERENCES "public"."data_sources"("tenant_id","site_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_source_fk" FOREIGN KEY ("tenant_id","site_id","source_id") REFERENCES "public"."data_sources"("tenant_id","site_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "data_sources_due_idx" ON "data_sources" USING btree ("next_sync_at");--> statement-breakpoint
CREATE INDEX "pages_source_idx" ON "pages" USING btree ("tenant_id","source_id");--> statement-breakpoint
CREATE INDEX "products_source_idx" ON "products" USING btree ("tenant_id","source_id");--> statement-breakpoint
ALTER TABLE "data_sources" ADD CONSTRAINT "data_sources_last_status_check" CHECK ("data_sources"."last_status" in ('ok', 'unchanged', 'held', 'failed'));--> statement-breakpoint
CREATE POLICY "resolver_read" ON "data_sources" AS PERMISSIVE FOR SELECT TO "chat_resolver" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "api_keys" AS PERMISSIVE FOR ALL TO public USING ("api_keys"."tenant_id" = (select current_setting('app.tenant_id', true)));--> statement-breakpoint
CREATE POLICY "resolver_read" ON "api_keys" AS PERMISSIVE FOR SELECT TO "chat_resolver" USING (true);