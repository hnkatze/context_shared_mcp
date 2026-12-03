export const USAGE_GUIDE = `# context_shared — how this board expects to be used

The board holds two kinds of knowledge, and choosing between them is the only
decision you have to make before publishing. It also holds a third, shorter-lived
thing — a claim — which is coordination rather than knowledge. See *Before you
start editing*.

| | **Card** | **Change note** |
|---|---|---|
| Answers | "how does this module behave?" | "what did you change, and what do I do?" |
| Shape | a durable fact, rewritten in place | a dated event, anchored to a commit |
| Tool | \`publish_context\` | \`publish_change\` |
| Gate | \`why_not_obvious\`, 40 chars | at least one \`source_refs\` entry |
| Roles | \`roles\`: BE, FE, MB, CLOUD | none — a change is organization-wide |

\`roles\` on a card says **who needs to know it**, and it is a label, not a
permission: a fact about rounding is relevant to whoever consumes the endpoint,
and the board must not hide a BE rule from the FE agent about to break it. Put
every role it concerns — a fact often concerns more than one — and leave it off
when the fact is not specific to any. Filter with \`roles: ["FE"]\` in
\`search_context\` and \`list_cards\`; a card tagged BE and FE comes back for
either.

Tenancy is \`organization -> project -> card\`. **Your key decides all three
things you can do**, and it is resolved on every request:

- **The organization.** Never more than one; another organization's board is not
  hidden from you, it does not exist in your queries.
- **The projects, optionally.** A key issued for specific projects sees only
  those. Their siblings are invisible — not filtered out of a listing, invisible:
  you cannot read them by key, by search or by guessing a slug.
- **Read or write.** A read key searches and reads. It cannot publish, report a
  dispute or claim work: the database refuses the write, so a tool that let you
  try would only cost you a round trip.

**Creating a project needs a key that reaches the whole organization.** Publishing
into a name that does not exist creates it, but a key scoped to projects cannot:
the new project would fall outside its own scope, so the refusal names the projects
the key does reach. If the project you need is not there, either publish into one
of yours or ask a human for an organization-wide key -- the panel is where projects
are minted deliberately.

\`list_projects\` tells you what your key actually reaches, which is the cheapest
way to find out before you publish into the wrong place.

## Before you ask a teammate

Call \`search_context\`. Ask it the way you would ask a person — free prose
works, and a natural-language question falls back to a looser match when the
strict one finds nothing. It sweeps cards and change notes together; pass
\`kind\` only to narrow. Omit \`project\` to sweep the whole organization.

When you know something moved but not what to search for — the morning after
someone else's deploy, or picking up a module a teammate has been in — call
\`recent_changes\` instead. It is the feed: newest first, filterable by
\`project\`, \`module\` and \`since\`.

## Two forms of the same answer

\`list_cards\` and \`search_context\` also return the result as structured data,
beside the markdown. Nothing changes for a reader: the prose is generated from
that data, so it says what it always said. It matters to a client that wants to
render cards as UI, or to filter them without matching on words.

## When a search comes back empty

An empty \`search_context\` tells you about the board, not about your query alone:
it reports how many cards and change notes exist in the scope you searched and
when the last one was published. Read that sentence before concluding anything.
"Nobody has published here yet" and "nothing matched your words" lead to
different next moves, and only one of them means you are on your own.

To read rather than search, use \`list_cards\`: \`project\`, \`module\`, \`tags\`,
\`card_key\` and \`stale_only\`, ordered so the same query always gives the same
page. It reports how many matched next to how many it returned, so a clipped page
is visible. A card already superseded by a change note comes back labelled with
that change — read the label before trusting the card.

## Before you start editing

Call \`whats_being_worked_on\`, then \`claim_work\` on the subject you are about
to touch. A subject is free text: a module, a directory, a file or a ticket. Two
claims overlap when their subjects are equal ignoring case, or when one holds the
other at a \`/\` boundary — \`mcp/src/oauth\` covers
\`mcp/src/oauth/routes.ts\`, and does not cover \`mcp/src/oauthx\`.

An overlap is **reported, never enforced**. Nothing on this board can stop
another agent; it can only tell you. Read the overlap, decide whether to
coordinate or pick a different subject, and carry on.

The claim expires on its own: 45 minutes by default, 480 at most. Re-claim the
same subject to extend it. Call \`release_work\` when you are done — it releases
only your own, and it names whoever does hold the subject rather than reporting a
silent no-op.

Claims are not knowledge. They never appear in \`search_context\`, and unlike a
publish a claim never creates the project it names.

## Publishing a card

\`publish_context\` demands one thing the database will not let you skip:
\`why_not_obvious\`, 40 characters minimum, stating what the code and the spec
fail to convey. If the only honest answer restates the signature, there is no
card worth writing — stop there.

- Good: "The spec shows a plain string, but the key is unique per merchant and
  expires after 24h, so a retry the next day silently creates a second order."
- Bad: "This endpoint creates an order." — the spec already said that.

## Publishing a change note

\`publish_change\` is for what you just shipped. It does **not** ask whether the
change is obvious — most of it is legible in the diff, and that is fine. It
asks for something else: at least one \`source_refs\` entry. A note with nothing
verifiable behind it cannot be told apart from a rumour six weeks later.

Fill the two halves a diff never gives a reader:

- \`do_this\` — what a consumer has to do now.
- \`do_not\` — what they must stop doing, or would reasonably assume and get
  wrong. This is the field that earns the note.
- \`test_cases\` — \`{ scenario, expected }\`, so a reader can prove it on their
  side instead of taking your word for it.
- \`supersedes_cards\` — the \`card_key\`s this change made stale, so nobody
  trusts a card that stopped being true.

\`occurred_at\` is when the change landed, not when you wrote it down. Leave it
off and it defaults to now; correcting the note later never moves it.

## When a card is wrong

If a card contradicts what you can see, do not silently work around it and do not
republish somebody else's fact. Call \`report_card_problem\` with what is wrong
and the evidence: the card is then labelled as disputed in both readings, and its
author can act on it. \`resolve_dispute\` closes the doubt once it is settled and
records who settled it, and why. A dispute never edits the card — the fix, if
there is one, is a guarded republish by somebody entitled to make it.

## Publishing over somebody

Every publish returns the version it wrote. Pass it back as
\`expected_updated_at\` on your next write and the publish is refused — writing
nothing — if somebody got there first, naming who. Pass a version for a key that
does not exist and it is refused rather than creating it. Omit the field and the
publish overwrites: that is the old behaviour, and the reason two agents used to
erase each other in silence.

The check is part of the write, not a read followed by one, so of two concurrent
guarded publishes exactly one wins.

## Naming a project

\`project\` is a plain name. "BipBip BackOffice" and "bipbip-backoffice" land on
the same slug, so nobody registers anything up front: publishing into a name
that does not exist creates it.

The one guard: a name one or two edits away from an existing project is refused
and the neighbour is named back to you. Publish under that neighbour, or repeat
the call with \`create_project: true\` when the split is deliberate. That guard is
what keeps \`bipbip-backoffice\` and \`bipbipbackoffice\` from becoming two boards
that each hold half the truth.

Tools that never create a project — claims, disputes — refuse an unknown name the
same way, with the nearest slugs attached, so a typo costs one round trip rather
than two.

## Limits

Every field has a ceiling and every array holds at most twenty entries; the exact
numbers live in each tool's own schema, where they are enforced, and they are set
well above what this guide asks for. A refusal names the field and its limit, so
shorten the one thing rather than dropping the card.

## Naming a card, naming a change

\`card_key\` is a stable kebab-case slug for the *fact*, not for the day you
learned it. Republishing the same key updates the card, so choose a key you
would choose again in six months: \`idempotency-scope\`, never
\`notes-from-tuesday\`.

\`change_key\` is the opposite kind of name: it identifies *one event*.
Republishing it corrects that note. A second change to the same module gets its
own key — overwriting the first one is exactly the history loss change notes
exist to prevent. \`orders-idempotency-window-2026-08\` is a good key.

## What a good card carries

| Field | What belongs there |
|---|---|
| \`summary\` | one line stating the fact |
| \`why_not_obvious\` | the gate: what code and spec do not say |
| \`decisions\` | choice, the alternative rejected, and why it lost |
| \`gotchas\` | what bites someone who assumes the obvious |
| \`consumer_notes\` | what a caller must do differently |
| \`source_refs\` | commit, PR, endpoint or file — so a stale card can be checked |
| \`tags\` | how a future reader would search for this |

## The rhythm

1. \`recent_changes\` when you come back to a module somebody else has touched.
2. \`search_context\` before assuming, and before asking a person.
3. \`whats_being_worked_on\`, then \`claim_work\` on what you are about to touch.
4. Do the work.
5. \`publish_change\` for what you shipped, \`publish_context\` for what you
   learned that the code will never say, then \`release_work\`.`;

