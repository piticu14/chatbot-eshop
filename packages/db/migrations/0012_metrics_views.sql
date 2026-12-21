-- B-11: aggregates for the operator dashboard and its alerts (ADR 0012). The views run with their
-- owner's rights (chat_metrics_owner): its metrics_read policies let it see every tenant, and its
-- column grants keep message text, sources, diagnostics and feedback out of reach.
GRANT USAGE ON SCHEMA public TO chat_metrics_owner, chat_metrics;
--> statement-breakpoint
GRANT SELECT (tenant_id, role, status, model, ttft_ms, latency_ms, error_code, created_at) ON messages TO chat_metrics_owner;
--> statement-breakpoint
GRANT SELECT (tenant_id, site_id, date, conversations, answers, tokens_input, tokens_cached, tokens_output, cost_usd) ON usage_daily TO chat_metrics_owner;
--> statement-breakpoint
GRANT SELECT (id, name, monthly_budget_usd, status) ON tenants TO chat_metrics_owner;
--> statement-breakpoint
GRANT SELECT (tenant_id, month, level, created_at) ON budget_alerts TO chat_metrics_owner;
--> statement-breakpoint
-- One row per finished answer: no text, only how it went.
CREATE VIEW metrics_answers AS
  SELECT tenant_id, created_at, status, model, ttft_ms, latency_ms, error_code
  FROM public.messages
  WHERE role = 'assistant' AND status <> 'pending';
--> statement-breakpoint
CREATE VIEW metrics_usage_daily AS
  SELECT tenant_id, site_id, date, conversations, answers, tokens_input, tokens_cached, tokens_output, cost_usd
  FROM public.usage_daily;
--> statement-breakpoint
-- This UTC month per tenant. budget_usd NULL: DEFAULT_TENANT_MONTHLY_BUDGET_USD applies, which only
-- the API knows; alert_level is what the API recorded against the budget it used (80, 100 or 0).
CREATE VIEW metrics_budget AS
  SELECT
    t.id AS tenant_id,
    t.name AS tenant_name,
    t.status AS tenant_status,
    t.monthly_budget_usd AS budget_usd,
    COALESCE((
      SELECT sum(u.cost_usd) FROM public.usage_daily u
      WHERE u.tenant_id = t.id AND u.date >= date_trunc('month', now() AT TIME ZONE 'utc')::date
    ), 0)::numeric(12, 6) AS spent_usd,
    COALESCE((
      SELECT max(a.level) FROM public.budget_alerts a
      WHERE a.tenant_id = t.id AND a.month = date_trunc('month', now() AT TIME ZONE 'utc')::date
    ), 0) AS alert_level
  FROM public.tenants t;
--> statement-breakpoint
-- Changing the owner needs membership and CREATE on the schema; both are temporary.
GRANT chat_metrics_owner TO CURRENT_USER;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO chat_metrics_owner;
--> statement-breakpoint
ALTER VIEW metrics_answers OWNER TO chat_metrics_owner;
--> statement-breakpoint
ALTER VIEW metrics_usage_daily OWNER TO chat_metrics_owner;
--> statement-breakpoint
ALTER VIEW metrics_budget OWNER TO chat_metrics_owner;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM chat_metrics_owner;
--> statement-breakpoint
REVOKE chat_metrics_owner FROM CURRENT_USER;
--> statement-breakpoint
REVOKE ALL ON metrics_answers, metrics_usage_daily, metrics_budget FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT ON metrics_answers, metrics_usage_daily, metrics_budget TO chat_metrics;
