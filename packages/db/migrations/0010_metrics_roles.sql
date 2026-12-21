-- B-11: the operator dashboard (Grafana) reads metrics across tenants, which the app user cannot.
-- chat_metrics_owner: owns the metrics_* views; may read only number, status and time columns of
--   messages, usage_daily, tenants and budget_alerts (never message text). No login, no members.
-- chat_metrics: may read the metrics_* views and nothing else. The Grafana login user is added to it
--   by `pnpm migrate` when METRICS_DATABASE_URL is set.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'chat_metrics_owner') THEN
    CREATE ROLE chat_metrics_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'chat_metrics') THEN
    CREATE ROLE chat_metrics NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
