-- context_shared 0006: the API key carries its own scope.
--
-- Until now a key answered exactly one question — which organization — and
-- nothing else about the caller was knowable. This migration makes the key carry
-- the projects it may touch, whether it may write, when it expires and which
-- session issued it, and pushes the narrowing into RLS so every tool inherits it,
-- including tools that do not exist yet.
--
-- The unit is a SET of projects, not one project and not several organizations:
-- a developer holds one organization but may work across several of its projects,
-- and one key asking for all of them is the honest shape. Keeping the organization
-- single is what lets the tenant stay a single value.

-- ---------------------------------------------------------------- the project GUCs
--
-- Same shape as app.current_org_id(): transaction-scoped, and unset means "no
-- narrowing". That null case is the whole difference between an org-wide key and a
-- key scoped to projects, and it is what keeps every existing key behaving as
-- before. The set is carried as comma-separated uuids because a GUC is a string;
-- parsing lives here so no caller has to know that.

create or replace function app.current_project_ids()
returns uuid[]
language sql
stable
as $$
  select case
           when nullif(current_setting('app.current_project_ids', true), '') is null then null
           else string_to_array(current_setting('app.current_project_ids', true), ',')::uuid[]
         end
$$;

-- 'read' or 'write'. Kept apart from the card's role labels (BE, FE, MB, CLOUD):
-- this one is a permission, those are subjects.
create or replace function app.current_key_role()
returns text
language sql
stable
as $$
  select nullif(current_setting('app.current_key_role', true), '')
$$;

-- One predicate for every policy that can carry a project. Written once on
-- purpose: a second copy is a second chance to get the null case wrong, and a
-- wrong null case is a key that silently sees the whole organization. Because the
-- narrowing is here and nowhere else, going from one project to several is a
-- change to this function alone — the five policies below do not move.
create or replace function app.project_in_scope(p_project_id uuid)
returns boolean
language sql
stable
as $$
  select app.current_project_ids() is null
      or p_project_id = any (app.current_project_ids())
$$;

-- ---------------------------------------------------------------- the panel's identity
--
-- There is no per-person account, and none is wanted: the operator runs one super
-- admin, creates the organizations, and hands each organization one shared password.
-- Whoever holds an organization's id and its password reads that organization's
-- board and nothing else. The credential is therefore per organization — which is
-- already the unit of tenancy — instead of per head.
--
-- The table lives in schema app for the reason 0003_oauth.sql gives: the dev seed
-- grants on every table in schema public, so a password hash must not live there.
-- No RLS either — no role that RLS could constrain can read it, and the only way in
-- is the definer function below.

