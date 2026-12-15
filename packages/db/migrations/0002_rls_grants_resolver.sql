-- FORCE: the table owner obeys the policies too (superusers never do).
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE sites FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE data_sources FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE products FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE pages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE conversations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE messages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tool_calls FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE usage_daily FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO chat_app, chat_resolver;
--> statement-breakpoint
-- Tenants are read-only for the app: it must not change its own budget, plan or status.
GRANT SELECT ON tenants TO chat_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON sites, data_sources, products, pages, conversations, messages, tool_calls, usage_daily TO chat_app;
--> statement-breakpoint
GRANT SELECT (id, status) ON tenants TO chat_resolver;
--> statement-breakpoint
GRANT SELECT (id, tenant_id, site_key, allowed_origins) ON sites TO chat_resolver;
--> statement-breakpoint
-- The only read that works without a tenant: session creation knows just the public site key (B-03).
-- It needs the exact key and returns only what the origin check needs.
CREATE FUNCTION resolve_site(p_site_key text)
RETURNS TABLE (tenant_id text, site_id text, allowed_origins text[], tenant_status text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.tenant_id, s.id, s.allowed_origins, t.status
  FROM public.sites s JOIN public.tenants t ON t.id = s.tenant_id
  WHERE s.site_key = p_site_key
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION resolve_site(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION resolve_site(text) TO chat_app;
--> statement-breakpoint
-- Changing the owner needs membership and CREATE on the schema; both are temporary.
GRANT chat_resolver TO CURRENT_USER;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO chat_resolver;
--> statement-breakpoint
ALTER FUNCTION resolve_site(text) OWNER TO chat_resolver;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM chat_resolver;
--> statement-breakpoint
REVOKE chat_resolver FROM CURRENT_USER;
