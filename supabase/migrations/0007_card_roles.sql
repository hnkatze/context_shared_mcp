-- context_shared 0007: what a card is about.
--
-- A card says something true about a system but never said who needs to know it.
-- `module` is where the code lives, not who reads it. The role is that missing
-- dimension, and it is a label rather than a permission on purpose: an agent
-- already knows which project it is working on, and the board must not hide a BE
-- rule from the FE agent who is about to break it.
--
-- A fixed enum in a check, not a table per project: these four are stable, and a
-- configurable dimension is a new place to make typos — which this repo already
-- learned with project slugs.

alter table cards
  add column roles text[] not null default '{}';

-- '<@' reads "is contained in": every element of roles must be one of the four, and
-- the empty array passes. A card with no roles means "no role stated", which is a
-- different claim from any of the four and must stay possible.
alter table cards
  add constraint cards_roles_known
  check (roles <@ array['BE', 'FE', 'MB', 'CLOUD']::text[]);

-- The filter is an overlap ('&&'), not containment: a card tagged BE and FE has to
-- come back for either reader.
create index cards_roles_idx on cards using gin (roles);
