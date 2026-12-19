import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity.ts";
import { storageError, toolError } from "../notes/errors.ts";
import { deleteNote, NoteId } from "../notes/store.ts";

const DeleteNoteInput = z.object({ id: NoteId });
const DeleteNoteOutput = z.object({
	deletedId: z.string().describe("The ID of the note that was deleted."),
});

export function registerDeleteNote(
	server: McpServer,
	kv: KVNamespace,
	// Called after a note is deleted, so clients can refresh their list of note resources.
	onNotesChanged: () => void,
): void {
	server.registerTool(
		"delete_note",
		{
			title: "Delete a note",
			description:
				"Permanently delete one of the signed-in user's notes by its ID. It cannot be undone. Use this only when the user asks to delete " +
				"or remove a note. If you don't know the ID, call list_notes first.",
			inputSchema: DeleteNoteInput,
			outputSchema: DeleteNoteOutput,
			annotations: {
				readOnlyHint: false,
				// Deleting removes data, so hosts should ask the user before running it.
				destructiveHint: true,
				// Deleting the same note twice leaves the same result: the note is gone.
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ id }, ctx) => {
			const owner = requireIdentity(ctx);
			let deleted: boolean;
			try {
				deleted = await deleteNote(kv, owner, id);
			} catch (error) {
				return storageError("delete the note", error);
			}
			if (!deleted) {
				return toolError(
					`No note has the ID ${id}, so nothing was deleted. Call list_notes to see the notes that exist and their IDs.`,
				);
			}
			onNotesChanged();
			return {
				content: [{ type: "text", text: `Deleted the note with ID ${id}.` }],
				structuredContent: { deletedId: id },
			};
		},
	);
}
