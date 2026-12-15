-- Group roles without login. Roles belong to the whole server, so they may already exist.
-- chat_app: what the API and worker may do. The login user is added to it by `pnpm migrate`.
-- chat_resolver: owns resolve_site() and nothing else.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'chat_app') THEN
    CREATE ROLE chat_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'chat_resolver') THEN
    CREATE ROLE chat_resolver NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
