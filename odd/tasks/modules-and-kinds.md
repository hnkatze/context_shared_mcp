# modules-and-kinds — modules become a thing, and a card says what kind it is

**L1** user: "la habilidad del mcp para crear proyectos y modulos claro", and on the two questions: "Entidad
propia, gestionada" for modules, "Un tipo de card" for functional/non-functional rules and use cases.

Two halves of one schema change, because both decide what a card *is*:

- `module` today is text on the card. It exists because somebody typed it, `checkout` and `Checkout` are
  two modules, and there is no way to list them, rename one, or see one that has no cards. It becomes a row.
- A card today is one undifferentiated thing holding a rule, a use case and a gotcha in the same columns.
  It gains a `kind`, so a reader can ask for the non-functional rules and mean it.

## The constraint that shapes the whole design

`cards.search_vector` is a **generated** column, and a generated column cannot read another table. If the
module name only lived in `modules`, full-text search would stop matching on it — and searching by module
name is most of what the board is for.

So the module name stays **denormalised on the card**, and `cards.module_id` carries the integrity:
one writes both in the same statement, and renaming a module updates its cards in the same transaction.
Stated here because a future reader will see the duplication and reach for the normal form; the search
index is why it is there.

## Specs

**S1.** `modules (id, org_id, project_id, slug, name, created_at)` with `unique (project_id, slug)`,
`unique (id, project_id, org_id)`, a composite FK to `projects (id, org_id)`, RLS enabled **and forced**,
and the same `project_in_scope` narrowing the other child tables have.

**S2.** `cards.module_id` is not null and references `modules (id, project_id, org_id)`, so a card cannot
point at a module of another project or organization.

**S3.** `cards.module` stays as the denormalised name: it is what `search_vector` is built from and what a
reader sees. A rename writes both, in one transaction, and never leaves them disagreeing.

**S4.** Publishing resolves the module by slug within the project and creates it when missing — the same
shape as projects, and for the same reason: an agent that publishes into `payments` should not have to
register `payments` first.

**S5.** `cards.kind` is `'fact' | 'rule' | 'use_case' | 'decision' | 'gotcha'`, defaulting to `'fact'`, with
a check constraint. The default is what every card written before this migration means.

**S6.** `search_context` and `list_cards` accept `kind`, and a card's kind is rendered in the prose — a
non-functional rule and a gotcha must not read alike.

**S7.** The migration backfills from what exists: every distinct `(project, module)` on the board becomes a
module row, and every card is pointed at the right one. Nothing is dropped until every card has a module.

**S8.** `supabase/tests/0010_modules_and_kinds_test.sql` proves the isolation (a card cannot use another
project's module), the rename keeping both columns honest, the kind vocabulary being closed, and that
search by module name still matches. Prefixes `1818…`/`1919…`.

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S1-S5, S7, S8 | inline (migration 0010 + its SQL test) | `—` |
| T2 | S4, S6 | inline (publish, search, list, format) | `—` |
| T3 | S6 | inline (panel: kind badge and filter) | `—` |
| T4 | S3 | inline (`rename_module`, and the cards that follow it) | `—` |
