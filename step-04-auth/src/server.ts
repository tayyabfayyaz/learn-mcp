import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerSummarizeNotes } from "./prompts/summarize-notes.ts";
import { registerNoteResources } from "./resources/notes.ts";
import { registerCreateNote } from "./tools/create-note.ts";
import { registerDeleteNote } from "./tools/delete-note.ts";
import { registerGetNote } from "./tools/get-note.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";
import { registerListNotes } from "./tools/list-notes.ts";

export interface ServerOptions {
	/** Tells listening clients that the list of note resources has changed. */
	onNotesChanged: () => void;
}

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * The handler in index.ts calls this factory on every request, so nothing a
 * request does can leak into another one. Each notes tool works only on the
 * caller's own notes, under a key prefix built from the verified identity. The
 * notes themselves live in Workers KV (env.NOTES), never in this server or in module scope: Cloudflare runs many
 * copies of the Worker, and any of them may answer the next call.
 */
export function createServer({ onNotesChanged }: ServerOptions): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-04", version: "0.4.0" });
	registerListNotes(server, env.NOTES);
	registerGetNote(server, env.NOTES);
	registerCreateNote(server, env.NOTES, onNotesChanged);
	registerDeleteNote(server, env.NOTES, onNotesChanged);
	// Admin-only: reads the membership table in the auth database (D1).
	registerListCompanyMembers(server, env.AUTH_DB);
	registerNoteResources(server, env.NOTES);
	registerSummarizeNotes(server);
	return server;
}
