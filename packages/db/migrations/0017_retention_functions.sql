-- Retention and shop deletion (ADR 0014, data-protection §5). The app user still cannot write
-- `tenants`: each change below is one narrow function, keyed by the merchant's organisation, that
-- never touches the operator's tenants (no organisation; policy tenant_writer).
GRANT SELECT (status, retention_days, delete_after),
  UPDATE (retention_days, status, delete_after),
  DELETE ON tenants TO chat_tenant_writer;
--> statement-breakpoint
-- A merchant may shorten conversation retention (30 to 180 days), never lengthen it past 180.
CREATE FUNCTION set_merchant_retention(p_organization_id text, p_days integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_days integer;
BEGIN
  IF p_days IS NULL OR p_days NOT BETWEEN 30 AND 180 THEN
    RAISE EXCEPTION 'invalid retention';
  END IF;
  UPDATE public.tenants SET retention_days = p_days, updated_at = now()
  WHERE organization_id = p_organization_id
  RETURNING retention_days INTO v_days;
  RETURN v_days;
END
$$;
--> statement-breakpoint
-- The owner deletes the shop: the widget and the merchant API stop at once (status closed), and the
-- worker deletes everything after the grace period. Only an active shop: a shop the operator
-- suspended stays suspended. Owner decision 2026-12-21: 14 days.
CREATE FUNCTION schedule_merchant_deletion(p_organization_id text)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_at timestamptz;
BEGIN
  UPDATE public.tenants
  SET status = 'closed', delete_after = now() + interval '14 days', updated_at = now()
  WHERE organization_id = p_organization_id AND status = 'active'
  RETURNING delete_after INTO v_at;
  RETURN v_at;
END
$$;
--> statement-breakpoint
-- Undo within the grace period; only a deletion the merchant started (delete_after is set).
CREATE FUNCTION cancel_merchant_deletion(p_organization_id text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.tenants SET status = 'active', delete_after = NULL, updated_at = now()
  WHERE organization_id = p_organization_id AND status = 'closed' AND delete_after IS NOT NULL
    AND delete_after > now();
  RETURN FOUND;
END
$$;
--> statement-breakpoint
-- The worker, after the grace period: the tenant row goes, and with it (ON DELETE CASCADE) its sites,
-- sources, products, pages, keys, conversations, messages, tool calls, usage and budget alerts.
-- Returns the organisation, so the worker can delete the team's accounts; NULL if not due.
CREATE FUNCTION delete_merchant_tenant(p_tenant_id text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org text;
BEGIN
  DELETE FROM public.tenants
  WHERE id = p_tenant_id AND organization_id IS NOT NULL AND status = 'closed'
    AND delete_after IS NOT NULL AND delete_after <= now()
  RETURNING organization_id INTO v_org;
  RETURN v_org;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION set_merchant_retention(text, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION schedule_merchant_deletion(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION cancel_merchant_deletion(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION delete_merchant_tenant(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION set_merchant_retention(text, integer) TO chat_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION schedule_merchant_deletion(text) TO chat_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION cancel_merchant_deletion(text) TO chat_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION delete_merchant_tenant(text) TO chat_app;
--> statement-breakpoint
GRANT chat_tenant_writer TO CURRENT_USER;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO chat_tenant_writer;
--> statement-breakpoint
ALTER FUNCTION set_merchant_retention(text, integer) OWNER TO chat_tenant_writer;
--> statement-breakpoint
ALTER FUNCTION schedule_merchant_deletion(text) OWNER TO chat_tenant_writer;
--> statement-breakpoint
ALTER FUNCTION cancel_merchant_deletion(text) OWNER TO chat_tenant_writer;
--> statement-breakpoint
ALTER FUNCTION delete_merchant_tenant(text) OWNER TO chat_tenant_writer;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM chat_tenant_writer;
--> statement-breakpoint
REVOKE chat_tenant_writer FROM CURRENT_USER;
--> statement-breakpoint
-- The daily job: every tenant's retention, and the deleted shops whose grace period is over. IDs and
-- numbers only.
GRANT SELECT (id, retention_days, status, delete_after) ON tenants TO chat_resolver;
--> statement-breakpoint
CREATE FUNCTION list_tenant_retention()
RETURNS TABLE (tenant_id text, retention_days integer)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id, t.retention_days FROM public.tenants t ORDER BY t.id
$$;
--> statement-breakpoint
CREATE FUNCTION list_due_tenant_deletions(p_limit integer)
RETURNS TABLE (tenant_id text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id FROM public.tenants t
  WHERE t.organization_id IS NOT NULL AND t.status = 'closed'
    AND t.delete_after IS NOT NULL AND t.delete_after <= now()
  ORDER BY t.delete_after, t.id
  LIMIT p_limit
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION list_tenant_retention() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION list_due_tenant_deletions(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION list_tenant_retention() TO chat_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION list_due_tenant_deletions(integer) TO chat_app;
--> statement-breakpoint
GRANT chat_resolver TO CURRENT_USER;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO chat_resolver;
--> statement-breakpoint
ALTER FUNCTION list_tenant_retention() OWNER TO chat_resolver;
--> statement-breakpoint
ALTER FUNCTION list_due_tenant_deletions(integer) OWNER TO chat_resolver;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM chat_resolver;
--> statement-breakpoint
REVOKE chat_resolver FROM CURRENT_USER;
