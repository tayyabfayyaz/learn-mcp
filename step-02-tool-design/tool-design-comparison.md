# Tool design: a bad `note` tool against the good `create_note`

The bad tool is in `src/tools/bad/note-bad.ts`. `src/server.ts` doesn't register it, and `test/tools-list.test.ts` fails if it ever ships. The good tool is `src/tools/create-note.ts`.

## What the model actually sees

Before it calls a tool, the model reads only what the server sends in `tools/list`. This is that list for the two tools (output schemas left out):

```json
{
	"name": "note",
	"inputSchema": {
		"type": "object",
		"properties": { "data": {} },
		"required": ["data"]
	}
}
```

```json
{
	"name": "create_note",
	"title": "Create a note",
	"description": "Save a new note with a title and text. Use this when the user asks you to note, save or remember something. Each call adds a new note; it never changes an existing one. Returns the new note's ID.",
	"inputSchema": {
		"type": "object",
		"properties": {
			"title": {
				"type": "string",
				"minLength": 1,
				"maxLength": 120,
				"description": "A short title for the note, up to 120 characters, for example \"Call Ali about the March order\"."
			},
			"body": {
				"type": "string",
				"minLength": 1,
				"maxLength": 5000,
				"description": "The text of the note, up to 5,000 characters."
			}
		},
		"required": ["title", "body"]
	},
	"annotations": {
		"readOnlyHint": false,
		"destructiveHint": false,
		"idempotentHint": false,
		"openWorldHint": false
	}
}
```

## Side by side

|              | Bad `note`                             | Good `create_note`                                                                 | Why it matters for tool choice                                                                                                                                              |
| ------------ | -------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name         | `note`: a noun with no verb            | `create_note`: a verb and an object                                                | `note` could mean create, read, update or delete. The model may pick it to _read_ a note, or skip it when the user says "save this".                                        |
| Description  | none                                   | says what it does, when to use it, what it doesn't do and what it returns          | The description is the only guidance the model gets when it chooses a tool. Phrases like "note, save or remember" match how users talk.                                     |
| Input schema | one `data` field that accepts anything | `title` and `body`, both required, with lengths and descriptions                   | With `data: {}` the model has to invent a shape: a string one time, `{ "text": … }` the next. The tool then accepts all of them, so bad data gets stored without any error. |
| Validation   | none, so anything is stored            | Zod rejects an empty or oversized title with a message that says how to fix it     | A clear error lets the model fix the call and retry. A silent accept means you find the bad data much later.                                                                |
| Annotations  | none                                   | `readOnlyHint: false`, `destructiveHint: false`                                    | With no hints, a host has to assume the tool could destroy data, so it asks for confirmation more often or treats the tool as risky.                                        |
| Result       | `"ok"`                                 | the new note's ID and title in the text, and the whole note in `structuredContent` | After `"ok"` the model can't read, quote or delete what it just made. With the ID, the next call (`get_note`, `delete_note`) works first time.                              |
| Retry safety | unknown                                | `idempotentHint: false` says a repeat adds a second note                           | Hosts and models know not to retry blindly.                                                                                                                                 |

## Why the good version gets called correctly more often

1. **It gets picked for the right requests.** The model matches the user's words against tool names and descriptions. "Save a note to call Ali" matches `create_note` and its description almost word for word. `note` gives the model nothing to match on, and nothing that rules it out for reading.
2. **The arguments come out right first time.** Named, described and bounded fields tell the model exactly what to send. An open `data` field leaves the shape to chance.
3. **Mistakes can be fixed.** A wrong call gets a specific error, so the model retries with a fix. The bad tool accepts anything, so its mistakes never surface.
4. **The next step works.** Returning the ID lets the model chain into `get_note` or `delete_note`. A bare `"ok"` ends the trail.
5. **The host can act safely.** Annotations let Claude and ChatGPT decide when to ask the user first. Without them, the host has to fall back on caution.

## Try it yourself (optional)

To see the difference in a client, add `registerBadNoteTool(server, env.NOTES);` to `src/server.ts` temporarily, run `npm run dev` and connect the MCP Inspector. Compare the two tools in the tool list, then ask a model to "save a note to call Ali tomorrow" and to "show me my notes". Remove the line again before you deploy: `test/tools-list.test.ts` fails while it's there.
