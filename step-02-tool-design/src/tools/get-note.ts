import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { storageError, toolError } from "../notes/errors.ts";
import { getNote, Note, NoteId } from "../notes/store.ts";

const GetNoteInput = z.object({ id: NoteId });
const GetNoteOutput = z.object({ note: Note });

export function registerGetNote(server: McpServer, kv: KVNamespace): void {
	server.registerTool(
		"get_note",
		{
			title: "Read a note",
			description:
				"Read one note in full (title, text and creation time) by its ID. " +
				"If you don't know the ID, call list_notes first to find it.",
			inputSchema: GetNoteInput,
			outputSchema: GetNoteOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ id }) => {
			let note: Note | null;
			try {
				note = await getNote(kv, id);
			} catch (error) {
				return storageError("read the note", error);
			}
			if (!note) {
				// A recoverable error: it tells the model how to find a valid ID.
				return toolError(
					`No note has the ID ${id}. Call list_notes to see the notes that exist and their IDs.`,
				);
			}
			return {
				content: [{ type: "text", text: `${note.title}\n\n${note.body}` }],
				structuredContent: { note },
			};
		},
	);
}
