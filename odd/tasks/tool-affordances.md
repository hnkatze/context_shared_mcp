# tool-affordances — ceilings that keep the board readable, and errors that say what to do next

Two small things that are pure gain for the agent on the other side of the tool.

1. **No ceiling.** Nothing stops a card from carrying a 30 KB `why_not_obvious` or sixty `gotchas`. One flooding agent makes the board unreadable for everyone, and the full-text index inherits the damage. `why_not_obvious` has a floor of 40 characters and no roof.
2. **Errors that describe instead of guiding.** `requireProject` says "there is no project X, check list_projects" — the caller then spends a round trip to discover it typed `checkot`. `isConfusable` already knows the nearest names; it is only used when publishing.

Branch: `feat/tool-affordances`, from `feat/card-disputes`.

## Specs

**S1.** Every free-text field a publish accepts has a maximum, declared in the tool schema with the limit stated in its description, and generous enough that no card or note the guides recommend could be refused: `summary` 200, `why_not_obvious` 4000, each `gotchas` / `consumer_notes` / `do_this` / `do_not` entry 500, titles 300, `what_changed` / `why` / `impact` 4000, `evidence` 2000. Arrays get a count ceiling too: 20 entries.

**S2.** A refusal caused by a ceiling names the field and the limit, so the caller can shorten one thing instead of guessing.

**S3.** An unknown project slug is refused **with the nearest existing slugs**, not only with advice to go look. The suggestion comes from the same `isConfusable` rule that guards creation, so one rule decides what "near" means.

**S4.** A refusal for an unknown `card_key` or `change_key` lists the keys that do exist in that project, bounded to twenty and sorted, so a typo is fixable in one round trip.

**S5.** The ceilings live in the tool schemas — the only write path — and not in a migration. No stored data changes and no existing row is revalidated.

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S1, S2 | worker | `4839c1d` |
| T2 | S3, S4 | worker + inline (the two off-limit call sites) | `4839c1d` |
| T3 | S1-S5 | worker + inline (e2e for the wiring) | `4839c1d` |
| T4 | S1-S5 | inline (docs, 0.7.0) | `5d52281` |

Delivery: 377 authored lines, two commits. Fifth and last link in the chain, and the smallest — which is the point: the ceilings and the suggestions are refusal text, not new machinery.

## Log

**L1** — user request, verbatim:

> abordemos eso, todo lo que sea un plus para vo

**L2** — the part of L1 this feature answers, and the part it does not:

These two were taken from the same request as disputes. `structuredContent` was declined there and stays declined — see `odd/tasks/card-disputes.md`, L2.

**L3** — decisions taken while turning L2 into specs:

- **Ceilings in the schema, not in a migration (S5).** The tool is the only writer, and a `check` constraint would revalidate nothing but would make every future limit a migration. The honest cost is stated: a direct SQL insert is not bounded.
- **Generous limits (S1).** A ceiling that refuses real work is worse than no ceiling: it teaches the agent to truncate thought to fit. These are sized so that the guide's own advice always fits.
- **One rule for "near" (S3).** Reusing `isConfusable` means the suggestion and the creation guard can never disagree about what a near-miss is.
- **Bounded key lists (S4).** Twenty sorted keys fix a typo and cannot flood a 500-card project back into the context window.

**L4** — evidence, and the two call sites that had to come back to the parent:

- **The worker could not wire all of S4** because the two refusals that needed it live in `cards/repository.ts` and `changes/repository.ts`, outside its surfaces. It said so with line numbers instead of quietly doing half the job. The parent wired both and added the e2e that proves the wiring: a message that lists keys with nobody asserting it is exactly the kind of thing that breaks in silence.
- **`evidence` was in the spec but in neither publish schema.** It belongs to `report_card_problem`, whose schema was also outside the worker's surfaces, so the ceiling was added by the parent.
- **The worker observed RED honestly:** with its checks in place and the schemas unchanged, five failures — four over-long publishes accepted and the no-nearest-slug case missing.
- **It also caught its own check passing for the wrong reason.** The nearest-slug assertion used `quillmarsh` while the message echoes the slug the caller typed, so it found the suggestion without one existing. Changed to `quillmarch`, which does not contain the original.
- **Verified rather than assumed (S2):** the default zod message already names field and limit (`summary: Too big: expected string to have <=200 characters`), so no custom message was needed.
- **Sabotage RED:** making `listKeys` return an empty array failed exactly three checks — the two the parent wired and the worker's dispute-side one. Restored by copy, `md5sum` identical.
- GREEN: `npm test` → 166 checks ok, 0 FAIL, three suites passed, exit 0. No migration in this feature, so `db-test.sh` was not required and was not run for it.
