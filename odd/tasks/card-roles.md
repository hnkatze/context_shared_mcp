# card-roles — what a fact is about, as a label on the card

A card says something true about a system. It does not say **who needs to know it**. Today the only
hint is `module`, which is where the code lives, not who reads it: a fact about rounding is relevant
to whoever consumes the endpoint, and a fact about the build pipeline is not.

The role is a **label, not a permission**: the agent already knows which project it is working on,
so the key does not need to carry it and the board must not hide a BE rule from an FE agent that is
about to break it. What roles buy is a filter — "what do I need to know to work on this?" — and a
way for the lead to read one boundary at a time.

Branch: `feat/card-roles`, from `feat/key-scope`. Migration: `0007`.

## Specs

**S1.** `cards.roles text[] not null default '{}'`, with `check (roles <@ array['BE','FE','MB','CLOUD'])`
and a GIN index. A fixed enum in a check, not a per-project table: these four are stable, and a
configurable dimension is a new place to make typos — which this repo already learned with project
slugs and `isConfusable`.

**S2.** A card with no roles is valid and means "no role stated". Nothing is inferred, nothing is
backfilled, and the empty array is not the same claim as any role.

**S3.** `search_context` and `list_cards` accept an optional `roles` filter. A card matches when it
shares **at least one** role (`&&`). Omitting the filter narrows nothing.

**S4.** `publish_card` accepts `roles`, validates against the same four in the tool schema, and
refuses an unknown role with a message that names what exists.

**S5.** The filter is answered by the same query as the text and the same tenant scope. No second
read path, no widened visibility.

**S6.** Every existing assertion about both read tools keeps passing when `roles` is omitted. That
is the regression guard.

**S7.** `supabase/tests/0007_card_roles_test.sql` owns the `1414…`/`1515…` prefixes and the slugs
`roles-a`/`roles-b`; `scripts/db-test.sh` and `npm test` stay green.

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S1, S2, S3, S7 | inline (migration 0007 + its SQL test) | `0fc8c9b` |
| T2 | S3, S4, S6 | inline (tool schemas, card repository, e2e) | `1fa0407` |
| T3 | S2, S3 | inline (panel: display + filter) | — |

## Log

**L1** user: "organizaciones -> Proyectos (dentro de proyectos roles, BE, FE, MB, CLOUD) - reglas de
negocio y eso casos de uso, porque asi el lead tambien puede ir teniendo contexto de las cosas"
**L2** user, on the key: "el rol es indiferente, porque el agente determinaria de que proyecto esta
trbajando" — so the role lives on the card and never in the key's scope.
**L3** user, on cardinality: "Varios roles por card (array)".
**L4** user, on the vocabulary: "Enum fijo en un check" over a per-project table.
**L5** assumption still open: MB = mobile. If it is, mobile and FE will share many cards, which is
exactly why the array matters.
**L6** boundary: "reglas de negocio y casos de uso" as **card kinds** is not this feature. Today
`decisions` holds the rule, `consumer_notes` the use case and `why_not_obvious` the reason; making
them first-class types is a new tool and a change to the quality gate, and it gets its own document.

**L7** shipped T1 and T2. `ROLES` is one exported list feeding both the tool schema and (by mirror)
the SQL check, so the two places that must agree are one edit away from each other.

**L8** the first sabotage I ran was worthless and worth recording: deleting the filter line left
`input.roles` in the parameter array, so the query broke on arity and the suite went red for the
wrong reason — a red that proves nothing. The second neutralised only the predicate
(`and ($n::text[] is null or true)`), keeping arity intact, and failed exactly
"search_context answers the same roles filter as list_cards", nothing else. **A failing suite is not
evidence until the failure is the one you meant.**

**L9** e2e uses its own project (`rolodex`) rather than reusing `ledgerworks`: that section asserts
exact counts, and a new card in it would have turned a roles test into a count test. The project
name also had to be distant from every existing slug, because the near-duplicate guard refuses a
name too close to one already on the board.
