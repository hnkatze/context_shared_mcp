# board-retrieval — read the board deterministically, and never confuse "empty" with "nothing to know"

Two failures of reading, both hit in a single session:

1. There is no way to ask for everything about a module. `search_context` is full-text only, so "what do I need to know about checkout" becomes a guess at a query, and a guess that misses returns nothing — indistinguishable from a module nobody has documented.
2. An empty result says nothing about the board. A search that matched nothing and a board that was never written to produce the same answer, and the first one means "try again" while the second means "you are on your own".

Branch: `feat/board-retrieval`, from `feat/publish-concurrency`.

## Specs

**S1.** A new tool `list_cards` lists cards deterministically: filters `project`, `module`, `tags`, `card_key` and `stale_only`, all optional, plus `limit` (default 20, max 100). With no filter it sweeps every project in the organization. Order is `project, module, card_key` so the same query always gives the same page.

**S2.** `list_cards` reports the total number of matches next to the number returned, so a clipped page is visibly clipped rather than silently partial.

**S3.** A card is **stale** when a change note in the same project lists its `card_key` in `supersedes_cards`. A stale card is reported with the `change_key` and the date of the note that superseded it, and is never hidden: it is labelled, because a card nobody trusts is still evidence of what used to be true.

**S4.** `search_context` never returns a bare "nothing matched". When the query matches nothing it states, for the scope it searched: how many cards and how many change notes exist, and when the most recent of them was published. When the scope holds nothing at all it says so in those words, and distinguishes that from a query that simply did not match.

**S5.** `list_projects` reports, per project, when it last published anything — a card or a change note. A board where half the projects have not been touched in months looks different from a board that is alive, and today both look like a list of names and counts.

**S6.** No migration and no write path changes. Everything added here is a read over the tables that already exist, so nothing can corrupt stored data.

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S1, S2, S3 | inline + `gentle-ai-worker` | `50ea7cb` |
| T2 | S4, S5 | inline + `gentle-ai-worker` | `50ea7cb` |
| T3 | S1-S5 | `gentle-ai-worker` (e2e only) | `50ea7cb` |
| T4 | S6 | inline | `1ea566a` |

Delivery note: 2 commits for this feature, ~510 authored lines. The tests prove both behaviors and live in one file, so splitting them from the code would have meant staging hunks; the review boundary is therefore list_cards+coverage (code and its proof together) followed by the documentation. Third link in the chain: claims, publish guard, retrieval.

## Log

**L1** — user request, verbatim:

> si si, si es mejor a nivel agentico vamos a eso pls,

**L2** — the choice, taken under the delegation in L1, and the reason:

> Retrieval determinístico y cobertura.

Chosen over disputes because of frequency, not importance: a broken read is hit several times per session, a wrong card occasionally. The concrete trigger: in this same session a `search_context` call returned cards from other projects with no indication that this organization held nothing, and answering "how does this module behave" required reading files by hand because no deterministic listing existed.

**L3** — decisions taken while turning L2 into specs:

- **One new tool, not two.** A separate `get_card` would be a filter wearing a tool costume: `list_cards` with `project` + `card_key` is the exact fetch, and one schema documents every way of reading cards instead of splitting them across two.
- **Staleness is derived, never stored (S3).** `supersedes_cards` on the change note already says which cards a change killed. A `stale` column on `cards` would be a second source of truth to keep in sync, and the existing one is written by the only party that knows.
- **Stale cards stay in the results, labelled.** Filtering them out by default would hide the case that matters — an agent trusting a card that a change already superseded. `stale_only` exists for auditing; the default shows everything with the label attached.
- **Coverage is emitted only when the search matches nothing (S4).** A footer on every successful search is noise that trains the reader to skip footers. The misinterpretation being fixed is specifically the empty one.
- **Counts come from the same scope as the search.** Reporting the organization's totals while the caller searched one project would recreate the confusion in a new place.

**L4** — evidence, including what the worker could not give:

- **The worker reported no RED of its own** and said so instead of claiming one: it wrote implementation and tests together. RED was obtained afterwards by sabotage, which is the same evidence from the other direction.
- **Sabotage:** replacing `and c.card_key = any(n.supersedes_cards)` with `and false` in the lateral join turned exactly two checks red — `a superseded card is labelled with the change_key that replaced it, not hidden` and `stale_only returns only the labelled cards` — exit 1. Restored by copying a pre-sabotage backup, with `md5sum` proving the file came back byte-identical. Copy, not `git checkout --`: the worker's implementation was still uncommitted and a checkout would have destroyed it.
- GREEN: `ALL MCP E2E TESTS PASSED`, `ALL HTTP E2E TESTS PASSED`, `ALL OAUTH E2E TESTS PASSED`, 141 checks ok, exit 0. `scripts/db-test.sh` → all four SQL suites passed, exit 0.
- **The worker found real dead code:** `NOTHING_MATCHED` in `search.ts` became unreachable once coverage took over the empty case — a misleading sentence still shipped in a formatter. Fixed rather than left: `formatResults` now returns `string | null`, so the type forces the caller to decide, and the handler has a single decision point with no unreachable branch. A `?? ""` was the first attempt and was rejected for reintroducing a silent empty reply.
- Two existing e2e checks needed adjusting, both legitimately: the tool-list assertion (adding a tool is meant to be deliberate) and one regex that ended in `changes)` and could not survive the new `last published` suffix.
