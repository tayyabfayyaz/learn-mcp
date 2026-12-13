# Step 00: Readiness Check Notes

## Tool versions

Checked on 2026-12-13.

| Tool | Version |
| --- | --- |
| Node.js | v24.22.3 (upgraded from v22.19.0) |
| npm | 11.17.0 |
| git | 2.51.0.windows.1 |
| cf | Not installed yet, because no step has a `package.json`. Each step's `npm install` adds it as a dev dependency, starting at Step 01. |

## Results

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Passed | Read about the Github desktop |
| 2. The terminal | Passed | why use the terminal |
| 3. Reading TypeScript | Passed | Typescript result |
| 4. HTTP, JSON and APIs | Passed | await |
| 5. SQL basics | Passed | SQL code structure |
| 6. Keeping secrets safe | Passed | keep the keys secret |
| 7. Working with Claude in a Claude project | Passed | how to work in claude |


## Git and Github


## The Terminal
I do the steps in window powershel and echo not print any thing because the echo is just on the single terminal where paste other two cammands and not globally.


## Reading Typescript
*Question 1*
What does checkStock({ sku: "A-1", quantity: 2.5 }, url) return, and why?

*Answer* 
sku="A-1" is string and passed
quantity=2.5 is number: passed, int: not passed because it's not a whole number, and positive is passed.
so, The *quantity 2.5 is faild*. Therefor *parsed.success is false*, and the function returns early without making an API request.

*Question 2*
Why is there an await before fetch?

*Answer*
fetch() is async and return promise.
The wait is pause the execution of checkstock function until unless fetch() fetch the api or data.

*Question 3*
What does it return if the stock service answers 404?

*Answer*
An HTTP 404 response makes res.ok equal to false, triggering this condition.


## HTTP, JSON, and API
The *HTTP status is shows OK: 200* means its work correctly and the *content-type = application/json; charset=utf-8* and *defaul_branch = main*. 
But if the repo not exist so the *HTTP1.1 shows 404 Not Found* the *content-type = application/json; charset=utf-8* and *defaul_branch is not shows* because JSON not fetch

## SQL Basics
the row Karachi food 500, where the order remove 12 and before the grouped. he Lahore Traders has zero order. So Karachi Foods one order 300 and second 200 and total 500 of Karachi foods.

## Keeping Secrets Safe
A worker reads NEON_URL locally from .dev.vars file, in production use the Wrangler CLI to store NEON_URL as a secret.
If I pushed my real key on public repo so I first rotate it, make a new key and then revoke it.

