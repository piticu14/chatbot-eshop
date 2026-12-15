ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON api_keys TO chat_app;
--> statement-breakpoint
GRANT SELECT (id, tenant_id, site_id, source_id, key_hash, revoked_at) ON api_keys TO chat_resolver;
--> statement-breakpoint
GRANT SELECT (id, tenant_id, next_sync_at) ON data_sources TO chat_resolver;
--> statement-breakpoint
-- The push API knows only the secret key. It needs the exact hash and returns IDs.
CREATE FUNCTION resolve_api_key(p_key_hash text)
RETURNS TABLE (tenant_id text, site_id text, source_id text, tenant_status text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT k.tenant_id, k.site_id, k.source_id, t.status
  FROM public.api_keys k JOIN public.tenants t ON t.id = k.tenant_id
  WHERE k.key_hash = p_key_hash AND k.revoked_at IS NULL
$$;
--> statement-breakpoint
-- The worker asks which syncs are due across all shops. It gets IDs, never settings or shop data.
CREATE FUNCTION list_due_sources(p_limit integer)
RETURNS TABLE (tenant_id text, source_id text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT d.tenant_id, d.id
  FROM public.data_sources d JOIN public.tenants t ON t.id = d.tenant_id
  WHERE d.next_sync_at <= now() AND t.status = 'active'
  ORDER BY d.next_sync_at, d.id
  LIMIT p_limit
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION resolve_api_key(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION resolve_api_key(text) TO chat_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION list_due_sources(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION list_due_sources(integer) TO chat_app;
--> statement-breakpoint
-- Changing the owner needs membership and CREATE on the schema; both are temporary.
GRANT chat_resolver TO CURRENT_USER;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO chat_resolver;
--> statement-breakpoint
ALTER FUNCTION resolve_api_key(text) OWNER TO chat_resolver;
--> statement-breakpoint
ALTER FUNCTION list_due_sources(integer) OWNER TO chat_resolver;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM chat_resolver;
--> statement-breakpoint
REVOKE chat_resolver FROM CURRENT_USER;
