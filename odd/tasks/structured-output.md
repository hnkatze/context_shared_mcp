# structured-output — two tools that speak both, from one source

Every tool returns markdown text. That is good for the reader and for this agent, which parses it reliably. It is less good for a client that wants to render a card as UI, or for a caller that wants to filter without matching on prose.

Adding a second hand-written rendering for every tool would be a permanent liability: two descriptions of one result, free to diverge, and nothing to say which is right. So this feature is narrow on purpose — the two tools whose results are *lists* — and the markdown is **derived from** the structured value, never authored beside it.

Branch: `feat/structured-output`, from `feat/tool-affordances`.

## Specs

**S1.** `list_cards` and `search_context` declare an `outputSchema` and return `structuredContent` next to `content`.

**S2.** Their markdown is generated **from** the `structuredContent` value by a single function. No second, hand-written rendering path exists for either tool.

**S3.** A client that ignores `structuredContent` loses nothing: the text remains complete and self-contained, exactly what a reader gets today.

**S4.** The other tools stay text-only. A tool whose result is a sentence or a confirmation buys nothing from a structured twin.

**S5.** `structuredContent` comes from the same query and the same tenant scope as the text. No second read path, no widened visibility.

**S6.** Every existing e2e assertion about the text keeps passing unchanged. That is the regression guard: if the derivation changes the words, 166 checks say so.

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S1, S2, S5 | worker | `81f20a3` |
| T2 | S3, S4, S6 | worker + inline (encoding guard) | `81f20a3` |
| T3 | S1-S6 | inline (docs, 0.8.0) | `fa6ee89` |

Delivery: 338 authored lines in the feature commit, plus `559f1b6` for the encoding fix that was found on the way. Sixth link in the chain.

## Log

**L1** — user request, verbatim:

> vamos con eso entonces, pls

**L2** — what "eso" is, quoted from where it was declined (`odd/tasks/card-disputes.md`, L2), and the decision that overrides the earlier one:

The parent declined `structuredContent` on every tool and set the condition for taking it up: *"If it is ever added, it belongs on `list_cards` and `search_context` only, with the markdown generated from the structured data so only one of them is authored."* The human chose to take it up. The condition is the specification, not a suggestion: scope S1, generation S2.

**L3** — decisions taken while turning L2 into specs:

- **Generated, not authored (S2).** This is the decision the whole feature turns on. Two hand-written renderings of one result is the failure mode that made the earlier recommendation say no.
- **Text unchanged (S3, S6).** The derivation must reproduce today's wording, and the existing 166 checks are the arbiter. If a wording change were desirable it would be a separate, visible decision — not a side effect of adding a field.
- **Two tools, not fourteen (S4).** Lists gain from structure; confirmations do not.
- **No new query (S5).** Structure is a serialization of what is already selected, so tenancy cannot widen by accident.

**L4** — what the SDK actually required, and the defect found on the way:

- **`outputSchema` is a full schema, not a raw shape.** The raw shape survives in a `@deprecated` overload. The SDK validates the result: a tool that declares a schema and omits `structuredContent` throws `ProtocolError InvalidParams`, and so does one whose structured value does not match. A result carrying `isError` skips validation, so refusals stay plain text with no structured twin to maintain.
- **The worker reported no RED of the implementation**, and said why: its first three failures were its own wrong expectations (it assumed two cards in a project that later tests bring to four). It changed the checks to derive the numbers from the structured value instead of hardcoding them — which is the right instinct, and also means RED had to come from somewhere else.
- **Sabotage RED:** rendering the prose from `page.cards.slice(0, 1)` while the structure carried every card failed six checks, including `an unlimited list twin carries all cards and every one is in the prose`. Restored by copy, `md5sum` identical, green again.
- **A shipped defect surfaced:** `mcp/src/cards/format.ts` held byte `0x97` — an em dash in cp1252, invalid UTF-8 — inside the `DISPUTED` label, so every reader saw `�` between the word and the count. Every assertion checked the word `DISPUTED`, and the broken byte sat after it. Fixed in its own commit (`559f1b6`, one byte) because it changes rendered text, and pinned with a check that fails if U+FFFD appears in any rendered card.
- GREEN: 174 checks in the stdio suite alone, three suites passed, exit 0. The earlier count of 166 was the whole trio; the worker's doubt about the arithmetic was resolved by counting per suite.
