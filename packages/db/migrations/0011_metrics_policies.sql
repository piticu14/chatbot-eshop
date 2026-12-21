CREATE POLICY "metrics_read" ON "budget_alerts" AS PERMISSIVE FOR SELECT TO "chat_metrics_owner" USING (true);--> statement-breakpoint
CREATE POLICY "metrics_read" ON "messages" AS PERMISSIVE FOR SELECT TO "chat_metrics_owner" USING (true);--> statement-breakpoint
CREATE POLICY "metrics_read" ON "tenants" AS PERMISSIVE FOR SELECT TO "chat_metrics_owner" USING (true);--> statement-breakpoint
CREATE POLICY "metrics_read" ON "usage_daily" AS PERMISSIVE FOR SELECT TO "chat_metrics_owner" USING (true);