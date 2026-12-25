-- 0005: the role the Worker signs in as.
--
-- Until now the Worker used the owner role, which can change the schema and, on Neon, has
-- BYPASSRLS: no row-level security policy would ever stop it. From here on there are two roles:
--
--   the owner             runs these migrations and the seed script, from your computer only
--   stockroom_connector   is all the deployed Worker has
--
-- Create this role here, in SQL, and never in the Neon Console: a role made there joins
-- neon_superuser and gets BYPASSRLS.
--
-- It has no password yet, so nobody can sign in with it. A password in this file would be
-- public. Generate one for each branch in the Neon Console: Roles, then Reset password.

CREATE ROLE stockroom_connector
	LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;

GRANT USAGE ON SCHEMA public, staging TO stockroom_connector;

-- What the tools read. staging.flat_sales is for compare_designs.
GRANT SELECT ON customers, categories, products, orders, order_items, staging.flat_sales
	TO stockroom_connector;

-- What create_order writes. Nothing updates, deletes or empties a table, so the role can't.
GRANT INSERT ON orders, order_items TO stockroom_connector;
