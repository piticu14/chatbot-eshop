-- B-12 (ADR 0013): roles for merchant accounts. Like chat_app and chat_metrics they cannot log in;
-- `migrate` creates the login user for chat_auth from DATABASE_AUTH_URL.
DO $$
BEGIN
  -- Better Auth's tables in the schema `auth`, and nothing in `public`.
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'chat_auth') THEN
    CREATE ROLE chat_auth NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  -- Owns sync_merchant_tenant(): writes merchant tenants only.
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'chat_tenant_writer') THEN
    CREATE ROLE chat_tenant_writer NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;
