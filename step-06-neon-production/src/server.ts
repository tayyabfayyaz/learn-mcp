import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createForTenant, type ForTenant } from "./db/client.ts";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question.ts";
import { registerCompareDesigns } from "./tools/compare-designs.ts";
import { registerCreateOrder } from "./tools/create-order.ts";
import { registerDescribeSchema } from "./tools/describe-schema.ts";
import { registerGetSalesSummary } from "./tools/get-sales-summary.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";
import { registerListOrders } from "./tools/list-orders.ts";

/**
 * The tools for sales data, in Neon. They get forTenant and not the connection string, so every
 * query they run is inside a transaction for the caller's company.
 */
export function registerSalesTools(server: McpServer, forTenant: ForTenant): void {
	registerDescribeSchema(server, forTenant);
	registerAnswerBusinessQuestion(server, forTenant);
	registerListOrders(server, forTenant);
	registerGetSalesSummary(server, forTenant);
	registerCompareDesigns(server, forTenant);
	registerCreateOrder(server, forTenant);
}

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * The handler in index.ts calls this factory on every request, so nothing a
 * request does can leak into another one. Each tool reads the caller's company from
 * the verified identity, never from an argument, and opens its own connection.
 */
export function createServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-06", version: "0.6.0" });
	registerSalesTools(server, createForTenant(env.HYPERDRIVE.connectionString));
	// Admin-only: reads the membership table in the auth database (D1).
	registerListCompanyMembers(server, env.AUTH_DB);
	return server;
}
