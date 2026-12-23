import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity.ts";
import { withReadOnlyDatabase } from "../db/client.ts";
import { databaseError } from "./errors.ts";

/** The only tables this tool describes. The rest of the database stays out of view. */
const TABLES = ["customers", "categories", "products", "orders", "order_items"];

const DescribeSchemaOutput = z.object({
	tables: z.array(
		z.object({
			name: z.string(),
			description: z.string(),
			rows: z.number().int().describe("How many rows the signed-in user's company has."),
			columns: z.array(
				z.object({
					name: z.string(),
					type: z.string(),
					required: z.boolean().describe("true when the column can't be empty."),
					note: z.string().optional(),
				}),
			),
			primaryKey: z.array(z.string()).describe("The columns that identify one row."),
			uniqueKeys: z.array(z.array(z.string())).describe("Other columns that can't repeat."),
			foreignKeys: z.array(
				z.object({
					columns: z.array(z.string()),
					references: z.object({ table: z.string(), columns: z.array(z.string()) }),
				}),
			),
		}),
	),
});
type Table = z.infer<typeof DescribeSchemaOutput>["tables"][number];

// Read from Postgres itself, so the answer always matches the real tables.
const COLUMNS_SQL = `
	SELECT t.relname AS "table", obj_description(t.oid, 'pg_class') AS table_note,
		a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
		a.attnotnull AS required, col_description(t.oid, a.attnum) AS note
	FROM pg_class AS t
	JOIN pg_attribute AS a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
	WHERE t.relnamespace = 'public'::regnamespace AND t.relname = ANY ($1)
	ORDER BY t.relname, a.attnum`;

const KEYS_SQL = `
	SELECT t.relname AS "table", k.contype AS kind, target.relname AS target,
		ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY AS c (num, position)
			JOIN pg_attribute AS a ON a.attrelid = k.conrelid AND a.attnum = c.num
			ORDER BY c.position) AS columns,
		ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY AS c (num, position)
			JOIN pg_attribute AS a ON a.attrelid = k.confrelid AND a.attnum = c.num
			ORDER BY c.position) AS target_columns
	FROM pg_constraint AS k
	JOIN pg_class AS t ON t.oid = k.conrelid
	LEFT JOIN pg_class AS target ON target.oid = k.confrelid
	WHERE t.relnamespace = 'public'::regnamespace AND t.relname = ANY ($1)
		AND k.contype IN ('p', 'u', 'f')
	ORDER BY t.relname, k.conname`;

const COUNTS_SQL = `
	SELECT 'customers' AS "table", count(*)::int AS rows FROM customers WHERE org_id = $1
	UNION ALL SELECT 'categories', count(*)::int FROM categories WHERE org_id = $1
	UNION ALL SELECT 'products', count(*)::int FROM products WHERE org_id = $1
	UNION ALL SELECT 'orders', count(*)::int FROM orders WHERE org_id = $1
	UNION ALL SELECT 'order_items', count(*)::int FROM order_items WHERE org_id = $1`;

interface ColumnRow {
	table: string;
	table_note: string | null;
	name: string;
	type: string;
	required: boolean;
	note: string | null;
}
interface KeyRow {
	table: string;
	kind: "p" | "u" | "f";
	target: string | null;
	columns: string[];
	target_columns: string[];
}

/** Describes the sales tables, and counts only the caller's own rows in them. */
export function registerDescribeSchema(server: McpServer, databaseUrl: string): void {
	server.registerTool(
		"describe_schema",
		{
			title: "Describe the sales database",
			description:
				"Describe how the signed-in user's sales database is organised: its tables, columns, primary keys, unique " +
				"keys and foreign keys, and how many rows the user's own company has in each table. Use it when the user " +
				"asks what data there is, how the tables connect, or why the database is designed this way. It returns the " +
				"design, not the data: for figures such as revenue or best customers, use answer_business_question.",
			inputSchema: z.object({}),
			outputSchema: DescribeSchemaOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async (_args, ctx) => {
			const { orgId } = requireIdentity(ctx);
			try {
				const { columns, keys, counts } = await withReadOnlyDatabase(databaseUrl, async (db) => ({
					columns: (await db.query<ColumnRow>(COLUMNS_SQL, [TABLES])).rows,
					keys: (await db.query<KeyRow>(KEYS_SQL, [TABLES])).rows,
					counts: (await db.query<{ table: string; rows: number }>(COUNTS_SQL, [orgId])).rows,
				}));

				const tables: Table[] = TABLES.map((name) => {
					const own = columns.filter((c) => c.table === name);
					const ownKeys = keys.filter((k) => k.table === name);
					return {
						name,
						description: own[0]?.table_note ?? "",
						rows: counts.find((c) => c.table === name)?.rows ?? 0,
						columns: own.map((c) => ({
							name: c.name,
							type: c.type,
							required: c.required,
							...(c.note && { note: c.note }),
						})),
						primaryKey: ownKeys.find((k) => k.kind === "p")?.columns ?? [],
						uniqueKeys: ownKeys.filter((k) => k.kind === "u").map((k) => k.columns),
						foreignKeys: ownKeys.flatMap((k) =>
							k.kind === "f" && k.target
								? [
										{
											columns: k.columns,
											references: { table: k.target, columns: k.target_columns },
										},
									]
								: [],
						),
					};
				});

				const text = tables
					.map((t) => {
						const links = t.foreignKeys.map(
							(k) =>
								`  (${k.columns.join(", ")}) points to ${k.references.table} (${k.references.columns.join(", ")})`,
						);
						return [
							`${t.name}, ${t.rows} rows. ${t.description}`,
							`  columns: ${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")}`,
							`  primary key: (${t.primaryKey.join(", ")})`,
							...t.uniqueKeys.map((k) => `  unique: (${k.join(", ")})`),
							...links,
						].join("\n");
					})
					.join("\n");
				return {
					content: [
						{
							type: "text",
							text: `${text}\norg_id is the company. It is in every key, so rows of two companies can't be linked.`,
						},
					],
					structuredContent: { tables },
				};
			} catch (error) {
				return databaseError("describe_schema", error);
			}
		},
	);
}
