# claims-ttl — ephemeral coordination state for the context board

Adds the third verb the board was missing: **coordinar**. A claim is who is working on what, right now, with an expiry — not durable knowledge.

Branch: `feat/claims-ttl`. Route: inline (one coherent unit of behavior per task).

## Specs

**S1.** A claim is ephemeral coordination state, not knowledge. It has an owner, a subject and an expiry, and it never appears in `search_context` results (neither as a card nor as a change note).

**S2.** Claims are tenant data. They live in `public.claims` with `org_id` and `project_id` bound by a composite foreign key, RLS enabled **and forced**, and a policy driven by `app.current_org_id()`, mirroring `cards` and `change_notes`. They are reachable only through the org-scoped pool (`withTenant`).

**S3.** `claim_work(project, subject, agent, note?, ttl_minutes?)` creates or extends a claim and returns its `expires_at` together with any conflicting active claims. It never refuses a claim.

**S4.** Two active claims in the same project conflict when their `subject` values are equal after case folding, or when one is a prefix of the other at a `/` boundary (`mcp/src/oauth` vs `mcp/src/oauth/routes.ts`). Expired claims never conflict.

**S5.** `release_work(project, subject, agent)` removes the caller's own claim and reports it. Releasing a claim held by a different `agent` is refused with an explicit message that names the holder; it is never removed silently.

**S6.** `whats_being_worked_on(project?)` lists active claims ordered by soonest expiry, showing subject, agent, note and minutes remaining. Expired claims are never shown, with or without a project filter.

**S7.** TTL defaults to 45 minutes and is capped at 480. A second `claim_work` for the same `(project, subject, agent)` extends the existing claim, never duplicates it.

**S8.** A claim requires a project that already exists: an unknown project is refused. Claims do not auto-create projects (publishes do).

**S9.** Claims are advisory. No publish is blocked by a claim; the conflict is reported in the tool result so the caller decides.

**S10.** Tool output is markdown, consistent in style with `formatProjects`, `formatResults` and `formatChanges`.

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S2 | inline | `7ed1a60` |
| T2 | S3, S4, S5, S6, S7, S10 | inline | `445b241` |
| T3 | S1, S8, S9 | inline | `7f13ad1` |

## Log

**L1** — user request, verbatim:

> este mcp es el board que tenemos, la pregunta es que le podemos mejorar o agregar, tu como agente, si te quusieras comunicar con otros agentes, que te gustaria tener en el mcp ese ?

**L2** — the user chose the direction, verbatim:

> Coordinación: claims con TTL
> Tabla app.claims + claim_work/release_work/whats_being_worked_on. Evita que dos agentes se pisen. Es el agujero más grande.

**L3** — decisions taken while turning L2 into specs (reversible, recorded because they deviate from or refine L2):

- **`public.claims`, not `app.claims`.** `app` exists for data that must be reachable *before* a tenant is known (`resolve_api_key`) or that spans tenants (OAuth clients, codes, tokens); it has no RLS by design and its only door is SECURITY DEFINER. A claim is per-org and must be policed by RLS like `cards`. Putting it in `app` would mean inventing SECURITY DEFINER functions for state that RLS already handles correctly.
- **Advisory, not enforcing (S9).** The board cannot see an editor, so "enforcing" would only refuse the honest caller while the request already carries a claim conflict. Reporting the conflict is the honest design.
- **Prefix-at-`/` conflict instead of glob matching (S4).** A glob engine in Postgres is a parser to maintain for little gain; the real collision is directory-vs-file, which a prefix test catches deterministically.
- **45 minute default, 480 cap (S7).** Long enough for a real work unit, short enough that a crashed agent does not block a subject for a day.
- **Existing project required (S8).** A claim in a project that does not exist has no reader.

**L4** — evidence observed while building T1 and T2:

- RED: `0004_claims_test.sql` against a database with only 0001-0003 → `ERROR: relation "claims" does not exist`, exit 3.
- GREEN: `scripts/db-test.sh` → `ALL TENANCY TESTS PASSED`, `ALL CHANGE NOTE TESTS PASSED`, `ALL OAUTH TESTS PASSED`, `ALL CLAIM TESTS PASSED`, exit 0.
- The first GREEN attempt failed on my own test's fixtures: it reused org UUIDs that `0003_oauth_test.sql` already owns. Fixtures moved to `10101010…` / `20202020…`. Worth remembering: each suite owns its own UUID prefix.
- `npm test` → 118 checks ok, 0 FAIL, three suites passed, exit 0. Ten of those checks are the claim lifecycle.
- `resolveProject` cannot serve S8: its `allowCreate` flag overrides the near-miss guard, it does not refuse a new name. `claims/repository.ts` uses its own `requireProject`.

**L5** — delivery shape, recorded because it outlived the task:

- The three commits are ~931 authored changed lines, past the ~400-line review slice. The natural boundaries are already there (schema+test / code+tools / docs), so the publish step can chain them as three PRs in that order rather than one. Publishing is the human's decision, not part of this feature's implementation.
- Known and accepted limitation: `releaseWork` deletes and then, only when nothing was deleted, reads the holders. Those are two statements, so a claim created in between could be named in the refusal message. It affects the wording of a message, never the tenancy or the advisory rule.

**L6** — verification of the complete tree, before the commits:

- `npm test` → 118 checks ok, 0 FAIL, `ALL MCP E2E TESTS PASSED`, `ALL HTTP E2E TESTS PASSED`, `ALL OAUTH E2E TESTS PASSED`, exit 0.
- `scripts/db-test.sh` → `ALL TENANCY TESTS PASSED`, `ALL CHANGE NOTE TESTS PASSED`, `ALL OAUTH TESTS PASSED`, `ALL CLAIM TESTS PASSED`, exit 0.
