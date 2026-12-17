-- B-06: the worker asks which shops have items waiting for the search index. Same pattern as
-- list_due_sources(): a SECURITY DEFINER function owned by chat_resolver, which may read only the
-- columns granted here. It returns IDs, never shop data.
GRANT SELECT (tenant_id, site_id, indexed_at) ON products TO chat_resolver;
--> statement-breakpoint
GRANT SELECT (tenant_id, site_id, indexed_at) ON pages TO chat_resolver;
--> statement-breakpoint
CREATE FUNCTION list_unindexed_sites(p_limit integer)
RETURNS TABLE (tenant_id text, site_id text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.tenant_id, w.site_id
  FROM (
    SELECT p.tenant_id, p.site_id FROM public.products p WHERE p.indexed_at IS NULL
    UNION
    SELECT g.tenant_id, g.site_id FROM public.pages g WHERE g.indexed_at IS NULL
  ) w
  JOIN public.tenants t ON t.id = w.tenant_id
  WHERE t.status = 'active'
  ORDER BY w.tenant_id, w.site_id
  LIMIT p_limit
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION list_unindexed_sites(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION list_unindexed_sites(integer) TO chat_app;
--> statement-breakpoint
-- Changing the owner needs membership and CREATE on the schema; both are temporary.
GRANT chat_resolver TO CURRENT_USER;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO chat_resolver;
--> statement-breakpoint
ALTER FUNCTION list_unindexed_sites(integer) OWNER TO chat_resolver;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM chat_resolver;
--> statement-breakpoint
REVOKE chat_resolver FROM CURRENT_USER;
