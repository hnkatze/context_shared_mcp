# publish-concurrency — an optional guard against silent overwrites

`publish_context` and `publish_change` currently overwrite on `card_key` / `change_key` without asking. Two agents republishing the same key means the second silently discards the first: on a board whose whole purpose is shared knowledge, that is data loss nobody hears about.

Branch: `feat/publish-concurrency`, from `feat/claims-ttl` (which carries the claims work and the CSP fix).

## Specs

**S1.** `publish_context` and `publish_change` accept an optional `expected_updated_at` (an ISO-8601 timestamp, exactly as the server handed it out).

**S2.** When `expected_updated_at` is provided and the stored row's `updated_at` differs from it, the publish is refused and **nothing is written**.

**S3.** When `expected_updated_at` is provided and no row with that key exists, the publish is refused and **nothing is created**. "I am updating version X" cannot be satisfied by creating something that was never there.

**S4.** When `expected_updated_at` is omitted, behaviour is exactly what it is today: create, or overwrite in place. The field is optional, so no existing caller changes.

**S5.** A refusal names the author and the current `updated_at` of the row it collided with, and says what to do next (re-read and republish with the current version, or drop the field to overwrite deliberately).

**S6.** Both publish results report the new `updated_at`, so a caller can hold the version it just created and guard its next write.

**S7.** The check and the write cannot be interleaved by a competing publish: an existing row is locked for the duration of the check-then-write, so of two concurrent guarded publishes exactly one wins.

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S1, S2, S3, S6, S7 | inline | pending |
| T2 | S5 | inline | pending |
| T3 | S4 | inline | pending |

## Log

**L1** — user request, verbatim:

> que mas estaria bien tener ?

**L2** — the user chose the direction, verbatim:

> Concurrencia optimista en publish
> expected_updated_at en publish_context y publish_change. Hoy el último que escribe borra al anterior sin avisar: pérdida silenciosa de conocimiento en un board compartido.

**L3** — decisions taken while turning L2 into specs:

- **`select ... for update` before the write, only when the guard is present (S7).** A conditional `on conflict ... do update ... where cards.updated_at = $expected` looks cheaper, but it cannot express S3: with no existing row there is no conflict branch to fail, so an "expected version" publish would quietly create the card. Locking the row serializes the two callers instead, and the unguarded path — the common one — pays nothing.
- **The comparison happens in TypeScript, not in SQL.** `updated_at` is `timestamptz` with microsecond precision; `toISOString()` truncates to milliseconds, and that truncated string is what the server handed out in S6. Comparing against the stored microsecond value in SQL would refuse the caller who echoed back exactly what it was given. Comparing the same truncation on both sides keeps `expected_updated_at` an exact echo of what was returned.
- **No change to `app.touch_updated_at`.** It stamps `now()`, the transaction start, so two overlapping publishes could in principle carry one timestamp. Both entities share that trigger, and changing it would alter `change_notes` behaviour nobody asked about. It does not matter here: a caller can only hold a version that was committed earlier, and `for update` makes the later transaction read the winner's row after it commits. Left alone deliberately.
- **A plain `Error`, not a typed class.** Repositories in this codebase throw plain errors and `describe()` surfaces the message; a typed class would exist only to be caught and re-stringified.
- **Version bumps to 0.4.0.** New optional input field, additive output field, no breaking change.
