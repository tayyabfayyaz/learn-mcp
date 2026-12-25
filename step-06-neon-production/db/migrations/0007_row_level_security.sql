-- 0007: Postgres itself keeps the companies apart.
--
-- Every query already names its company (WHERE org_id = $1). That is the first lock, and one
-- forgotten filter opens it. From here on each table also has a policy, which Postgres adds to
-- every query: a row exists for you only if its org_id is the company set for this transaction,
--
--   SELECT set_config('app.tenant_id', <company>, true)
--
-- With no company set, current_setting(..., true) gives nothing, nothing equals nothing, and
-- the query sees no rows.
--
--   ENABLE       turns the policies on, for every role except the table's owner
--   FORCE        turns them on for the owner too
--   USING        which rows can be read, changed or deleted
--   WITH CHECK   which rows can be written, so nobody can add a row to another company
--
-- The policy names no role, so it holds for all of them. A role with BYPASSRLS still skips it.
-- On Neon that includes the owner, and that is why the Worker never signs in as the owner.
--
-- Any later migration that reads or changes rows must set the company first, one at a time.

DO $$
DECLARE
	business_table regclass;
BEGIN
	FOREACH business_table IN ARRAY ARRAY[
		'public.customers', 'public.categories', 'public.products', 'public.orders',
		'public.order_items', 'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf',
		'staging.products_2nf', 'staging.order_items_2nf'
	]::regclass[]
	LOOP
		EXECUTE format(
			'ALTER TABLE %s ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', business_table);
		EXECUTE format($policy$
			CREATE POLICY own_company ON %s
				USING (org_id = current_setting('app.tenant_id', true))
				WITH CHECK (org_id = current_setting('app.tenant_id', true))
			$policy$, business_table);
		-- TRUNCATE empties a table for every company at once, and policies don't apply to it.
		-- CURRENT_USER is the owner, who is running this.
		EXECUTE format(
			'REVOKE TRUNCATE ON %s FROM PUBLIC, CURRENT_USER, stockroom_connector', business_table);
	END LOOP;
END
$$;

REVOKE TRUNCATE ON public.schema_migrations FROM PUBLIC, CURRENT_USER, stockroom_connector;
