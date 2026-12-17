-- B-08: the budget warning outbox. Same rules as every tenant table (ADR 0005).
ALTER TABLE budget_alerts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON budget_alerts TO chat_app;
