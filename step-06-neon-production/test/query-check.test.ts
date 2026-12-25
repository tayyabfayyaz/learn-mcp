import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { callDirectly } from "./helpers/direct-call.ts";
import { addCompany, callsFor, READ_CALLS, removeCompanies } from "./helpers/two-companies.ts";

// The query check: does each query name its company, or does it lean on row-level security?
// The data matrix can't tell, because the policies hide what a careless query would show. So
// here the same tools run as a superuser, who skips every policy. Only org_id = $1 is left to
// keep the companies apart, and the answer must not change.
const ALICE = "query_check_alicorn";
const BOB = "query_check_bobcat";
const WITH_POLICIES = env.HYPERDRIVE.connectionString;
const WITHOUT_POLICIES = env.TEST_ADMIN_URL;
let admin: Client;

beforeAll(async () => {
	admin = new Client({ connectionString: WITHOUT_POLICIES });
	admin.on("error", () => {});
	await admin.connect();
	await addCompany(admin, { orgId: ALICE, mark: "Alicorn", prices: [1234567, 2345678] });
	await addCompany(admin, { orgId: BOB, mark: "Bobcat", prices: [7654321, 8765432] });
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
	await removeCompanies(admin, [ALICE, BOB]);
	await admin.end();
});

const BUSINESS_TABLE =
	/\b(FROM|JOIN|INTO|UPDATE)\s+(customers|categories|products|orders|order_items|staging\.)/i;
const NAMES_COMPANY = /org_id = \$1|\(org_id[^)]*\)\s*VALUES \(\$1/;

describe("without row-level security, every query still keeps to its company", () => {
	it("really does skip the policies", async () => {
		const { rows } = await admin.query("SELECT DISTINCT org_id FROM orders");
		expect(rows.length).toBeGreaterThan(2);
	});

	it.each([...READ_CALLS, ...callsFor("Bobcat")])("%s %j", async (name, args) => {
		const expected = await callDirectly(WITH_POLICIES, ALICE, name, args);
		const query = vi.spyOn(Client.prototype, "query");
		expect(await callDirectly(WITHOUT_POLICIES, ALICE, name, args)).toEqual(expected);

		const sent = query.mock.calls as unknown as [sql: string, params?: unknown[]][];
		// The company is set once, from the token, and only for the transaction.
		expect(sent.filter(([sql]) => /set_config|app\.tenant_id/.test(sql))).toEqual([
			["SELECT set_config('app.tenant_id', $1, true)", [ALICE]],
		]);
		// Each query on a business table names the company, and takes it as a parameter.
		const business = sent.filter(([sql]) => BUSINESS_TABLE.test(sql));
		expect(business.length).toBeGreaterThan(0);
		for (const [sql, params] of business) {
			expect(sql).toMatch(NAMES_COMPANY);
			expect(params?.[0]).toBe(ALICE);
		}
	});

	it("create_order writes to, and numbers, only its own company", async () => {
		const args = callsFor("Alicorn")[2]?.[1] ?? {};
		const query = vi.spyOn(Client.prototype, "query");
		const saved = await callDirectly(WITHOUT_POLICIES, ALICE, "create_order", args);
		// The demo company is already at SO-1118, so any other number means its orders were read.
		expect(saved.structuredContent).toMatchObject({ orderNo: "SO-1001", total: 2345678 });
		for (const [sql, params] of query.mock.calls as unknown as [string, unknown[]?][]) {
			if (!BUSINESS_TABLE.test(sql)) continue;
			expect(sql).toMatch(NAMES_COMPANY);
			expect(params?.[0]).toBe(ALICE);
		}
	});
});
