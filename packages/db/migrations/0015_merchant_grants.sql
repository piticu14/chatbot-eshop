-- B-12 (ADR 0013): merchant accounts. Same rules as every other table (ADR 0005).
-- Better Auth's tables: only chat_auth may use the schema; the app and metrics users cannot.
REVOKE ALL ON SCHEMA auth FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA auth TO chat_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA auth TO chat_auth;
--> statement-breakpoint
-- A new organisation gets its tenant here. The function decides plan and trial budget, so the caller
-- cannot choose them; a second call for the same organisation only renames the tenant. Demo and test
-- tenants (no organisation) are never touched (policy tenant_writer).
-- ASSUMPTION (ADR 0013): a $2 monthly trial budget until the operator raises it.
GRANT USAGE ON SCHEMA public TO chat_tenant_writer;
--> statement-breakpoint
GRANT SELECT (id, name, organization_id), INSERT (id, name, plan, monthly_budget_usd, organization_id),
  UPDATE (name, updated_at) ON tenants TO chat_tenant_writer;
--> statement-breakpoint
CREATE FUNCTION sync_merchant_tenant(p_organization_id text, p_tenant_id text, p_name text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_name text := btrim(p_name);
  v_id text;
BEGIN
  IF p_organization_id IS NULL OR length(p_organization_id) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid organization id';
  END IF;
  IF p_tenant_id IS NULL OR p_tenant_id !~ '^ten_[0-7][0-9A-HJKMNP-TV-Z]{25}$' THEN
    RAISE EXCEPTION 'invalid tenant id';
  END IF;
  IF v_name IS NULL OR length(v_name) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'invalid shop name';
  END IF;
  INSERT INTO public.tenants AS t (id, name, plan, monthly_budget_usd, organization_id)
  VALUES (p_tenant_id, v_name, 'trial', 2.00, p_organization_id)
  ON CONFLICT (organization_id) DO UPDATE SET name = EXCLUDED.name, updated_at = now()
  RETURNING t.id INTO v_id;
  RETURN v_id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION sync_merchant_tenant(text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION sync_merchant_tenant(text, text, text) TO chat_app;
--> statement-breakpoint
-- Changing the owner needs membership and CREATE on the schema; both are temporary.
GRANT chat_tenant_writer TO CURRENT_USER;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO chat_tenant_writer;
--> statement-breakpoint
ALTER FUNCTION sync_merchant_tenant(text, text, text) OWNER TO chat_tenant_writer;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM chat_tenant_writer;
--> statement-breakpoint
REVOKE chat_tenant_writer FROM CURRENT_USER;
--> statement-breakpoint
-- A signed-in merchant knows only their organisation. Returns the tenant ID and status, nothing else.
GRANT SELECT (organization_id) ON tenants TO chat_resolver;
--> statement-breakpoint
CREATE FUNCTION resolve_merchant_tenant(p_organization_id text)
RETURNS TABLE (tenant_id text, tenant_status text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id, t.status FROM public.tenants t WHERE t.organization_id = p_organization_id
$$;
--> statement-breakpoint
-- The worker's budget e-mails: which warnings are not sent yet, across shops. IDs only.
GRANT SELECT (tenant_id, month, level, created_at, sent_at) ON budget_alerts TO chat_resolver;
--> statement-breakpoint
CREATE FUNCTION list_unsent_budget_alerts(p_limit integer)
RETURNS TABLE (tenant_id text, month date, level integer)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.tenant_id, a.month, a.level
  FROM public.budget_alerts a
  WHERE a.sent_at IS NULL
  ORDER BY a.created_at, a.tenant_id, a.level
  LIMIT p_limit
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION resolve_merchant_tenant(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION resolve_merchant_tenant(text) TO chat_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION list_unsent_budget_alerts(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION list_unsent_budget_alerts(integer) TO chat_app;
--> statement-breakpoint
GRANT chat_resolver TO CURRENT_USER;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO chat_resolver;
--> statement-breakpoint
ALTER FUNCTION resolve_merchant_tenant(text) OWNER TO chat_resolver;
--> statement-breakpoint
ALTER FUNCTION list_unsent_budget_alerts(integer) OWNER TO chat_resolver;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM chat_resolver;
--> statement-breakpoint
REVOKE chat_resolver FROM CURRENT_USER;
