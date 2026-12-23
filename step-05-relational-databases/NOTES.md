# Step 05 notes: Relational databases and normal forms

Live server: https://learn-mcp-step-05.learn-mcp-step-1.workers.dev/mcp   (not deployed yet)
Route: Semester edition / On my own / FDE Hackathon   (keep one)
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

> Finish this section when the tools are built and the server is deployed.

```
npm install
npm run typecheck
npm test                                    # starts its own temporary Postgres
npm run db:migrate                          # applies db/migrations/ to the dev branch
npm run db:migrate:step-05                  # the same, on the step-05 branch
npm run db:status                           # what has run on dev (changes nothing)
npm run db:seed -- <my company id>          # copies the sample sales into my company, on dev
npm run db:seed:step-05 -- <my company id>  # the same, on the step-05 branch
```

## From one flat table to 1NF, 2NF and 3NF


The start is `staging.flat_sales` (migration 0001): the client's spreadsheet, with 226 rows from 118 orders. The company (`org_id`) is in every key below. It keeps companies apart, so the forms are easier to follow if you read each key without it.

### 1NF: one value in each cell

**Rule.** Every cell holds one value, with no lists or repeating groups.

**What breaks it.** `product_name`, `category`, `unit_price` and `quantity`. Four orders (`SO-1015`, `SO-1048`, `SO-1082`, `SO-1104`) keep lists in them:

| order_no | product_name | unit_price | quantity |
| --- | --- | --- | --- |
| SO-1082 | Instant Coffee 200g; Whiteboard Markers, Pack of 4; A4 Paper Ream 80gsm | 2350.00; 680.00; 1550.00 | 4; 10; 14 |

**The fix** (`0002_first_normal_form.sql`). `staging.sales_1nf` has one row per product on an order, so 226 rows become 232:

| order_no | line_no | product_name | unit_price | quantity |
| --- | --- | --- | --- | --- |
| SO-1082 | 1 | Instant Coffee 200g | 2350.00 | 4 |
| SO-1082 | 2 | Whiteboard Markers, Pack of 4 | 680.00 | 10 |
| SO-1082 | 3 | A4 Paper Ream 80gsm | 1550.00 | 14 |

Prices and quantities are now numbers, so Postgres can add them up. The key is (`order_no`, `product_name`).

### 2NF: every fact depends on the whole key

**Rule.** 1NF, and no column depends on only part of the key.

**What breaks it.** The key has two parts, and some columns need only one of them:

| Column | Depends on | Whole key? |
| --- | --- | --- |
| `order_date`, `customer_name`, `customer_email`, `customer_city` | `order_no` | No |
| `category` | `product_name` | No |
| `unit_price`, `quantity` | `order_no` and `product_name` | Yes |

**The fix** (`0003_second_normal_form.sql`). One table for each part of the key, and one for the facts that need both: `staging.orders_2nf`, `staging.products_2nf` and `staging.order_items_2nf`. The products table also gets a new fact, `price`: today's catalog price, taken from the newest sale.

### 3NF: no fact depends on another fact

**Rule.** 2NF, and no column depends on a column that isn't a key.

**What breaks it.** `customer_name` and `customer_city` in `staging.orders_2nf`. An order tells you which customer it is for (`customer_email`), and the customer tells you the name and the city. The city was therefore repeated on every order, and Mehran Traders had two of them.

**The fix** (`0004_third_normal_form.sql`). `customers` gets its own table, and an order only points to a customer. Where the copies disagreed, the newest order won, so Mehran Traders is in Lahore. With a real client, I would ask them.

`category` did not break 3NF, because it depends directly on the product. It still gets a table, so a name is typed once and a category can exist before it has products.

### The copy we keep on purpose: `order_items.unit_price`

`products.price` is today's price. `order_items.unit_price` is what the customer paid. They start out equal, so this looks like a copy, but they are two different facts: one changes, and the other must never change.

Black Tea 1kg shows why. It sold for 1,980 until June 2026 and for 2,150 from July. If sales read today's price, the year's revenue would be 1,958,800 instead of the true 1,935,040, and it would change again with every price rise.

### What the final design fixes

| Problem in the flat table | Now |
| --- | --- |
| **Update:** Mehran Traders had two cities | The city is in one row of `customers` |
| **Insert:** a new product needed an order | A product can be added on its own |
| **Delete:** cancelling an order erased the customer and a product | Only the order and its lines go |

The migration stops and undoes itself if the lines or the revenue don't match the spreadsheet: 232 lines, Rs 1,935,040.

## ER diagram

```mermaid
erDiagram
    customers ||--o{ orders : places
    categories ||--o{ products : groups
    orders ||--o{ order_items : contains
    products ||--o{ order_items : "is sold in"

    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "unique per company"
        text city
    }
    categories {
        text org_id PK
        bigint category_id PK
        text name "unique per company"
    }
    products {
        text org_id PK, FK
        bigint product_id PK
        bigint category_id FK
        text name "unique per company"
        numeric price "today's price"
    }
    orders {
        text org_id PK, FK
        bigint order_id PK
        text order_no "unique per company"
        bigint customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        bigint order_id PK, FK
        integer line_no PK
        bigint product_id FK
        integer quantity
        numeric unit_price "price when sold"
    }
```

Every line in the diagram is a foreign key that includes `org_id`, for example `(org_id, customer_id)`.

## Tenant isolation

> Draft written with Claude. Rewrite it in your own words.

`org_id` comes first in every primary, unique and foreign key. An order can only point to a customer with the same `org_id`, so Postgres itself refuses a link to another company's customer, even if the code has a bug. A test checks this. Two companies can still have a customer with the same email.

This stops wrong links, not wrong reads: a query that forgets `org_id` would still see every company. The tools must filter by the company in the verified token, and step 06 adds row-level security as a second guard.

## My decisions

<the choices I made, including anything Claude proposed that I changed, refused or fixed, and why>

## Practice

Practice: (1.C 2.A 3.D 4.C 5.A 6.C 7.B 8.D 9.A 10.B 11.D 12.C 13.B 14.B 15.A)

## Reflection

- What I learned: I learn about the how to connect the NEON database with our MCP server and create the Tables check the table's values and validate it.
- What was hard, and how I got past it: The hard point is compare_design and connect the neon with mcp but after read the guide of NEON I finally attach it and validate it.
- What I will learn next on my own: Next I want to learn about the database in depth with SQL understanding.
