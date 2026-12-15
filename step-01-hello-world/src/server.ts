import { McpServer } from "@modelcontextprotocol/server";
import { registerGetTime } from "./tools/get-time.ts";
import { registerGreet } from "./tools/greet.ts";

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * The handler in index.ts calls this factory on every request, so nothing a
 * request does can leak into another one.
 */
export function createServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-01", version: "0.1.0" });
	registerGreet(server);
	registerGetTime(server);
	return server;
}
