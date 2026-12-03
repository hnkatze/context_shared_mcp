# agent-projects — publishing creates a project again

**L1** user: "Entonces ahora la habilidad del mcp para crear proyectos y modulos claro jeje, podriamos, es que
alguien desde un llm podria crear" — and on the question, chose "Sí: el agente crea directo, sin aprobación".

This reverses `feat/panel-root`'s `1f00134` ("publishing never creates a project"), which itself reversed an
earlier decision. Written down because the argument has now been made twice in both directions, and the
cost of the reversal deserves to be on the record rather than in a commit message nobody re-reads.

## What the reversal costs, stated plainly

A board whose projects exist because an agent typed a name is a board nobody curates: `checkout-v2`,
`checkout_v2` and `checkout-v3` all appear, and "which project is this card in?" becomes a question the
board answers by guessing. That was the reason for removing it.

What survives is the guard that made the original design bearable: **a publish whose project name is
confusable with an existing one is refused**, and the refusal names the project that was probably meant.
Creation is deliberate, not incidental — the caller either types a name that resembles nothing on the
board, or repeats the call with `create_project: true` to confirm the split.

## Specs

**S1.** `publish_context` and `publish_change` create the project when the slug does not exist, unless the
name is confusable with an existing slug.

**S2.** A confusable name is refused and the refusal names the nearest existing slugs. `create_project: true`
on the same call confirms the split and creates it.

**S3.** A project that already exists is never renamed or re-slugged by a publish; only its `name` follows
the caller's spelling on first creation.

**S4.** The panel keeps its own creation path (`/projects`), which asks before accepting a near-duplicate.
Two ways in, one directory.

**S5.** `requireExistingProject`, used by the tools that still never create (claims, disputes), keeps naming
the nearest slugs, and now says that publishing is what creates projects — it is the only thing that does.

**S6.** Every existing assertion about publishing, listing and the near-miss guard keeps passing.

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S1-S6 | inline (revert of `1f00134` + the slug retry it had swallowed) | `—` |

## Log

**L2** the revert also took the `requireExistingProject` slug retry with it — the fix that makes "Checkout"
find `checkout`. Re-applied by hand: a revert of a commit is not a revert of the reasoning inside it.
