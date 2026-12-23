import { expect, it } from "vite-plus/test";
import { rpc } from "./helpers/call-tool.ts";
import { connect } from "./helpers/connect.ts";

interface Tool {
	name: string;
	description: string;
	inputSchema: { properties?: Record<string, unknown> };
	annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

it("lists exactly the four tools, all read-only", async () => {
	const { tools } = await rpc<{ tools: Tool[] }>(await connect(), "tools/list");
	expect(tools.map((t) => t.name).sort()).toEqual([
		"answer_business_question",
		"compare_designs",
		"describe_schema",
		"list_company_members",
	]);
	for (const tool of tools) {
		expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
	}
});

it("never offers an input for SQL, a company or a user", async () => {
	const { tools } = await rpc<{ tools: Tool[] }>(await connect(), "tools/list");
	const inputs = tools.flatMap((t) => Object.keys(t.inputSchema.properties ?? {}));
	expect([...new Set(inputs)].sort()).toEqual(["from", "limit", "offset", "question", "to"]);
});
