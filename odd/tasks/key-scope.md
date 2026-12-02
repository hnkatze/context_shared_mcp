# key-scope — one key that names its own org, project and permission

Today a key answers exactly one question: which organization. Everything else about a caller —
which project it may touch, whether it may write, whether it has expired, who issued it — is
either unknown to the database or unenforceable.

This feature makes the key carry the whole scope, and makes the database enforce it, so every tool
and every future tool inherits the narrowing without knowing it exists.

Branch: `feat/key-scope`, from `feat/structured-output` (`b24103f`), the top of the unpublished
tool chain. Stacking there rather than on `origin/development` is not a preference: the remote
development branch carries only migrations `0001`–`0003`, so a migration cut from it would be
`0004` and would collide with `0004_claims` the moment the chain lands. The cost, stated so it is
not a surprise later: this branch can only be published after the six branches under it.

## Specs

**S1.** A key names a **set** of projects: `api_key_projects (api_key_id, org_id, project_id)`,
with composite foreign keys to `api_keys (id, org_id)` and `projects (id, org_id)` — the same shape
the four child tables already use, so a key cannot be handed a project of another org, not even by
a direct insert. No project column on `api_keys`: zero, one or several is a relation, not a field.

**S2.** A key with no rows in `api_key_projects` reaches the whole organization, exactly as today.
A key with rows reaches those projects and nothing else.

**S3.** The narrowing lives in RLS, not in application queries: a single predicate
`app.project_in_scope(project_id uuid)` decides, and every table that carries a `project_id` uses
it — `projects`, `cards`, `change_notes`, `claims`, `card_disputes`. It returns true when the
transaction's project GUC is unset, which is what keeps S2 true.

**S4.** `api_keys` gains `role text not null default 'write' check (role in ('read','write'))`,
`expires_at timestamptz` (null = never) and `issued_by text not null default 'org'
check (issued_by in ('root','org'))`.

**S5.** The scope arrives as one value. `app.resolve_api_key_scope(raw_token text)` returns
`table (org_id uuid, api_key_id uuid, project_ids uuid[], role text)`, marks `last_used_at`, and
returns nothing for an unknown, revoked or expired key. `app.resolve_api_key` keeps its current
signature and behaviour, delegating to the new function, so nothing that exists breaks.

**S6.** `withTenant` sets the org, the project and the role in the same transaction, so no read
path can see a scope different from the one the text is rendered from.

**S7.** An expired or revoked key is indistinguishable from an unknown one: 401, same body, no
hint that the key was once valid.

**S8.** A `read` key cannot write. Every write tool refuses before touching the database, with a
message that names the key's role and what to ask for. Hiding the tool is not enforcement.

**S9.** No MCP tool creates a project, and publishing never does it implicitly: `publish_context`
and `publish_change` into a name the board does not have are refused, naming the nearest existing
slugs. Projects are created in the panel, by a human. A caller that types `Zzyzx Unrelated` still
lands in `zzyzx-unrelated`: requiring an existing project is not a reason to demand a slug.

**S10.** A key with no scope behaves exactly as it does today: same org, same rows, same 401s,
same `last_used_at` update. That equivalence is the regression guard for the whole feature.

**S11.** Identity is per organization, not per person: `app.org_credentials` (org_id,
password_hash) in the `app` schema with no RLS, reachable only through SECURITY DEFINER functions
— the pattern `0003_oauth.sql` established. There are no user accounts: the super admin creates
an organization and its shared password together (`app.create_organization`), rotates it
(`app.set_org_password`), and everyone else enters with that organization's id plus the password.

**S12.** Migration `0006` ships with `supabase/tests/0006_key_scope_test.sql`, owning its own role
and slug prefix (`1212…`/`1313…`), and both `scripts/db-test.sh` and `npm test` stay green.

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S1-S5, S11, S12 | inline (migration 0006 + its SQL test) | `17f6573` |
| T2 | S6, S8 | inline (mcp: pool, http, server, oauth) | `255edea` |
| T3 | S9 | inline (implicit creation removed; no tool) | `1f00134` |
| T4 | S4, S5, S8 | inline (README + usage guide) | — |

The panel side of S11 (login against `app.users`, org from membership instead of `PANEL_ORG_ID`,
key issuance with project/role/expiry) is its own feature document in `context_shared_web`, with
its own branch. It is not tracking here.

## Log

**L1** user: "Quiero agregar algo mas para filtrar los proyectos de los usuarios, por ejemplo
organizaciones, pero ocupo organizar los usuarios de alguna forma, y que ellos que pertenecen a una
organizacion pueden gestionar proyectos desde ahi, el metodo del mcp seria siempre los mismo
customheader asi filtraremos todos, donde escribe y eso, y esa key deberia llevar todos esos datos
clave me explico ?"

**L2** user decisions, verbatim from the choices offered:
1. "Varias organizaciones por usuario" — a memberships table, not `users.org_id`.
2. "Sí: la key puede acotarse a un proyecto".
3. "Panel y también el MCP (create_project)".
4. "Rol lectura/escritura", "Vencimiento", "Quién la emitió" — all three on the key.

**L3** survey of the existing enforcement (`path:line` verified, not assumed):
- Seven policies, all `FOR ALL`, all `org_id = app.current_org_id()`; six tables `force`d.
  `api_keys` is the one deliberately unforced table, because `resolve_api_key` must read it before
  any tenant exists (`0001_init.sql:190-195`).
