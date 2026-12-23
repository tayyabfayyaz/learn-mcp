-- Rate-limit counters for Better Auth (rateLimit.storage = "database" in src/auth/options.ts).
-- Generated with `npx auth generate --config auth.cli.ts` and copied here, because the
-- generator writes the whole schema and 0001 already created the other tables.
create table "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);
