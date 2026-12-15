import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// One Zod schema per shape: it gives the TypeScript type, the runtime check
// and the JSON Schema that clients see in tools/list.
const GreetInput = z.object({
	name: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.describe('The name of the person to greet, for example "Ayesha".'),
});

const GreetOutput = z.object({
	greeting: z.string().describe("The greeting text."),
});

export function registerGreet(server: McpServer): void {
	server.registerTool(
		"greet",
		{
			title: "Greet someone",
			description:
				"Say hello to a person by name. Use this when the user asks you to greet or welcome someone. " +
				"Do not use it to tell the time; use get_time for that.",
			inputSchema: GreetInput,
			outputSchema: GreetOutput,
			// Reads nothing and changes nothing, so clients can call it without a confirmation.
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ name }) => {
			const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
			return {
				content: [{ type: "text", text: greeting }],
				structuredContent: { greeting },
			};
		},
	);
}
