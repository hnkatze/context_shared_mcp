-- context_shared 0005: card disputes — the reader's side of a stale card.
--
-- A card can be marked stale from one side only: a change note's
-- `supersedes_cards`, written by whoever changed the code. The party that finds
-- a card wrong is the one reading it, and until now it had nowhere to say so,
-- so cards decayed in silence. A dispute records that doubt without rewriting
-- somebody else's fact: it is its own row, it never touches the card's columns,
-- and resolving it closes the row instead of deleting it, so the board keeps
-- who raised the doubt and who settled it.

-- ---------------------------------------------------------------- card disputes

create table card_disputes (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references organizations(id) on delete cascade,
  project_id  uuid not null,
  card_key    text not null,

  -- Self-declared and unverifiable, like a claim's agent: it records who says
  -- they found the problem, not who proved it.
  reporter    text not null check (length(btrim(reporter)) between 1 and 120),

  -- A minimum, not a formality: a one-word complaint gives the card's author
  -- nothing to act on, and the board would then show doubt with no content.
  what_wrong  text not null check (length(btrim(what_wrong)) >= 10),

  evidence    text,
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text,

  -- Stored even though no tool reads it back yet: a note that is accepted and
  -- discarded is a lie about what was recorded, and an unread column is not.
  resolution_note text,

  -- Closing is accountable: a dispute cannot be settled by nobody.
  check (resolved_at is null or resolved_by is not null),

  -- A resolution note without a resolution is a record of nothing.
  check (resolution_note is null or resolved_at is not null),

  -- The same composite reference cards and change notes use: foreign keys are
  -- checked by the system and are not subject to RLS, so a dispute, its project
  -- and its card share an org regardless of what any role can see.
  foreign key (project_id, org_id)
    references projects (id, org_id) on delete cascade,

  -- A dispute hangs off a card that exists, and goes with it: doubt about a
  -- fact that is gone has no reader.
  foreign key (project_id, card_key)
    references cards (project_id, card_key) on delete cascade
);

-- The read that matters is "how many open disputes does this card have", asked
-- once per card on every list and every search. Resolved rows are history and
-- stay out of the index.
create index card_disputes_open_idx
  on card_disputes (org_id, project_id, card_key)
  where resolved_at is null;

-- ---------------------------------------------------------------- rls

alter table card_disputes enable row level security;
alter table card_disputes force row level security;

create policy card_disputes_in_org on card_disputes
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
        'grant select, insert, update, delete on card_disputes to %I', app_role);
    end if;
  end loop;
end
$grants$;
