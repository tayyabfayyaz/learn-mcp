import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// Created once, when the Worker starts. The handler holds no request data:
// for every request it calls the factory to build a fresh McpServer.
// Never keep anything about a request in module scope (book lesson 17.4).
const mcpHandler = createMcpHandler(
	() =>
		createServer({
			// The handler's notify controls publish to its in-memory event bus. Only
			// subscriptions/listen streams open on this same handler, in this same copy of
			// the Worker, hear it. Clients connected elsewhere refresh when they next list.
			onNotesChanged: () => mcpHandler.notify.resourcesChanged(),
		}),
	{ route: "/mcp" },
);

export default {
	fetch(request, env, ctx): Promise<Response> | Response {
		const { pathname } = new URL(request.url);
		if (pathname === "/mcp") {
			return mcpHandler(request, env, ctx);
		}
		return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
	},
} satisfies ExportedHandler;
