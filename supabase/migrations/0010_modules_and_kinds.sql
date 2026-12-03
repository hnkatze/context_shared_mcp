-- context_shared 0010: a module is a thing, and a card says what kind it is.
--
-- Two halves of one question -- what a card is. `module` was text the publisher typed,
-- so `checkout` and `Checkout` were two modules, none could be listed or renamed, and a
-- module with no cards simply did not exist. `kind` did not exist either: a non-functional
-- rule and a gotcha were the same undifferentiated row.
--
-- THE CONSTRAINT THAT SHAPES THIS: cards.search_vector is a generated column, and a
-- generated column cannot read another table. If the module name lived only in `modules`,
-- searching by module name would stop matching, and that is most of what the board is for.
-- So the name stays denormalised on the card and `module_id` carries the integrity.

-- ---------------------------------------------------------------- modules

create table modules (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references organizations(id) on delete cascade,
  project_id  uuid not null,

  slug        text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  name        text not null,

  created_at  timestamptz not null default now(),

  unique (project_id, slug),

  -- Referenced by cards as a composite foreign key, so a card cannot use a module that
  -- belongs to another project or organization.
  unique (id, project_id, org_id),

  foreign key (project_id, org_id)
    references projects (id, org_id) on delete cascade
);

create index modules_project_idx on modules (org_id, project_id);

alter table modules enable row level security;
alter table modules force row level security;

create policy modules_in_org on modules
  for all
  using (org_id = app.current_org_id() and app.project_in_scope(project_id))
  with check (
    org_id = app.current_org_id()
    and app.project_in_scope(project_id)
    and app.current_key_role() is distinct from 'read'
  );

-- ---------------------------------------------------------------- the backfill, before any constraint

alter table cards add column module_id uuid;
alter table cards add column kind text not null default 'fact';

-- The same normalisation toSlug() does in the application, in SQL: lowercase, runs of
-- anything that is not a letter or digit collapsed to one dash, no leading or trailing dash.
create or replace function app.module_slug(raw text)
returns text
language sql
immutable
as $$
  select trim(both '-' from lower(regexp_replace(btrim(raw), '[^a-zA-Z0-9]+', '-', 'g')))
$$;

-- One module per (project, normalised module). The display name is the spelling that appears
-- most often, with ties broken alphabetically, so a board with four `Checkout` and one
-- `checkout` keeps `Checkout`.
with spellings as (
  select org_id,
         project_id,
         app.module_slug(module) as slug,
         module                  as spelling,
         count(*)                as occurrences
    from cards
   group by org_id, project_id, app.module_slug(module), module
),
chosen as (
  select distinct on (org_id, project_id, slug)
         org_id, project_id, slug, spelling as name
    from spellings
   order by org_id, project_id, slug, occurrences desc, spelling
)
insert into modules (org_id, project_id, slug, name)
select org_id, project_id, slug, name from chosen;

update cards c
   set module_id = m.id
  from modules m
 where m.project_id = c.project_id
   and m.slug = app.module_slug(c.module);

-- The text is the input everywhere; the row is derived. A publisher writes `module` and the
-- database keeps the registry honest -- including the spelling, so every card of one module shows
-- the same name and a rename needs no second write from any caller.
-- THE RULE THAT SEPARATES TWO THINGS THAT LOOK ALIKE: "the module was renamed" and "this card
-- belongs to another module" are both a change to the same text column. The slug is what tells
-- them apart. A module is identified by its id; its slug is derived from its name, so renaming
-- re-derives the slug and every card that names it lands on the same row. A card whose text
-- derives a different slug has moved to that module, creating it if it did not exist.
create or replace function app.sync_card_module()
returns trigger
language plpgsql
as $$
declare
  current_slug text;
  current_name text;
  target_id    uuid;
  target_name  text;
begin
  if new.module_id is not null then
    select m.slug, m.name into current_slug, current_name
      from modules m
     where m.id = new.module_id;

    if current_slug is not null and app.module_slug(new.module) = current_slug then
      -- Still the same module: adopt the registry's spelling, so a rename shows up on every
      -- card without any caller having to write it twice.
      new.module := current_name;
      return new;
    end if;
  end if;

  insert into modules (org_id, project_id, slug, name)
  values (new.org_id, new.project_id, app.module_slug(new.module), btrim(new.module))
  -- The no-op update is how an insert-or-select returns the existing row's id.
  on conflict (project_id, slug) do update set name = modules.name
  returning id, name into target_id, target_name;

  new.module_id := target_id;
  new.module    := target_name;
  return new;
end
$$;

create trigger cards_sync_module
  before insert or update of module on cards
  for each row execute function app.sync_card_module();

-- Only now, with every card pointed at a module, does the column become not null.
alter table cards alter column module_id set not null;

alter table cards
  add constraint cards_module_fk
  foreign key (module_id, project_id, org_id)
    references modules (id, project_id, org_id) on delete cascade;

create index cards_module_id_idx on cards (org_id, module_id);

-- ---------------------------------------------------------------- the kind

-- 'fact' is what every card written before this migration means: a true thing about the
-- system that is not a rule, a use case, a decision or a gotcha.
alter table cards
  add constraint cards_kind_known
  check (kind in ('fact', 'rule', 'use_case', 'decision', 'gotcha'));

-- ---------------------------------------------------------------- what stays, and why
--
-- cards.module is NOT dropped. It is the denormalised name that search_vector is generated
-- from, and the column a reader sees. Every write sets both it and module_id; renaming a
-- module updates the cards in the same transaction. The duplication is the price of the
-- generated column, and it is written down here so nobody normalises it away.
comment on column cards.module is
  'Denormalised module name: search_vector is generated from it and a generated column cannot '
  'join. cards.module_id carries the integrity; both are written together, never separately.';
