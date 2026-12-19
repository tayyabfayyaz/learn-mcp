# Step 04 notes: Auth

Live server: https://learn-mcp-step-04.learn-mcp-step-1.workers.dev/mcp
Route: Semester edition / On my own / FDE Hackathon   (keep one)
Hours: in class ___ · at home ___ · total ___
Defence video: <link to your defence recording>

## What I built and how to run it

Step 04 puts the step 03 notes server behind sign-in. Claude and ChatGPT can now sign a user in when they add the connector, and every note belongs to one user in one company.

- **Better Auth on D1** (`learn-mcp-step-04-auth`) is the OAuth 2.1 authorization server, at `/api/auth`. It uses three plugins:
  - `mcp()` for OAuth and the discovery documents.
  - `cimd()` for Client ID Metadata Documents.
  - `jwt()` to sign access tokens.
- **Sign-in is email and password**, through our own `/login`, `/consent` and `/select-company` pages.
- **Companies and roles:** the organization plugin gives every user a company with a role, admin or member. On the first sign-in, a personal company is created with the user as its admin.
- **`/mcp` needs a valid token.**
  - Without one, it answers 401 with a `resource_metadata` link, which is how clients find the sign-in server.
  - With one, the server checks the token's signature, issuer, audience (`/mcp`) and expiry.
  - It then reads the user, the company (`org_id` in the token) and the user's current role from the D1 `member` table on every request. A removed user gets 403.
- **Per-user notes:** every Workers KV key is `org:<orgId>:user:<userId>:note:<noteId>`, and listing reads only the caller's own prefix. Someone else's note ID is answered as "not found".
- **`list_company_members`** is a new read-only, admin-only tool. A member gets a clear `403 Forbidden` error.

Run it from `step-04-auth`:

```
npm install
npm run typecheck
npm test          # 68 tests, including real OAuth sign-ins
npm run dev       # local Worker at http://localhost:5173/mcp
```

D1 migrations: `0001_better_auth.sql` (Better Auth's tables) and `0002_rate_limit.sql` (sign-in rate limits). Both are applied locally and to the remote auth database.

## My decisions

> Draft written with Claude. Rewrite it in your own words, and add anything you changed, refused or fixed.

- **Email and password, no social sign-in.** I chose this so the step doesn't depend on a GitHub or Google app. SSO for companies is an optional extra (instruction 9).
- **CIMD first, DCR as the fallback.** Claude identifies itself with a Client ID Metadata Document. Dynamic Client Registration stays on only for clients that don't support CIMD yet, as the 2026-07-28 spec allows.
- **Our own CIMD fetcher.** Better Auth's fetcher needs Node's DNS and HTTPS modules, which a Worker doesn't have. Ours uses `fetch`.
  - It allows HTTPS and public hosts only.
  - It refuses 301, 302, 303, 307 and 308 redirects.
  - It lets 304 through, so a cached document can be revalidated.
- **The company comes only from the verified token**, chosen when the user connects. No tool takes a company or user ID.
- **The role is looked up on every request** instead of being stored in the token, so removing or demoting someone takes effect on their next call.
- **The personal company is created when the session is created**, not when the user is created, because Better Auth makes the session first.
- **Security review fixes:**
  - Rate limiting is turned on, with counts stored in D1 so every copy of the Worker shares them. Sign-in and sign-up allow 5 a minute per IP.
  - The client IP is read from `cf-connecting-ip`, which can't be faked, instead of `x-forwarded-for`.
  - The Worker refuses to start with a missing, placeholder or short `BETTER_AUTH_SECRET`.
- **First deploy:** `cf` won't set a secret on a Worker that doesn't exist yet. I deployed with `cf deploy --secrets-file` from a temporary file, so the secret never went into a chat, and deleted the file afterwards.

## Testing in Claude and ChatGPT

> Fill this in from your own testing. These are placeholders, not results.

- claude.ai / Claude Desktop: <did sign-in work? which tools did you try, and what happened?>
- ChatGPT: <did sign-in work as a second user? could that user see the first user's notes?>
- `list_company_members` as an admin: <result>
- Screenshots: `claude.png`, `chatgpt.png`

## Tenant isolation

> Draft written with Claude. Rewrite it in your own words. This is a good candidate for the defence's tenant-isolation decision.

Notes are isolated by the key prefix, which is built only from the verified token and the membership table, never from tool input. `test/isolation.test.ts` signs up two real users. Bob can't read, delete or list Alice's note, even with its ID, and he gets the same answer as for an ID that doesn't exist. A member who calls `list_company_members` gets the 403 error.

## Practice

Practice: I score in this 13/15,

## Reflection

- What I learned: In this step-04 I learn about the auth. How to add authentication in MCP and AI app carry the auth token for next time.
- What was hard, and how I got past it: The hard is create the secret and store it.
- What I will learn next on my own: Next I want to the Better Auth in detail to learning process.
