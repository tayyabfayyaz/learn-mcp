import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question.ts";
import { registerCompareDesigns } from "./tools/compare-designs.ts";
import { registerDescribeSchema } from "./tools/describe-schema.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * The handler in index.ts calls this factory on every request, so nothing a
 * request does can leak into another one. Each tool reads the caller's company from
 * the verified identity, never from an argument, and opens its own connection.
 */
export function createServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-05", version: "0.5.0" });
	// Sales data, in Neon.
	registerDescribeSchema(server, env.DATABASE_URL);
	registerAnswerBusinessQuestion(server, env.DATABASE_URL);
	registerCompareDesigns(server, env.DATABASE_URL);
	// Admin-only: reads the membership table in the auth database (D1).
	registerListCompanyMembers(server, env.AUTH_DB);
	return server;
}
