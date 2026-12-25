import type { CallToolResult } from "@modelcontextprotocol/server";

// Tool errors are normal results with isError: true, never thrown exceptions.
// A thrown error reaches the model as an opaque failure; a result like this
// says what went wrong and what to do next, so the model can recover.
export function toolError(text: string): CallToolResult {
	return { isError: true, content: [{ type: "text", text }] };
}

/**
 * Logs what kind of failure it was. A Postgres error can carry row values in `detail` and
 * `message`, so only its code and name are logged.
 */
export function logDatabaseError(tool: string, error: unknown): void {
	const { code, name } = (error ?? {}) as { code?: string; name?: string };
	console.error("sales database query failed", { tool, code: code ?? "none", name });
}

/**
 * For tools that only read, when Neon fails (asleep for too long, a dropped connection, a
 * query over its time limit): a short message that the model can act on.
 */
export function databaseError(tool: string, error: unknown): CallToolResult {
	logDatabaseError(tool, error);
	return toolError(
		"The sales database couldn't answer just now. Wait a moment and try the same call again.",
	);
}
