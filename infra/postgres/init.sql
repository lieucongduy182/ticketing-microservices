-- Runs once, on first volume creation. Passwords come from the container env via \getenv (psql 15+).
\getenv identity_pw IDENTITY_DB_PASSWORD
\getenv catalog_pw CATALOG_DB_PASSWORD

CREATE ROLE identity LOGIN PASSWORD :'identity_pw';
CREATE ROLE catalog LOGIN PASSWORD :'catalog_pw';
CREATE DATABASE identity OWNER identity;
CREATE DATABASE catalog OWNER catalog;

REVOKE CONNECT ON DATABASE identity FROM PUBLIC;
REVOKE CONNECT ON DATABASE catalog FROM PUBLIC;
