import type { AuthInfo, ServerContext } from "@modelcontextprotocol/server";
import type { JWTPayload } from "jose";
import { z } from "zod";

/** The roles a member can have in a company. */
export const RoleSchema = z.enum(["admin", "member"]);
export type Role = z.infer<typeof RoleSchema>;

/**
 * Who is calling, resolved once per request from the verified token and the
 * membership table. Tools read this; they never take a user or company as input.
 */
export interface Identity {
	/** The signed-in user (the token's `sub`). */
	userId: string;
	/** The company the user chose when they connected (the token's `org_id`). */
	orgId: string;
	/** The user's role in that company right now, read from D1 on this request. */
	role: Role;
}

/** The claims we rely on, after requireMcpAuth has checked signature, issuer, audience and expiry. */
const TokenClaimsSchema = z.object({
	sub: z.string().min(1),
	org_id: z.string().min(1),
});

/**
 * Turns verified token claims into an Identity, or returns null.
 *
 * The role is looked up in the member table on every request instead of being
 * copied into the token, so removing or demoting someone takes effect on their
 * very next call, not when their token expires.
 */
export async function resolveIdentity(
	claims: JWTPayload,
	db: D1Database,
): Promise<Identity | null> {
	const parsed = TokenClaimsSchema.safeParse(claims);
	if (!parsed.success) return null;
	const { sub: userId, org_id: orgId } = parsed.data;

	const row = await db
		.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
		.bind(userId, orgId)
		.first<{ role: string }>();
	// No row: the user was removed from the company since they connected.
	if (!row) return null;
	// Better Auth also knows an "owner" role; we treat anything we don't use as a plain member.
	const role = RoleSchema.safeParse(row.role);
	return { userId, orgId, role: role.success ? role.data : "member" };
}

/** Builds the AuthInfo the MCP handler passes, unchanged, to every tool handler. */
export function toAuthInfo(
	token: string,
	claims: JWTPayload,
	resource: string,
	identity: Identity,
): AuthInfo {
	return {
		token,
		clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
		scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
		...(typeof claims.exp === "number" && { expiresAt: claims.exp }),
		resource: new URL(resource),
		extra: { identity },
	};
}

/**
 * Reads the caller's Identity inside a tool, resource or prompt handler:
 *
 *   server.registerTool("...", {...}, async (args, ctx) => {
 *     const { userId, orgId, role } = requireIdentity(ctx);
 *   });
 *
 * It throws if the request somehow reached a handler without a verified
 * identity, so a handler can never fall back to "no user" by mistake.
 */
export function requireIdentity(ctx: Pick<ServerContext, "http">): Identity {
	const identity = ctx.http?.authInfo?.extra?.identity as Identity | undefined;
	if (!identity) {
		throw new Error("No signed-in user on this request. /mcp must be called with a valid token.");
	}
	return identity;
}
