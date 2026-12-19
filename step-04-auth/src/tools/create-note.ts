import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity.ts";
import { storageError } from "../notes/errors.ts";
import { createNote, Note } from "../notes/store.ts";

const CreateNoteInput = z.object({
	title: z
		.string()
		.trim()
		.min(1, { error: "must not be empty: give the note a short title" })
		.max(120, {
			error: "must be 120 characters or fewer: shorten the title and put the detail in body",
		})
		.describe(
			'A short title for the note, up to 120 characters, for example "Call Ali about the March order".',
		),
	body: z
		.string()
		.trim()
		.min(1, { error: "must not be empty: put the note's text here" })
		.max(5000, {
			error: "must be 5,000 characters or fewer: shorten it or split it into several notes",
		})
		.describe("The text of the note, up to 5,000 characters."),
});

const CreateNoteOutput = z.object({ note: Note });

export function registerCreateNote(
	server: McpServer,
	kv: KVNamespace,
	// Called after a note is saved, so clients can refresh their list of note resources.
	onNotesChanged: () => void,
): void {
	server.registerTool(
		"create_note",
		{
			title: "Create a note",
			description:
				"Save a new private note, visible only to the signed-in user, with a title and text. Use this when the user asks you to note, save or remember something. " +
				"Each call adds a new note; it never changes an existing one. Returns the new note's ID.",
			inputSchema: CreateNoteInput,
			outputSchema: CreateNoteOutput,
			annotations: {
				readOnlyHint: false,
				// It only adds data and never overwrites, so it isn't destructive.
				destructiveHint: false,
				// Calling it twice saves two notes, so it isn't safe to retry blindly.
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ title, body }, ctx) => {
			const owner = requireIdentity(ctx);
			let note: Note;
			try {
				note = await createNote(kv, owner, title, body);
			} catch (error) {
				// The write may have landed even though the call failed, so a blind retry
				// could save the note twice. Check first.
				return storageError(
					"confirm the note was saved",
					error,
					"Call list_notes to see whether it was saved, and try the same call again only if it is missing.",
				);
			}
			onNotesChanged();
			return {
				content: [{ type: "text", text: `Saved the note "${note.title}" with ID ${note.id}.` }],
				structuredContent: { note },
			};
		},
	);
}
