import { z } from "zod";

// One schema for a stored note: it is the TypeScript type, the runtime check on
// what comes back from KV, and the shape the tools return.
export const Note = z.object({
	id: z.string().describe("The note's ID, used by get_note and delete_note."),
	title: z.string().describe("The note's title."),
	body: z.string().describe("The note's full text."),
	createdAt: z.string().describe("When the note was created, in ISO 8601 format (UTC)."),
});
export type Note = z.infer<typeof Note>;

// What list_notes shows for each note. It comes from KV key metadata, so listing
// never has to read every note's body.
export const NoteSummary = Note.pick({ id: true, title: true, createdAt: true });
export type NoteSummary = z.infer<typeof NoteSummary>;

// Note IDs are UUIDs. The same rule checks tool input, so a made-up ID fails early.
export const NoteId = z
	.uuid({ error: "must be a note ID from list_notes or create_note (a UUID)" })
	.describe(
		'The note\'s ID, as returned by list_notes or create_note, for example "e84b554d-02b6-4352-a359-ba45f0354811".',
	);

/** Whose notes a call works on: always taken from the verified identity, never from tool input. */
export interface NoteOwner {
	orgId: string;
	userId: string;
}

// Every key is org:<orgId>:user:<userId>:note:<noteId>. The company comes first, so all
// of one company's data sits under one prefix, and listing one user's prefix can
// never return another user's note. Building keys in this one place means no tool
// can forget the scope.
function ownerPrefix({ orgId, userId }: NoteOwner): string {
	// A ":" inside an ID would let one owner's prefix overlap another's, so refuse it.
	// Better Auth IDs never contain one; this guards against a future change.
	if (!orgId || !userId || orgId.includes(":") || userId.includes(":")) {
		throw new Error(
			"Invalid note owner: company and user IDs must be non-empty and contain no ':'.",
		);
	}
	return `org:${orgId}:user:${userId}:note:`;
}
const keyFor = (owner: NoteOwner, id: string): string => `${ownerPrefix(owner)}${id}`;

export async function createNote(
	kv: KVNamespace,
	owner: NoteOwner,
	title: string,
	body: string,
): Promise<Note> {
	const note: Note = { id: crypto.randomUUID(), title, body, createdAt: new Date().toISOString() };
	const summary: NoteSummary = { id: note.id, title: note.title, createdAt: note.createdAt };
	await kv.put(keyFor(owner, note.id), JSON.stringify(note), { metadata: summary });
	return note;
}

/** Reads one of the owner's notes. Another user's note ID simply isn't found. */
export async function getNote(kv: KVNamespace, owner: NoteOwner, id: string): Promise<Note | null> {
	const raw = await kv.get(keyFor(owner, id), "json");
	// Check what KV gave back rather than trusting it: the data may predate a schema change.
	// A note that no longer parses is treated as missing, so get_note reports it as not found.
	const parsed = Note.safeParse(raw);
	return parsed.success ? parsed.data : null;
}

/** Deletes one of the owner's notes. Returns false when the owner has no such note. */
export async function deleteNote(kv: KVNamespace, owner: NoteOwner, id: string): Promise<boolean> {
	const key = keyFor(owner, id);
	// KV's delete succeeds even for a key that doesn't exist, so check first:
	// otherwise delete_note would report success for a mistyped ID (or another user's ID).
	if ((await kv.get(key)) === null) return false;
	await kv.delete(key);
	return true;
}

/** One page of list_notes. nextCursor is null on the last page. */
export interface NotesPage {
	notes: NoteSummary[];
	nextCursor: string | null;
}

/** Lists only the owner's prefix, so other users' notes are never even read. */
export async function listNotes(
	kv: KVNamespace,
	owner: NoteOwner,
	limit: number,
	cursor: string | undefined,
): Promise<NotesPage> {
	const page = await kv.list<NoteSummary>({ prefix: ownerPrefix(owner), limit, cursor });
	const notes = page.keys.flatMap((key) => {
		const parsed = NoteSummary.safeParse(key.metadata);
		return parsed.success ? [parsed.data] : [];
	});
	return { notes, nextCursor: page.list_complete ? null : page.cursor };
}
