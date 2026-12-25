# Step 06 notes: Production database tools with Neon

Live server: https://learn-mcp-step-06.learn-mcp-step-1.workers.dev/mcp   (not deployed yet)
Route: Semester edition / On my own / FDE Hackathon   (keep one)
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

> Finish this section when the server is deployed.

```
npm install
npm run typecheck
npm test                      # starts its own temporary Postgres
npm run db:migrate            # applies db/migrations/ to the dev branch
npm run db:migrate:step-06    # the same, on the step-06 branch
npm run db:check              # checks the roles and policies on dev (changes nothing)
npm run db:check:step-06      # the same, on the step-06 branch
```

## My decisions

## Which check catches which bug

Two locks keep the companies apart. Every query names its company (`org_id = $1`), and row-level security makes Postgres add the same condition to every query by itself. Either one is enough on its own, so when one breaks, the other hides it. That is why it takes more than one check.

| Check | The question it asks | Where |
| --- | --- | --- |
| Data matrix | Acting as one company, can I reach another's rows through any table or tool? | `test/data-matrix.test.ts` |
| Query check | Does every query name its company, even with the policies skipped? | `test/query-check.test.ts` |
| Policy check | Does every table with an `org_id` have exactly the policy we want, with no way around it? | `test/node/policies.test.ts`, and `npm run db:check` on a Neon branch |

I planted three bugs, one at a time, each in a throwaway copy of this folder that was deleted afterwards. These are the results of the runs:

| Planted bug | Data matrix | Query check | Policy check |
| --- | --- | --- | --- |
| 1. The policies have `WITH CHECK (true)` | **Caught**, 12 tests failed | Passed | **Caught** |
| 2. `list_orders` reads its page on its own connection, outside `forTenant` | **Caught**, 5 tests failed | Passed | Passed |
| 3. `answer_business_question` reads the first and last order dates with no `org_id` in its `WHERE` | Passed | **Caught**, 10 tests failed | Passed |

**Bug 1: `WITH CHECK (true)`.** Reading stays safe, because `USING` still hides other companies' rows, but writing doesn't: Alice's company could add rows to Bob's. The matrix tries exactly that on every table. Leaving `WITH CHECK` out completely would not have leaked, because Postgres then uses `USING` for new rows as well. The query check passes because no query changed. The policy check fails because it compares the policy's text.

**Bug 2: a query outside `forTenant`.** No company is set on that connection, so the policies hide every row. Nothing leaked. The tool just told each company that it had no orders. The matrix noticed only because it also checks that each company **does** see its own rows. A test that only looked for other companies' names would have passed. The query check passes because the query still names its company and gives the right answer when the policies are skipped.

**Bug 3: no `org_id` in the query.** The matrix can't catch this one. The query asks for every company's orders, but the policy removes the others before the tool sees them, so every answer is still right. The bug is that one lock is now missing, and the next mistake in a policy would leak. The query check runs the same tools as a superuser, who skips every policy. There, only `org_id = $1` is left, so the answer changed to include other companies' dates and the check failed. It also reads each query sent to a business table and fails if the company isn't its first parameter.

### What row-level security doesn't cover (lesson 19.10)

| Gap | What closes it |
| --- | --- |
| A "not found" that gives away another company's rows | The matrix asks for Bob's customer and product as Alice, then for names nobody has, and the two answers must match word for word |
| `SECURITY DEFINER` functions, views that aren't `security_invoker`, materialized views | The policy check fails if the connector can use one |
| `TRUNCATE`, which ignores policies | Taken away from the owner and the connector in migration 0007, and checked |
| Rows in logs and errors | Only an error's code and name are logged, and a test makes Postgres repeat a customer's details to prove they stay out |
| Roles that skip the policies | The connector has no `BYPASSRLS`. On Neon the owner does have it, so `FORCE` doesn't hold the owner there. Only the scripts on my computer sign in as the owner, and their queries name the company too |

## Practice

Practice: (1.B, 2.C, 3.A, 4.D, 5.C, 6.A, 7.D, 8.A, 9.D, 10.B, 11.A, 12.D, 13.D, 14.B, 15.C) Score: 12/15

