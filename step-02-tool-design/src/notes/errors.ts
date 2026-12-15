import type { CallToolResult } from "@modelcontextprotocol/server";

// Tool errors are normal results with isError: true, never thrown exceptions.
// A thrown error reaches the model as an opaque failure; a result like this
// says what went wrong and what to do next, so the model can recover.
export function toolError(text: string): CallToolResult {
	return { isError: true, content: [{ type: "text", text }] };
}

// When KV itself fails (a network blip, a rate limit, a quota), log the details
// for us and give the model a short message it can act on, without leaking internals.
export function storageError(action: string, error: unknown, retryHint?: string): CallToolResult {
	console.error(`notes storage failed while trying to ${action}`, error);
	return toolError(
		`The notes store couldn't ${action} just now. ` +
			(retryHint ?? "Wait a moment and try the same call again."),
	);
}
