CREATE INDEX "pages_unindexed_idx" ON "pages" USING btree ("tenant_id","site_id") WHERE "pages"."indexed_at" is null;--> statement-breakpoint
CREATE INDEX "products_unindexed_idx" ON "products" USING btree ("tenant_id","site_id") WHERE "products"."indexed_at" is null;--> statement-breakpoint
CREATE POLICY "resolver_read" ON "pages" AS PERMISSIVE FOR SELECT TO "chat_resolver" USING (true);--> statement-breakpoint
CREATE POLICY "resolver_read" ON "products" AS PERMISSIVE FOR SELECT TO "chat_resolver" USING (true);