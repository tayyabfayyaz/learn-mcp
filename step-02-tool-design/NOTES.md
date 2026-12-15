# Step 02 notes: Tool Design

Live server: https://learn-mcp-step-02.learn-mcp-step-1.workers.dev/mcp
Route: Semester edition / On my own / FDE Hackathon   (keep one)
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

The step 1 demo tools are gone. The server now has four notes tools, `list_notes`, `get_note`, `create_note` and `delete_note`, and the notes are stored in Workers KV (binding `NOTES`, namespace `learn-mcp-step-02-notes`), not in the Worker's memory.

- `src/notes/store.ts`: the Zod `Note` schema and every KV read and write.
- `src/notes/errors.ts`: turns failures into `isError` results the model can act on.
- `src/tools/*.ts`: one file per tool, with its input and output schemas, its description and its annotations.
- `src/tools/bad/note-bad.ts`: a deliberately bad tool for `tool-design-comparison.md`. It is never registered.

Run these from inside `step-02-tool-design/`:

| What | Command | Notes |
|---|---|---|
| Install | `npm install` | once, and again after any change to `package.json` |
| Run locally | `npm run dev` | serves `http://localhost:<port>/mcp` with a local KV simulation |
| Typecheck | `npm run typecheck` | regenerates the binding types, then runs `tsc` |
| Test | `npm test` | 15 tests in the Workers runtime, against a local KV |
| Deploy | `npm run deploy` | publishes `learn-mcp-step-02`; Claude runs it and I approve it |

## How I check it

1. `npm run typecheck` and `npm test` both pass.
2. Locally: run `npm run dev`, open the MCP Inspector on the local `/mcp` URL, list the tools (there should be exactly four), then create, read, list and delete a note.
3. Live: connect the live URL in Claude (custom connector) and ChatGPT (custom MCP server). Then try prompts that don't name a tool, such as "Jot this down…", "What notes have I got?", "What exactly did my note about … say?" and "Get rid of that note". Check that each one calls the right tool.
4. There's no sign-in until step 4, so anyone with the URL can change the notes. I use made-up data only.
5. KV lists can lag a write by up to a minute, so after a create or delete I wait before listing again.

## My decisions

- Notes go in KV because any copy of the Worker can answer the next call. A note kept in memory would vanish.
- `list_notes` reads only key metadata (ID, title, created) and pages with a cursor, so it never loads every note's text.
- Errors are returned, not thrown, and each one says what to do next. After a failed save, `create_note` says to check `list_notes` before retrying, so a retry can't save the note twice.
- `delete_note` is marked `destructiveHint: true`, so Claude asks before deleting.

## Tool selection test

I ran five prompts without naming a tool, in Claude (`images/claude_1.png` to `claude_5.png`) and ChatGPT (`images/chatgpt_1.png` to `chatgpt_5.png`). Both apps picked the right tool every time:

| # | Prompt | Expected | Claude | ChatGPT |
|---|---|---|---|---|
| 1 | "Jot this down: call Ali on Thursday about the March order of 200 units." | `create_note` | ✅ | ✅ |
| 2 | "Remember that the Lahore warehouse closes at 6 pm on Fridays." | `create_note` | ✅ | ✅ |
| 3 | "What notes have I got so far?" | `list_notes` | ✅ | ✅ |
| 4 | "What exactly did my note about Ali's order say?" | `list_notes`, then `get_note` | ✅ | ✅ |
| 5 | "I've spoken to Ali, so get rid of that note." | `list_notes`, then `delete_note` after a confirmation | ✅ asked to confirm | ✅ asked to confirm |

What I noticed:
- Before deleting, both apps listed the notes and asked me to confirm. That's `destructiveHint: true` and the "cannot be undone" description at work. ChatGPT offered "Delete both", "Delete latest only" and "Cancel".
- Claude and ChatGPT share one KV namespace, so ChatGPT found two copies of each note, one saved from each app. It noticed the duplicates and opened both rather than guessing which was right. To keep the two apps apart, the notes need a per-user key, which arrives in step 4.
- In prompt 1, Claude first considered its own memory before choosing the notes tool. "note, save or remember" in the description is what tips the choice.
- I typed the expected result after each prompt ("It should save a new note"), which hints at the answer. Next time, I'll send only the quoted part.

## Code review

I checked the code for anything unclear or unnecessary before committing:
- I kept every file; nothing was unnecessary. `src/tools/bad/note-bad.ts` is intentionally bad and unregistered, and `test/tools-list.test.ts` stops it from shipping.
- I replaced the truncated example ID in `NoteId` ("3f2a…") with a full UUID, so the model sees the real format.
- I explained in comments why `deleteNote` reads before it deletes (KV's delete succeeds even for a missing key, so a mistyped ID would look like a success) and why a note that no longer parses counts as missing.
- I replaced the `Awaited<ReturnType<…>>` types in `list-notes.ts` and `get-note.ts` with the named `NotesPage` and `Note | null`.
- Typecheck and 15 of 15 tests pass. No redeploy was needed, because no behaviour changed.

## Practice Questions

Practice: I score 12/15 questions.

## Reflection

- What I learned: I learn to make the good errors means when error comes so make it better structured error for model to fix it estimately and How to check the agent use our mcp tools or not.
- What was hard, and how I got past it: In this step nothing is harder where I stuck.
- What I will learn next on my own: I want you learn abour best error struturing to make the error easy for model.
