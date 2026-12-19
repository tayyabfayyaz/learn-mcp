import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity.ts";
import { storageError, toolError } from "../notes/errors.ts";
import { listNotes, NoteSummary, type NotesPage } from "../notes/store.ts";

const ListNotesInput = z.object({
	limit: z
		.number()
		.int()
		.min(1, { error: "must be at least 1" })
		.max(50, { error: "must be 50 or fewer: use nextCursor to get more notes a page at a time" })
		.default(20)
		.describe("How many notes to return, from 1 to 50. Defaults to 20."),
	cursor: z
		.string()
		.min(1)
		.max(1024)
		.optional()
		.describe(
			"The nextCursor from a previous list_notes call, to get the next page. Leave it out for the first page.",
		),
});

const ListNotesOutput = z.object({
	notes: z
		.array(NoteSummary)
		.describe("The notes on this page: ID, title and creation time, without the text."),
	nextCursor: z
		.string()
		.nullable()
		.describe("Pass this as cursor to get the next page. null when there are no more notes."),
});

export function registerListNotes(server: McpServer, kv: KVNamespace): void {
	server.registerTool(
		"list_notes",
		{
			title: "List notes",
			description:
				"List the signed-in user's own notes (other people's notes are never shown), a page at a time, with each note's ID, title and creation time. " +
				"Use this to see what notes exist or to find a note's ID. It does not return the note text: " +
				"call get_note with an ID for that.",
			inputSchema: ListNotesInput,
			outputSchema: ListNotesOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				// The list changes as notes are added, so the same call can give a different answer.
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ limit, cursor }, ctx) => {
			const owner = requireIdentity(ctx);
			let page: NotesPage;
			try {
				page = await listNotes(kv, owner, limit, cursor);
			} catch (error) {
				// KV rejects a cursor that is made up or has expired. Starting again always works.
				if (cursor) {
					console.error("list_notes cursor rejected", error);
					return toolError(
						"That cursor is not valid or has expired. Call list_notes again without a cursor to start from the first page.",
					);
				}
				return storageError("list the notes", error);
			}
			const { notes, nextCursor } = page;
			const lines = notes.map((n) => `- ${n.title} (id ${n.id}, created ${n.createdAt})`);
			let text: string;
			if (notes.length > 0) text = `${notes.length} note(s):\n${lines.join("\n")}`;
			else text = cursor ? "There are no more notes." : "There are no notes yet.";
			if (nextCursor) text += "\nMore notes exist: call list_notes again with the nextCursor.";
			return { content: [{ type: "text", text }], structuredContent: { notes, nextCursor } };
		},
	);
}
