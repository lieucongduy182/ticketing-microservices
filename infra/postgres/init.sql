-- Idempotent bootstrap, run by the postgres-init service on every `up`. Passwords come from its env via \getenv (psql 15+).
\getenv identity_pw IDENTITY_DB_PASSWORD
\getenv catalog_pw CATALOG_DB_PASSWORD
\getenv inventory_pw INVENTORY_DB_PASSWORD

-- DO bodies are dollar-quoted, so psql cannot interpolate into them; pass the values through session settings.
SELECT set_config('init.identity_pw', :'identity_pw', false),
       set_config('init.catalog_pw', :'catalog_pw', false),
       set_config('init.inventory_pw', :'inventory_pw', false) \gset ignored_

DO $$
DECLARE
  svc text;
BEGIN
  FOREACH svc IN ARRAY ARRAY['identity', 'catalog', 'inventory'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = svc) THEN
      EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', svc, current_setting('init.' || svc || '_pw'));
    ELSE
      EXECUTE format('ALTER ROLE %I PASSWORD %L', svc, current_setting('init.' || svc || '_pw'));
    END IF;
  END LOOP;
END
$$;

SELECT 'CREATE DATABASE identity OWNER identity' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'identity') \gexec
SELECT 'CREATE DATABASE catalog OWNER catalog' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'catalog') \gexec
SELECT 'CREATE DATABASE inventory OWNER inventory' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'inventory') \gexec

REVOKE CONNECT ON DATABASE identity FROM PUBLIC;
REVOKE CONNECT ON DATABASE catalog FROM PUBLIC;
REVOKE CONNECT ON DATABASE inventory FROM PUBLIC;
