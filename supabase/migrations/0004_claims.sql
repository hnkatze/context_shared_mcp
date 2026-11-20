-- context_shared 0004: claims — who is working on what, right now.
--
-- A card states a durable fact and a change note records something that already
-- happened. Neither can answer the question two agents ask before they start:
-- is somebody already in this file? A claim answers it, and it expires on its
-- own, because coordination state that outlives its holder is a lie the board
-- would then have to keep repeating.

-- ---------------------------------------------------------------- claims

create table claims (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references organizations(id) on delete cascade,
  project_id  uuid not null,

  -- Free text on purpose: a module name, a directory, a file and a ticket all
  -- describe a subject, and the board has no business enumerating them.
  subject     text not null check (length(btrim(subject)) between 1 and 200),

  -- Self-declared and unverifiable. A claim records who says they hold it, not
  -- who proved it: the board cannot see an editor.
  agent       text not null check (length(btrim(agent)) between 1 and 120),

  note        text,
  claimed_at  timestamptz not null default now(),
  expires_at  timestamptz not null,

  check (expires_at > claimed_at),

  -- The same composite reference the cards table uses: foreign keys are checked
  -- by the system and are not subject to RLS, so a claim and its project share
  -- an org regardless of what any role can see.
  foreign key (project_id, org_id)
    references projects (id, org_id) on delete cascade
);

-- One live claim per subject and holder. The expression index is what lets the
-- repository extend a claim with `on conflict` instead of reading first, and it
-- folds case so "OAuth" and "oauth" cannot become two holders of one file.
create unique index claims_holder_idx
  on claims (project_id, lower(subject), lower(agent));

create index claims_active_idx on claims (org_id, project_id, expires_at);

-- The one rule worth encoding next to the data: which live claims overlap this
-- subject. Both callers read it from here — the repository to report a
-- conflict, the tests to prove the rule — so the rule cannot drift from its
-- own evidence.
create function app.claim_conflicts(
  p_project_id uuid,
  p_subject    text,
  p_agent      text
)
returns setof claims
language sql
stable
as $$
  select *
    from claims c
   where c.project_id = p_project_id
     and c.expires_at > now()
     and lower(c.agent) <> lower(p_agent)
     and (
           lower(c.subject) = lower(p_subject)
        or starts_with(lower(p_subject), lower(c.subject) || '/')
        or starts_with(lower(c.subject), lower(p_subject) || '/')
     )
   order by c.expires_at
$$;

-- ---------------------------------------------------------------- rls

alter table claims enable row level security;
alter table claims force row level security;

create policy claims_in_org on claims
  for all using (org_id = app.current_org_id())
  with check (org_id = app.current_org_id());

-- ---------------------------------------------------------------- grants

-- `grant ... on all tables in schema public` is a point-in-time grant: it does
-- not reach a table created after it ran. Without this block the application
-- role meets a permission error where it used to meet an empty board, and only
-- on the new tool. The roles are named explicitly and skipped when absent, so
-- this migration applies unchanged to a dev database and to a deployment.
do $grants$
declare
  app_role text;
begin
  foreach app_role in array array['context_app', 'mcp_app'] loop
    if exists (select 1 from pg_roles where rolname = app_role) then
      execute format(
        'grant select, insert, update, delete on claims to %I', app_role);
      execute format(
        'grant execute on function app.claim_conflicts(uuid, text, text) to %I',
        app_role);
    end if;
  end loop;
end
$grants$;
