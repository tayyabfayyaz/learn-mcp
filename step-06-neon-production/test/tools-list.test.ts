import { expect, it } from "vite-plus/test";
import { rpc } from "./helpers/call-tool.ts";
import { connect } from "./helpers/connect.ts";

interface Tool {
	name: string;
	description: string;
	inputSchema: { properties?: Record<string, unknown> };
	annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
}

it("lists exactly the seven tools, and only create_order may write", async () => {
	const { tools } = await rpc<{ tools: Tool[] }>(await connect(), "tools/list");
	expect(tools.map((t) => t.name).sort()).toEqual([
		"answer_business_question",
		"compare_designs",
		"create_order",
		"describe_schema",
		"get_sales_summary",
		"list_company_members",
		"list_orders",
	]);
	for (const tool of tools) {
		expect(tool.annotations).toMatchObject({
			readOnlyHint: tool.name !== "create_order",
			destructiveHint: false,
			idempotentHint: tool.name !== "create_order",
		});
	}
});

it("never offers an input for SQL, a company or a user", async () => {
	const { tools } = await rpc<{ tools: Tool[] }>(await connect(), "tools/list");
	const inputs = tools.flatMap((t) => Object.keys(t.inputSchema.properties ?? {}));
	expect([...new Set(inputs)].sort()).toEqual([
		"cursor",
		"customer",
		"customerEmail",
		"from",
		"groupBy",
		"items",
		"limit",
		"offset",
		"orderDate",
		"product",
		"question",
		"to",
	]);
});