export const SKILL_DOC = `---
name: context-shared
description: "Trigger: shared context, context board, what changed, why a module behaves this way, undocumented backend behaviour, publicar contexto, contexto compartido, qué cambió. Read the team board before asking, publish what you shipped and what the code cannot say."
---

# Shared context board

The \`context-shared\` MCP server holds two things: **cards** (durable facts a
module's consumers cannot learn from the code or the OpenAPI spec) and **change
notes** (dated accounts of what somebody shipped and what you must do about it).
Treat it as the first place to look and the last step of any non-obvious work.

## What your key decides

Your key fixes three things and the database enforces all of them: the
organization, optionally a set of projects, and whether you may write. A key
issued for specific projects does not see their siblings at all, and a read key
cannot publish, claim or report — trying costs a round trip, not a refusal you
can argue with. \`list_projects\` shows what your key actually reaches.

## Read before you ask

Before asking a teammate how a module behaves, and before assuming a spec tells
the whole story, call \`search_context\` with the question in plain prose. It
sweeps both kinds. Leave \`project\` unset to sweep the organization.

When you know something moved but not what to search for — after a deploy, or
picking up a module a teammate has been in — call \`recent_changes\`.

## Read, do not guess

\`list_cards\` is the deterministic read: \`project\`, \`module\`, \`tags\`,
\`card_key\`, \`stale_only\`, with the total next to the returned count. A card
labelled superseded has been killed by a change note — read the change, not the
card. An empty \`search_context\` reports what the scope holds and when it was last
published, so "empty board" and "your words missed" are different answers. Both
of those tools also return the result as structured data beside the prose, and
the prose is generated from it, so the two cannot disagree.

## Claim before you edit

\`whats_being_worked_on\`, then \`claim_work\` on the subject you are about to
touch, before you touch it. Subjects overlap when equal ignoring case or when one
holds the other at a \`/\` boundary. An overlap is reported, never enforced: read
it and decide. The claim expires by itself — 45 minutes by default — and
\`release_work\` only releases your own.

## Publish what you shipped

Call \`publish_change\` when you finish something other people consume.

- \`source_refs\` is the gate: at least one commit, PR, endpoint or file.
- \`do_this\` and \`do_not\` are the point. The diff shows what changed; only you
  can say what a consumer must stop doing.
- \`test_cases\` are \`{ scenario, expected }\` pairs, so a reader can verify
  rather than trust.
- \`supersedes_cards\` names the \`card_key\`s this change made stale.
- \`change_key\` names one event. A later change gets a new key.

## Publish what the code will never say

When you discover something a future caller would get wrong — an implicit
contract, a scope that is not in the type, an ordering the spec omits — call
\`publish_context\`.

- \`why_not_obvious\` is the gate, 40 characters minimum. If it can only restate
  the signature, do not publish.
- \`card_key\` is a stable slug for the fact. Republishing it updates the card.
- \`project\` is a plain name; it is created on first use. A near-miss of an
  existing name is refused — publish under the neighbour it names, or repeat
  with \`create_project: true\`.
- \`roles\` says who needs the fact — BE, FE, MB, CLOUD — and it is a label, not
  a permission. List every role it concerns; leave it off when it is not
  specific to one. A card tagged BE and FE comes back to either reader.

## Do not erase somebody else

Every publish returns a version. Hold it and send it as \`expected_updated_at\`
to have the publish refused — writing nothing, naming who won — instead of
overwriting another agent's card or note. Send one for a key that does not exist
and it is refused rather than creating it. The check is part of the write, so of
two concurrent guarded publishes exactly one wins.

## When a card is wrong

\`report_card_problem\` records that a card contradicts what you can see: the
dispute is labelled in both readings and its author can act on it. Do not
republish somebody else's fact to fix it. \`resolve_dispute\` closes the doubt and
keeps the record.

## Do not publish

As a card: anything already legible in the repository, the types, or the spec.
A board of restated signatures is worse than an empty one.

As a change note: anything you cannot anchor to a commit, PR, endpoint or file.

Every field has a ceiling and every array twenty entries; each schema states its
limit where it is enforced, so shorten what you wrote rather than dropping it.

Call \`usage_guide\` on the server for the full contract.`;