- `app.resolve_api_key(text) returns uuid` — org only, SECURITY DEFINER,
  `set search_path = public, pg_temp` (`0001_init.sql:68-79`).
- `app.resolve_api_key_ref(text) returns table (org_id, api_key_id)` already exists for OAuth
  (`0003_oauth.sql:31-41`), so "the key resolves a richer scope" is an extension of a pattern in
  use, not a new idea.
- `projects.ts:91-94`, `:136-139`, `:171-176` and the panel's `listApiKeys` carry **no `org_id`
  predicate** — they rely entirely on the GUC being set in the same transaction. Any new lookup
  that runs outside `withTenant` reads across orgs. This is why S5 puts the scope in one function.
- Grants are blanket: `grant execute on all functions in schema app` (`dev_seed.sql:18`,
  `README.md:82`), so a new definer function is reachable by the app roles without a new grant.
- `context_app` (the `nobypassrls` role) is created by hand per `README.md:78-79`; no script in the
  repo creates it, and `db-test.sh` never runs the seed.

**L4** decision: the `context_shared_web` half is split out. It changes the identity model of the
panel (a shared password today, `auth.ts:96-100`, whose cookie carries only `{exp}`) and would
double the review surface of a migration that security depends on.
**L5** correction: the branch was first cut from `origin/development` and re-cut onto
`feat/structured-output` once `ls supabase/migrations` showed the remote development branch stops at
`0003`. Migration and test are one unit (T1), not two: a migration without its own test is not
reviewable.

**L6** user: "Yo tengo super admin, entro y creo las organizaciones cada organizacion tiene un id,
los que pueden ver el board web entran con una constrasena y ese id, que los gestionare desde mi
super admin claro"

This supersedes decision 1 of L2 and the whole of the users/memberships model:
- **No user accounts.** `app.users` and `app.org_members` are gone from the migration, replaced by
  `app.org_credentials`.
- **The session is an organization, not a person.** One shared password per organization, keyed by
  the organization id the super admin shows to whoever needs it.
- **`created_by uuid` becomes `issued_by text`** (`root` or `org`). With no accounts there is
  nobody to point at; recording which of the two sessions issued a key is the whole of the
  attribution that survives. This is an honest reduction of S4, not a renaming.
- S11 was rewritten; migration 0006 and its test were rewritten with it.

**L7** evidence, after the rewrite: `bash scripts/db-test.sh` green on all six suites; the new
suite proven to fail for the right reason by sabotage — removing `app.project_in_scope(project_id)`
from the `cards` policy made it die with "project key saw 3 cards, expected 1", restoring it went
back to green; `bash scripts/dev-up.sh` + `cd mcp && npm test` green, including the OAuth e2e set.

**L8** `app.create_organization` moves the transaction's tenant to the row it inserts, because
`organizations` carries FORCE RLS, which binds the table owner too. Discovered while writing it,
not by running it: half of the design is knowing which roles a policy actually constrains.

**L9** user, on the shape of the whole board: "Yo pensaria que normal, en lugar de varias
organizaciones, serian varios proyectos, el rol es indiferente, porque el agente determinaria de que
proyecto esta trbajando, osea no publicaria o no deberia publicar algo de BE si estoy trabajando con
angular por ejemplo, lo haria si las solicitudes son para BE u otro lado pero habria un espacio para
solicitudes, consultas y eso, seria un board pero agentico es lo que quiero"

What that settled:
- **A key spans several projects of ONE organization**, never several organizations. This replaced
  `api_keys.project_id` with `api_key_projects` and turned the project GUC into a set
  (`app.current_project_ids`). The five policies did not move: they all call the one predicate.
  Had the narrowing been written per query, this change would have touched every tool.
- **The card's role is a label, not a permission.** BE / FE / MB / CLOUD say what a fact is about;
  the agent already knows which project it is working on, so the key does not need to carry it.
- **Several roles per card** (`text[]`, GIN + `&&`), with **one fixed enum** in a check constraint
  rather than a per-project table. Tracked as its own feature (`card-roles`), not here.
- **A space for requests and questions** is new behaviour, not a dimension: it gets its own feature
  document and its own decisions (who answers, whether it expires, whether the other side sees it).

**L11** the OAuth path carries the same scope: `app.oauth_access_scope` reads the key the token was minted from and answers with its projects and role, so a token is never wider than its key. Without it, a project-scoped key would have authorized an org-wide connector — the one place where two paths into the same board could disagree.

**L10** the read/write role is now enforced in the database, not only in the server: every write
check adds `app.current_key_role() is distinct from 'read'`, so a read key cannot write even if a
future tool forgets to ask. Both new guarantees were proven red by sabotage before being trusted.

**L12** user, reversing decision 3 of L2: "No podria el mcp crear proyectos, no deberia".

What that turned out to mean, and it was more than dropping a planned tool: `publish_context` and
`publish_change` created a project on first use, so the MCP already created them — just without
saying so. The directory was a side effect of whatever name an agent typed. Removed with
`resolveProject`, `ConfusableProjectError`, `UnusableProjectNameError` and the `create_project` flag,
and a test asserts the flag cannot bring it back.

The other half of the decision lives in the panel: `/projects` gained creation, and asks before
accepting a near-duplicate of an existing slug, because only the operator knows whether `checkouts`
is a typo or a deliberate split.

**L13** `requireExistingProject` had a latent bug that only mattered once it became the only way in:
it looked the project up by the raw string and used the slugified form only for suggestions, so
"Checkout" never found `checkout`. Fixed while taking over the path; the e2e now covers the
human-typed name.
