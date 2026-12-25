import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { callTool } from "./helpers/call-tool.ts";
import { connect } from "./helpers/connect.ts";

// Only admins may list a company's members, tested through the real Worker with real
// tokens. test/sales-tools.test.ts tests that companies can't see each other's sales.
describe("list_company_members is for admins only", () => {
	it("lists the company's members for an admin", async () => {
		// connect() signs up a new user, who is the admin of their personal company.
		const admin = await connect();
		const result = await callTool(admin, "list_company_members");
		expect(result.isError).not.toBe(true);
		const { members } = result.structuredContent as {
			members: { userId: string; email: string; role: string }[];
		};
		expect(members).toEqual([
			expect.objectContaining({ userId: admin.userId, email: admin.email, role: "admin" }),
		]);
	});

	it("refuses a member with a clear 403-style error", async () => {
		const member = await connect();
		// Demote them: the role is read from D1 on every request, so this applies at once.
		await env.AUTH_DB.prepare(
			"UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?",
		)
			.bind(member.userId, member.orgId)
			.run();
		const result = await callTool(member, "list_company_members");
		expect(result.isError).toBe(true);
		expect(result.content[0]?.text).toMatch(/^403 Forbidden: .*admins only/);
		expect(result.structuredContent).toBeUndefined();
	});
});