create table app.org_credentials (
  org_id        uuid primary key references public.organizations(id) on delete cascade,
  password_hash text not null,
  updated_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------- what a key carries
--
-- No project column here: a key names zero, one or several projects, which is a
-- relation and not a field. Zero rows in api_key_projects means the whole
-- organization, which is what every key issued before this migration means, and the
-- default is therefore not "some project".

alter table api_keys
  add column role       text not null default 'write',
  add column expires_at timestamptz,
  add column issued_by  text not null default 'org';

alter table api_keys
  add constraint api_keys_role_check check (role in ('read', 'write')),
  -- Not "who": there are no accounts to point at. This is the whole of the
  -- attribution available — issued from the super admin, or from an org session.
  add constraint api_keys_issued_by_check check (issued_by in ('root', 'org')),
  -- Referenced by api_key_projects as a composite foreign key.
  add constraint api_keys_id_org_key unique (id, org_id);

create table api_key_projects (
  api_key_id  uuid not null,
  org_id      uuid not null,
  project_id  uuid not null,
  primary key (api_key_id, project_id),

  -- Both foreign keys are composite and carry org_id, so a key cannot be handed a
  -- project of another organization even by a direct insert. Foreign keys are
  -- checked by the system and are not subject to RLS.
  foreign key (api_key_id, org_id) references api_keys (id, org_id) on delete cascade,
  foreign key (project_id, org_id) references projects (id, org_id) on delete cascade
);

create index api_key_projects_project_idx on api_key_projects (project_id);

-- Enabled but not forced, exactly like api_keys and for the same reason: the
-- resolution function runs as the owner and must read these rows before any tenant
-- is known. Everyone else is confined to their own organization.
alter table api_key_projects enable row level security;

create policy api_key_projects_in_org on api_key_projects
  for all
  using (org_id = app.current_org_id())
  with check (org_id = app.current_org_id());

-- ---------------------------------------------------------------- resolution
--
-- The scope arrives as one row, always from the same place. app.resolve_api_key
-- keeps its signature and delegates: the stdio transport and the OAuth consent page
-- both call it directly, and a second meaning for the same name is how tenant bugs
-- are born.
--
-- Expiry and revocation are one condition, not two checks in two callers: a key that
-- has expired resolves to nothing, exactly like a key that never existed.
--
-- plpgsql rather than sql because the project set is a second read, and an UPDATE's
-- RETURNING cannot aggregate over another table.

create or replace function app.resolve_api_key_scope(raw_token text)
returns table (org_id uuid, api_key_id uuid, project_ids uuid[], role text)
language plpgsql
volatile
security definer
set search_path = public, app, pg_temp
as $$
declare
  found_key record;
  ids       uuid[];
begin
  update api_keys
     set last_used_at = now()
   where key_hash = encode(sha256(convert_to(raw_token, 'utf8')), 'hex')
     and revoked_at is null
     and (expires_at is null or expires_at > now())
  returning api_keys.id, api_keys.org_id, api_keys.role into found_key;

  if not found then
    return;
  end if;

  select array_agg(kp.project_id order by kp.project_id)
    into ids
    from api_key_projects kp
   where kp.api_key_id = found_key.id;

  return query select found_key.org_id, found_key.id, ids, found_key.role;
end
$$;

create or replace function app.resolve_api_key(raw_token text)
returns uuid
language sql
volatile
security definer
set search_path = public, pg_temp
as $$
  select scope.org_id from app.resolve_api_key_scope(raw_token) as scope
$$;

-- ---------------------------------------------------------------- policies
--
-- Only the tables that carry a project can be narrowed by one. api_keys and
-- api_key_projects stay org-level: they are read before any tenant exists, and a
-- key never manages keys.
--
-- The write check also refuses a `read` key, so read-only is a database guarantee
-- and not a promise the server makes about itself.

drop policy projects_in_org on projects;
create policy projects_in_org on projects
  for all
  using (org_id = app.current_org_id() and app.project_in_scope(id))
  with check (
    org_id = app.current_org_id()
    and app.project_in_scope(id)
    and app.current_key_role() is distinct from 'read'
  );

drop policy cards_in_org on cards;
create policy cards_in_org on cards
  for all
  using (org_id = app.current_org_id() and app.project_in_scope(project_id))
  with check (
    org_id = app.current_org_id()
    and app.project_in_scope(project_id)
    and app.current_key_role() is distinct from 'read'
  );

drop policy change_notes_in_org on change_notes;
create policy change_notes_in_org on change_notes
  for all
  using (org_id = app.current_org_id() and app.project_in_scope(project_id))
  with check (
    org_id = app.current_org_id()
    and app.project_in_scope(project_id)
    and app.current_key_role() is distinct from 'read'
  );

drop policy claims_in_org on claims;
create policy claims_in_org on claims
  for all
  using (org_id = app.current_org_id() and app.project_in_scope(project_id))
  with check (
    org_id = app.current_org_id()
    and app.project_in_scope(project_id)
    and app.current_key_role() is distinct from 'read'
  );

drop policy card_disputes_in_org on card_disputes;
create policy card_disputes_in_org on card_disputes
  for all
  using (org_id = app.current_org_id() and app.project_in_scope(project_id))
  with check (
    org_id = app.current_org_id()
    and app.project_in_scope(project_id)
    and app.current_key_role() is distinct from 'read'
  );

-- ---------------------------------------------------------------- the panel's way in
--
-- An organization session knows one id and one password. The super admin knows
-- neither until it creates the organization. Both need to reach data the policies
-- hide, so both come through SECURITY DEFINER functions instead of a wider policy.

-- Returns the stored hash, or nothing. The caller compares; this function never
-- decides whether a login succeeded.
create or replace function app.panel_org_credentials(p_org_id uuid)
returns table (org_id uuid, password_hash text)
language sql
stable
security definer
set search_path = app, public, pg_temp
as $$
  select c.org_id, c.password_hash
    from app.org_credentials c
   where c.org_id = p_org_id
$$;

-- Creating an organization is the one write that cannot happen under a tenant,
-- because the row it creates IS the tenant. organizations carries FORCE row level
-- security, which binds even the table owner, so this function moves the
-- transaction's tenant to the row it is about to insert. Deliberate and
-- transaction-local: the panel gets a connection per request, and nothing else in
-- that request may assume the tenant it had before.
--
-- Organization and credential are inserted together: an organization nobody can
-- enter is not a created organization, it is half of one.
create or replace function app.create_organization(
  p_slug          text,
  p_name          text,
  p_password_hash text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, app, pg_temp
as $$
declare
  new_id uuid := gen_random_uuid();
begin
  perform set_config('app.current_org_id', new_id::text, true);

  insert into organizations (id, slug, name) values (new_id, p_slug, p_name);
  insert into app.org_credentials (org_id, password_hash) values (new_id, p_password_hash);

  return new_id;
end
$$;

-- ---------------------------------------------------------------- the same scope through oauth
--
-- An OAuth access token is minted from an api key, so it carries that key's scope
-- and nothing wider. app.oauth_resolve_access answers the org alone, which was the
-- whole question when a key had no other dimension; this one answers the same
-- question with the projects and the role, read off the key the token came from.
--
-- It replaces, not widens: the expiry and revocation conditions are the same two
-- the other path enforces.

create or replace function app.oauth_access_scope(p_access_hash text, p_resource text)
returns table (org_id uuid, project_ids uuid[], role text)
language plpgsql
volatile
security definer
set search_path = app, public, pg_temp
as $$
declare
  found_token record;
  ids         uuid[];
begin
  update app.oauth_tokens t
     set last_used_at = now()
    from api_keys k
   where t.access_hash = p_access_hash
     and t.resource = p_resource
     and t.revoked_at is null
     and t.access_expires_at > now()
     and k.id = t.api_key_id
     and k.revoked_at is null
     and (k.expires_at is null or k.expires_at > now())
  returning t.org_id, k.id, k.role into found_token;

  if not found then
    return;
  end if;

  select array_agg(kp.project_id order by kp.project_id)
    into ids
    from api_key_projects kp
   where kp.api_key_id = found_token.id;

  return query select found_token.org_id, ids, found_token.role;
end
$$;

-- Rotating the shared password is the super admin's job and must not need SQL.
create or replace function app.set_org_password(p_org_id uuid, p_password_hash text)
returns boolean
language plpgsql
volatile
security definer
set search_path = app, public, pg_temp
as $$
begin
  update app.org_credentials
     set password_hash = p_password_hash,
         updated_at = now()
   where org_id = p_org_id;

  return found;
end
$$;
