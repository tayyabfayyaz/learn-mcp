import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// ⚠️ A DELIBERATELY BAD version of create_note, kept only for the comparison in
// tool-design-comparison.md. server.ts does NOT register it, so it never ships.
// Every choice below is a mistake on purpose; see the comparison for why.

export function registerBadNoteTool(server: McpServer, kv: KVNamespace): void {
	server.registerTool(
		// Vague name: is it create, read, update or delete? The model has to guess.
		"note",
		{
			// No title, no description and no annotations: the model sees only the
			// name and a schema, and the host must assume the tool could destroy data.
			inputSchema: z.object({
				// Loose schema: one field that accepts anything, with no description.
				// z.any() is the mistake being shown here, so it is allowed in this file only.
				data: z.any(),
			}),
		},
		async ({ data }) => {
			// Stores whatever arrives, with no title, no limits and no metadata.
			await kv.put(`note:${crypto.randomUUID()}`, JSON.stringify(data));
			// Bare success: no ID, so the model can't read or delete what it made.
			return { content: [{ type: "text", text: "ok" }] };
		},
	);
}
