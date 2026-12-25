import type { Client } from "pg";

/** The role the Worker signs in as (0005_connector_role.sql). */
export const CONNECTOR_ROLE = "stockroom_connector";

/** Everything the connector may do, table by table. Anything more, or less, is a problem. */
const EXPECTED_GRANTS: Record<string, string> = {
	"public.categories": "SELECT",
	"public.customers": "SELECT",
	"public.order_items": "INSERT, SELECT",
	"public.orders": "INSERT, SELECT",
	"public.products": "SELECT",
	"staging.flat_sales": "SELECT",
};

const ROLE_SQL = `
	SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb, rolreplication,
		ARRAY(SELECT roleid::regrole::text FROM pg_auth_members WHERE member = r.oid) AS member_of,
		has_database_privilege(r.oid, current_database(), 'CREATE') AS can_create_schemas,
		ARRAY(SELECT nspname::text FROM pg_namespace
			WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
				AND has_schema_privilege(r.oid, oid, 'CREATE')) AS can_create_in
	FROM pg_roles AS r WHERE rolname = $1`;

// has_table_privilege also counts rights that come through PUBLIC or another role.
const GRANTS_SQL = `
	SELECT n.nspname || '.' || c.relname AS "table", string_agg(p.name, ', ' ORDER BY p.name) AS grants
	FROM pg_class AS c
	JOIN pg_namespace AS n ON n.oid = c.relnamespace
	CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES',
		'TRIGGER', 'MAINTAIN']) AS p (name)
	WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
		AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
		AND has_table_privilege($1, c.oid, p.name)
	GROUP BY 1`;

interface RoleRow {
	rolbypassrls: boolean;
	rolsuper: boolean;
	rolcreaterole: boolean;
	rolcreatedb: boolean;
	rolreplication: boolean;
	member_of: string[];
	can_create_schemas: boolean;
	can_create_in: string[];
}

/**
 * Lists everything wrong with the connector's rights, and changes nothing. An empty list
 * means the role is as narrow as 0005 made it. The tests run this on their own Postgres,
 * and `npm run db:check` runs it on a real Neon branch, where a role made or changed in
 * the console would show up.
 */
export async function connectorProblems(client: Client): Promise<string[]> {
	const role = (await client.query<RoleRow>(ROLE_SQL, [CONNECTOR_ROLE])).rows[0];
	if (!role) return [`${CONNECTOR_ROLE} doesn't exist: run the migrations`];

	const problems: string[] = [];
	if (role.rolbypassrls) problems.push("has BYPASSRLS, so it skips every policy");
	if (role.rolsuper) problems.push("is a superuser");
	if (role.rolcreaterole) problems.push("can create roles");
	if (role.rolcreatedb) problems.push("can create databases");
	if (role.rolreplication) problems.push("can copy the whole database by replication");
	if (role.member_of.length) problems.push(`has the rights of ${role.member_of.join(", ")}`);
	if (role.can_create_schemas) problems.push("can create schemas");
	if (role.can_create_in.length) problems.push(`can create in ${role.can_create_in.join(", ")}`);

	const { rows } = await client.query<{ table: string; grants: string }>(GRANTS_SQL, [
		CONNECTOR_ROLE,
	]);
	const actual = new Map(rows.map((row) => [row.table, row.grants]));
	for (const table of new Set([...actual.keys(), ...Object.keys(EXPECTED_GRANTS)])) {
		const has = actual.get(table) ?? "nothing";
		const expected = EXPECTED_GRANTS[table] ?? "nothing";
		if (has !== expected) problems.push(`may ${has} on ${table}, expected ${expected}`);
	}
	return problems.map((problem) => `${CONNECTOR_ROLE} ${problem}`);
}
