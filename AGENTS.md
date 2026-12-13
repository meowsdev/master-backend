# Read the project rules first

This backend serves the **live production app**. Before you change anything here, read and follow
[`../AGENTS.md`](../AGENTS.md): look first, ask before changing the existing system, and never break login, orders,
payments or chat.

Backend reminders:

- Auth (`src/modules/auth/`, including the JWT strategy) and Redis (`src/redis/`) are on the path of every request.
  Treat them as protected.
- Do not change API routes, DTO shapes or socket events without approval. `master-web` depends on them.
- Schema changes and migrations always need approval and a rollback plan.
- Run the tests and the build before you report a change as done.

## The ER diagram must never fall behind the schema

`prisma/database-er-diagram.drawio` is the picture of the whole database (open it with draw.io). It is **generated
from `prisma/schema.prisma`, never drawn by hand.** The owner reads it to understand the database, so a stale diagram
is worse than none.

**The rule: if you touch `schema.prisma`, you regenerate the diagram in the same change.**

```bash
npm run erd          # rebuild prisma/database-er-diagram.drawio from schema.prisma
npm run erd:check    # fails if the committed diagram no longer matches the schema
```

This applies to every schema edit, however small: a new model, a dropped model, a renamed or added column, a changed
type, a new relation or `@unique`. Commit the regenerated `.drawio` together with the schema change and the migration.

`npm run prisma:dev` and `npm run prisma:push` already run `npm run erd` for you, so the usual migration flow keeps
the diagram in step on its own. You still have to regenerate by hand if you edit `schema.prisma` without running
either of those.

**New model? Write its purpose too.** `prisma/erd/table-notes.json` holds, for every table, the Bengali one-liner
saying *why that table exists* and which group it belongs to. A model missing from that file still shows up in the
diagram, but lands in a "ব্যাখ্যা লেখা হয়নি" group and the generator prints a warning. Add the entry so the warning
goes away.

Do not hand-edit the `.drawio` file: the next `npm run erd` overwrites it. Change `generate-erd.js` (look) or
`table-notes.json` (wording) instead.
