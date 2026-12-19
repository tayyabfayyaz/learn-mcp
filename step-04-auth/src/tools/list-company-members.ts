import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity, RoleSchema } from "../auth/identity.ts";
import { toolError } from "../notes/errors.ts";

const ListCompanyMembersInput = z.object({
	limit: z
		.number()
		.int()
		.min(1, { error: "must be at least 1" })
		.max(100, {
			error: "must be 100 or fewer: use nextOffset to get more members a page at a time",
		})
		.default(50)
		.describe("How many members to return, from 1 to 100. Defaults to 50."),
	offset: z
		.number()
		.int()
		.min(0, { error: "must be 0 or more" })
		.max(100_000)
		.default(0)
		.describe(
			"The nextOffset from a previous call, to get the next page. Leave it out for the first page.",
		),
});

const Member = z.object({
	userId: z.string().describe("The member's user ID."),
	name: z.string().describe("The member's name."),
	email: z.string().describe("The member's email address."),
	role: RoleSchema.describe("The member's role in this company: admin or member."),
	joinedAt: z.string().describe("When they joined the company, in ISO 8601 format (UTC)."),
});

const ListCompanyMembersOutput = z.object({
	members: z.array(Member).describe("The company's members on this page, oldest first."),
	nextOffset: z
		.number()
		.nullable()
		.describe("Pass this as offset to get the next page. null when there are no more members."),
});

interface MemberRow {
	userId: string;
	name: string;
	email: string;
	role: string;
	createdAt: string | number;
}

/**
 * An admin-only tool: lists the people in the caller's company and their roles.
 *
 * The company comes from the verified identity, never from an argument, so an
 * admin of one company can't list another company's members. The role check runs
 * on every call against the role read from D1 on this request, so a demoted admin
 * loses access on their very next call.
 */
export function registerListCompanyMembers(server: McpServer, db: D1Database): void {
	server.registerTool(
		"list_company_members",
		{
			title: "List company members",
			description:
				"List the people in the signed-in user's company, with each person's name, email, role (admin or member) " +
				"and when they joined. Only company admins may use it; for anyone else it returns a 403 Forbidden error, " +
				"so don't retry it for a member. Pages through large companies with offset and nextOffset.",
			inputSchema: ListCompanyMembersInput,
			outputSchema: ListCompanyMembersOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ limit, offset }, ctx) => {
			const { orgId, role } = requireIdentity(ctx);
			if (role !== "admin") {
				// A clear, final refusal: it names the rule and what the user can do instead,
				// and it tells the model not to keep retrying.
				return toolError(
					"403 Forbidden: list_company_members is for company admins only, and your role in this company is member. " +
						"Don't retry this call. Ask one of your company's admins to look up the members, or to make you an admin.",
				);
			}

			let rows: MemberRow[];
			try {
				// Fetch one extra row to know whether another page exists.
				const result = await db
					.prepare(
						`SELECT u.id AS userId, u.name AS name, u.email AS email, m.role AS role, m.createdAt AS createdAt
						 FROM member m JOIN "user" u ON u.id = m.userId
						 WHERE m.organizationId = ?
						 ORDER BY m.createdAt, m.id
						 LIMIT ? OFFSET ?`,
					)
					.bind(orgId, limit + 1, offset)
					.all<MemberRow>();
				rows = result.results;
			} catch (error) {
				console.error("list_company_members query failed", error);
				return toolError(
					"The member list couldn't be read just now. Wait a moment and try the same call again.",
				);
			}

			const members = rows.slice(0, limit).map((row) => ({
				userId: row.userId,
				name: row.name,
				email: row.email,
				// Better Auth's "owner" role (unused here) is reported as a plain member, as in identity.ts.
				role: RoleSchema.safeParse(row.role).data ?? "member",
				// D1 may hand back a date as text or as a number of milliseconds.
				joinedAt: new Date(row.createdAt).toISOString(),
			}));
			const nextOffset = rows.length > limit ? offset + limit : null;

			const lines = members.map((m) => `- ${m.name} <${m.email}>, ${m.role}, joined ${m.joinedAt}`);
			let text = members.length
				? `${members.length} member(s):\n${lines.join("\n")}`
				: "There are no more members.";
			if (nextOffset !== null)
				text += `\nMore members exist: call again with offset ${nextOffset}.`;
			return { content: [{ type: "text", text }], structuredContent: { members, nextOffset } };
		},
	);
}
