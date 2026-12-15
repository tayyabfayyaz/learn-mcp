# Step 01 notes

## Live server

- MCP URL: `https://learn-mcp-step-01.learn-mcp-step-1.workers.dev/mcp`
- Worker: `learn-mcp-step-01`, deployed with `cf deploy`
- Tools: `greet` (required `name`) and `get_time` (optional IANA `timezone`, UTC if left out)

## Run it locally

From this folder:

```bash
npm install     # once, and after any package.json change
npm run dev     # cf dev; prints the local URL, for example http://localhost:5173
```

The MCP endpoint is the local URL plus `/mcp`. Every other path returns 404 on purpose.

To try the tools, run `npx @modelcontextprotocol/inspector@2.19.0`, choose **Streamable HTTP**, enter the local `/mcp` URL, connect, then list and call the tools in **Tools**.

## Test it

```bash
npm run typecheck   # cf workers types && tsc (type-check only, no output files)
npm test            # Vitest in the Workers runtime
```

The tests check that:

- any path other than `/mcp` returns 404 (`test/index.test.ts`)
- 20 concurrent `greet` calls each get their own name back (`test/greet-concurrency.test.ts`)
- a fresh `McpServer` per request answers 20 overlapping calls, while one shared server fails some of them (`test/factory-isolation.test.ts`, with a slow test-only tool)

The test time limit is 30 seconds, because starting the Workers runtime can take several seconds.

## Deploy it

```bash
npx cf auth login   # once; approve in the browser
npm run typecheck
npm test            # deploy only if both pass
npm run deploy      # cf deploy
```

`cf deploy` prints the Worker's URL. Add `/mcp` to it for clients. The server has no sign-in yet (step 4 adds it), so anyone with the URL can call these two read-only tools.

## How it is built

- `src/index.ts` creates the `createMcpHandler` handler once, at module level, and sends `/mcp` to it. The handler holds no request data.
- `src/server.ts` is the factory the handler calls on every request. It builds a new `McpServer` and registers the tools, so no request shares a server with another.
- `src/tools/` has one file per tool, each with a Zod 4 input and output schema and read-only annotations.

## Practice questions
I score 11/15, in the practice snario questions

## Reflection
What you learn? I learn build the small and simple MCP server and how to deploy it on the cloudflare and test by connet it in the claude or chatgpt as a custom connetor.
what was hard and how you got past it: The hard thing is understand the code block and validate it, So I use the commits and to understand it's batter.
what you will learn next on your own: I want to learn about the CL for batter grip on it and deploy MCP perfectly.