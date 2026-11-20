# card-disputes — the board's missing correction loop

A card can be marked stale only from one side: `supersedes_cards` on a change note, written by whoever changed the code. The party that discovers a card is wrong — the consumer, reading it — has no way to say so. So cards decay in silence, and the board's value drains without anything signalling it.

A dispute is not an edit. The board records doubt; it does not rewrite somebody else's fact.

Branch: `feat/card-disputes`, from `feat/board-retrieval`.

## Specs

**S1.** `report_card_problem(project, card_key, reporter, what_wrong, evidence?)` opens a dispute on a card that already exists. An unknown project or an unknown `card_key` is refused and nothing is created.

**S2.** A dispute is durable: it records who reported it, what is wrong, optional evidence, and when. It is not a card and never appears in `search_context` results as an entry of its own.

**S3.** A card with at least one open dispute is reported as **disputed** in both `list_cards` and `search_context`, carrying the number of open disputes. It is never hidden.

**S4.** `resolve_dispute(project, card_key, resolved_by, note?)` closes every open dispute on that card and reports how many it closed. Closing is not deleting: the row keeps who raised it and who settled it.

**S5.** Disputes are tenant data in `public.card_disputes`, RLS enabled **and forced**, policy driven by `app.current_org_id()`, with composite foreign keys to `projects (id, org_id)` and to `cards (project_id, card_key)`. Grants to the application roles come from the migration, like every table added since 0002.

**S6.** A dispute and its resolution never change the card's own columns. The text somebody published stays exactly as they left it.

**S7.** `list_cards` gains `disputed_only`, symmetric with `stale_only`, so the board can be audited for doubt the same way it is audited for staleness.

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S5 | worker | `d3c6b88` |
| T2 | S1, S2, S4 | worker | `d3c6b88` |
| T3 | S3, S7 | worker | `d3c6b88` |
| T4 | S1-S7 | worker (e2e) | `d3c6b88` |
| T5 | S1-S7 | inline (docs, 0.6.0) | `ee5828a` |

Delivery: 1024 authored lines across two commits — more than a review slice, but it is one behaviour (a card carries doubt) plus its migration, its SQL suite and its e2e. Fourth link in the chain.

## Log

**L1** — user request, verbatim:

> abordemos eso, todo lo que sea un plus para vo

**L2** — what was taken from L1 and what was declined, with the reason:

Taken: disputes, output size ceilings, actionable errors.

**Declined for now: `structuredContent` / `outputSchema` on every tool.** Markdown already carries structure this agent parses reliably, and emitting a second structured rendering of every result creates two sources of truth for the same output — a permanent maintenance cost for a marginal gain. If it is ever added, it belongs on `list_cards` and `search_context` only, with the markdown **generated from** the structured data so only one of them is authored.

**L3** — decisions taken while turning L2 into specs:

- **A table, not a column (S2, S5).** `cards.disputed boolean` would answer "is it doubted" and nothing else: who doubted it, about what, and whether anyone settled it are the parts a reader needs. A row per dispute also lets two consumers report the same card for different reasons without overwriting each other.
- **A real foreign key to the card (S5).** `cards` declares `unique (project_id, card_key)`, so the dispute can point at the exact card and die with it (`on delete cascade`) instead of leaving orphan accusations after a card is retired.
- **Resolve closes every open dispute on the card (S4).** Resolving by id would force the caller to track ids it never asked for; the unit a human thinks in is "this card is no longer in doubt". The rows survive with `resolved_by`, so the audit trail is intact.
- **The card is never edited (S6).** If the reporter is right, the fix is a republish by someone entitled to it, with `expected_updated_at` guarding the version. A board that let a consumer rewrite a fact would be worse than one that lets a fact rot.
- **Both readings label it (S3).** A dispute that only shows in one of the two ways of reading the board is a dispute half the readers never see.

**L4** — evidence, and the two things the worker caught in the spec:

- The worker reported that `resolve_dispute` took a `note` the table had no column for, so it was echoed and **discarded**. That was a contradiction in this document (S4 asked for the note, S5's column list omitted it). Fixed by adding `resolution_note` with `check (resolution_note is null or resolved_at is not null)`: an input that is accepted and dropped is a lie about what the board recorded; an unread column is not.
- It also flagged that `stale_only` + `disputed_only` had no check of its own, with the real risk named: a mix-up between the two parameters would filter on the wrong column and still look plausible. Two e2e checks added — a card satisfying both, and one satisfying only `stale_only`.
- **Two of my own test attempts failed before the third worked**, both in the new SQL block. First failure: appended after the `cascade` section, which deletes the card on purpose and takes its disputes with it, so the `update` matched zero rows. My first diagnosis blamed the tenant GUC, added a harmless line and a wrong comment; the file's section order was the actual cause. The block now sits before the cascade, and the comment says why it has to.
- **Sabotage RED:** dropping `and d.resolved_at is null` from the dispute lateral (both occurrences) turned exactly two checks red — `once resolved, the DISPUTED label disappears from list_cards` and `disputed_only no longer returns a resolved card` — exit 1. Restored by copy, `md5sum` identical.
- GREEN: `db-test.sh` → five suites including `ALL DISPUTE TESTS PASSED`; `npm test` → 155 checks ok, 0 FAIL, three suites passed, exit 0.
