# Step 03 notes: Resources and Prompts

Live server: (not deployed yet: https://learn-mcp-step-03.learn-mcp-step-1.workers.dev/mcp after the deploy)
Route: Semester edition / On my own / FDE Hackathon   (keep one)
Hours: in class ___ · at home ___ · total ___

## Prompts today, and skills over MCP

> Draft written with Claude. Rewrite it in your own words before you submit.

**What the server offers.** `summarize_notes` is a prompt with one optional argument, `tag` (one word or #hashtag, up to 40 characters). `prompts/get` does no work itself: it returns one user message that tells the model to page through `list_notes`, read each note through an attached `note://{id}` resource or `get_note`, keep only notes that mention the tag, group the summary by theme and name each note by its title, say plainly when nothing matches, and treat note text as data, not instructions. Notes have no tags yet, so a tag means a word the model looks for in the title and text.

**Why MCP prompts are rarely used today.**
- *Someone has to remember to pick them.* A prompt is user-controlled: it only runs when a person opens a slash menu, finds it and fills in its arguments. Most people just type what they want in plain words, and the model can't start a prompt on its own when it sees that a prompt would help.
- *Clients show them unevenly.* Some hosts put prompts in a slash or attach menu, some hide them, and some don't show them at all. A server can't count on a prompt being reachable, so the same job has to work through tools anyway.
- *They are a fixed, short template.* Arguments are strings only, and the result is one set of messages sent at the start of a task. They can't carry longer reference material that is read only when needed.
- Prompts are still in the 2026-07-28 spec and are not deprecated. They are simply a narrow tool that few servers reach for.

**How a skill served over MCP (step 10) differs.**

| | MCP prompt (`summarize_notes`) | Skill over MCP (step 10) |
|---|---|---|
| Who picks it | The user, from a menu, every time | The model, when a request matches the skill's description. The user (or admin) approves the skill once, before it can load |
| When it loads | Only at the moment it's picked: the whole template goes into the chat at once | Progressive: only the name and description are in context at first; the model reads `SKILL.md`, and any extra files, with `resources/read` only when the task needs them |
| What it is | A message template with string arguments | A folder (`SKILL.md` plus optional files) served as `skill://` resources, listed with `skills/list` and `skills/get` |
| Across clients | Depends on each client building a prompt menu | Uses the same Agent Skills format as skills installed locally, and its files are ordinary resources, so a client without the Skills extension can still read them, and the server's tools keep working either way |

**Why skills work better across clients.** The procedure no longer depends on a person finding a menu item that each client draws differently. The model finds the skill by its description, in any client that supports skills, and loads only what it needs, so long procedures don't fill the context. The skill also travels with the server, so every client that connects gets the same, current instructions.

## Tool, resource or prompt?

> Draft written with Claude. Rewrite it in your own words before you submit.

The rule I used: **who should decide when it runs?** If the model decides, mid-task, with arguments it picks, it's a tool. If the app or the user decides to attach data that already exists at an address, it's a resource. If a person starts a ready-made task from a menu, it's a prompt.

| Feature | It is a | Why |
|---|---|---|
| `list_notes` | Tool (read-only) | The model calls it when it needs to know what notes exist, with a `limit` and `cursor` it chooses. A "list of notes" resource would only be read if someone attached it. |
| `get_note` | Tool (read-only) | The model needs to read a note in the middle of an answer, by an ID it found with `list_notes`. It duplicates `note://{id}` on purpose: resources aren't shown in every client, so the tool keeps the same data reachable everywhere. |
| `create_note` | Tool | It changes data. Resources must never have side effects, and a prompt can't do anything by itself. |
| `delete_note` | Tool, marked `destructiveHint` | It removes data permanently, so the host should confirm it. Only a tool can carry that annotation. |
| `note://{id}` | Resource template | A note is fixed data at a stable address that a rep wants to attach to a chat on purpose (Stockroom's ask). Reading it changes nothing. The list shows the first 100 notes; the template reads any note by ID. |
| List-changed notice | Part of resources | Not a feature of its own: it tells listening clients to re-list `note://` resources after a create or delete. |
| `summarize_notes` | Prompt | A manager picks the same task again and again, sometimes with a tag. It's a template the user starts, and the model does the work with the tools and resources above. |

**What should move (or not).**
- **Keep `get_note` and `note://{id}` both.** It looks like duplication, but they have different controllers: the model uses the tool, the user attaches the resource. Removing either loses a path in some clients.
- **Don't turn `list_notes` into a resource.** The model needs to page through it with a cursor while it works, and the SDK's resource list doesn't page.
- **Move `summarize_notes` to a skill in step 10.** A skill is found by the model from its description and loads only when needed, so managers wouldn't have to find a menu item. Keep the prompt until then, since this step teaches it.
- **Future search should be a tool, not a resource.** Finding notes that mention a word needs an argument the model chooses at that moment, so a `search_notes` tool (step 8 brings search by meaning) is the right home, not a `note://search/{word}` template.
- **From step 4, scope everything to the signed-in user.** Each tool, the resource list and `resources/read` must check that the note belongs to the caller, and answer a stranger's note ID as "not found".


## Practice Questions

Practice: I score 11/15 questions.

## Reflection

- What I learned: I learn about the server offer, MCP prompt, and Tools, resources.
- What was hard, and how I got past it: The hard part of this step is check that agent use the MCP tools and resources or not.
- What I will learn next on my own: 