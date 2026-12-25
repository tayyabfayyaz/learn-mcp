import type { Client } from "pg";
import { CONNECTOR_ROLE } from "./check-roles.ts";

/** The one condition every policy must have, as Postgres prints it back. */
const OWN_COMPANY = "(org_id = current_setting('app.tenant_id'::text, true))";

/** Everything outside Postgres's own schemas. */
const OURS = "n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'";

// Every table with an org_id, so that a table added later without a policy is found too.
const TABLES_SQL = `
	SELECT n.nspname || '.' || c.relname AS "table", c.relrowsecurity AS enabled,
		c.relforcerowsecurity AS forced,
		coalesce((
			SELECT jsonb_agg(jsonb_build_object(
				'everyRole', p.polroles = '{0}', 'command', p.polcmd, 'permissive', p.polpermissive,
				'using', pg_get_expr(p.polqual, p.polrelid),
				'check', pg_get_expr(p.polwithcheck, p.polrelid)))
			FROM pg_policy AS p WHERE p.polrelid = c.oid
		), '[]') AS policies
	FROM pg_class AS c
	JOIN pg_namespace AS n ON n.oid = c.relnamespace
	JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
	WHERE c.relkind IN ('r', 'p') AND ${OURS}
	ORDER BY 1`;

// Three ways to read a table under someone else's rights, and one to empty it. Policies stop
// none of them. $1 is the connector role.
const WAYS_AROUND_SQL = `
	SELECT format('%s may call %s, a SECURITY DEFINER function', $1::text, f.oid::regprocedure) AS problem
	FROM pg_proc AS f JOIN pg_namespace AS n ON n.oid = f.pronamespace
	WHERE f.prosecdef AND ${OURS} AND has_function_privilege($1, f.oid, 'EXECUTE')
	UNION ALL
	SELECT format('%s may read %s.%s, a %s', $1::text, n.nspname, c.relname,
		CASE c.relkind WHEN 'm' THEN 'materialized view' ELSE 'view that is not security_invoker' END)
	FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
	WHERE ${OURS} AND has_any_column_privilege($1, c.oid, 'SELECT')
		AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT EXISTS (
			SELECT FROM pg_options_to_table(c.reloptions)
			WHERE option_name = 'security_invoker' AND option_value::boolean)))
	UNION ALL
	SELECT format('%s may TRUNCATE %s.%s', r.name, n.nspname, c.relname)
	FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
	CROSS JOIN LATERAL (VALUES ($1::text), (pg_get_userbyid(c.relowner)::text)) AS r (name)
	WHERE c.relkind IN ('r', 'p') AND ${OURS} AND has_table_privilege(r.name, c.oid, 'TRUNCATE')
		-- The owner may keep it on tables with no company in them, such as Neon's own sample table.
		AND (r.name = $1 OR EXISTS (SELECT FROM pg_attribute AS a
			WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped))`;

interface TableRow {
	table: string;
	enabled: boolean;
	forced: boolean;
	policies: {
		everyRole: boolean;
		command: string;
		permissive: boolean;
		using: string | null;
		check: string | null;
	}[];
}

/**
 * Lists every table that row-level security doesn't fully cover and every way around it, and
 * changes nothing. An empty list means it is as strict as 0007 made it.
 */
export async function policyProblems(client: Client): Promise<string[]> {
	const problems: string[] = [];
	const { rows: tables } = await client.query<TableRow>(TABLES_SQL);
	if (!tables.length) problems.push("no table has an org_id: run the migrations");
	for (const { table, enabled, forced, policies } of tables) {
		if (!enabled) problems.push(`${table} doesn't have row-level security enabled`);
		if (!forced) problems.push(`${table} doesn't force row-level security on its owner`);
		// Postgres joins several policies with OR, so one loose policy undoes a strict one.
		const [policy, ...others] = policies;
		if (!policy || others.length) {
			problems.push(`${table} has ${policies.length} policies, expected 1`);
			continue;
		}
		if (!policy.everyRole || policy.command !== "*" || !policy.permissive) {
			problems.push(`${table}'s policy doesn't cover every role and command`);
		}
		if (policy.using !== OWN_COMPANY) problems.push(`${table} has USING ${policy.using}`);
		if (policy.check !== OWN_COMPANY) problems.push(`${table} has WITH CHECK ${policy.check}`);
	}
	const around = await client.query<{ problem: string }>(WAYS_AROUND_SQL, [CONNECTOR_ROLE]);
	return [...problems, ...around.rows.map((row) => row.problem)];
}
