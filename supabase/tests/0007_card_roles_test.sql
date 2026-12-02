-- Behaviour tests for card roles: the enum is closed, a card may carry several, a
-- card may carry none, and the overlap filter answers what each reader needs. Every
-- assertion raises, so psql -v ON_ERROR_STOP=1 turns a broken guarantee into a
-- non-zero exit code.
--
-- Self-contained: its own orgs, its own projects and its own application role. Ids
-- live in the 1414/1515 families, reserved for this suite.

\set ORG_A '14141414-1414-1414-1414-141414141414'
\set ORG_B '15151515-1515-1515-1515-151515151515'
\set PROJ_A '14141414-0000-0000-0000-000000000001'
\set PROJ_B '15151515-0000-0000-0000-000000000001'

insert into organizations (id, slug, name) values
  (:'ORG_A', 'roles-a', 'Roles A'),
  (:'ORG_B', 'roles-b', 'Roles B');

insert into projects (id, org_id, slug, name) values
  (:'PROJ_A', :'ORG_A', 'gateway', 'Gateway'),
  (:'PROJ_B', :'ORG_B', 'ledger', 'Ledger');

-- Three shapes on purpose: a card for two readers, a card for one, and a card that
-- states no role at all.
insert into cards (org_id, project_id, module, card_key, summary, why_not_obvious, author, roles)
values
  (:'ORG_A', :'PROJ_A', 'rounding', 'rounding-rule',
   'Amounts round half to even',
   'The spec says round, but the ledger rounds half to even per line, so a total read from the API can differ from the invoice by a cent.',
   'be-dev', array['BE', 'FE']),
  (:'ORG_A', :'PROJ_A', 'deploy', 'deploy-window',
   'Deploys stop at noon on Fridays',
   'The pipeline accepts the push and parks it, so a Friday deploy that looks green has not reached production until Monday morning.',
   'cloud-dev', array['CLOUD']),
  (:'ORG_A', :'PROJ_A', 'legacy', 'legacy-note',
   'Nobody has claimed this fact',
   'It is here to prove that a card with no roles is still a valid card and is not silently attributed to any role.',
   'be-dev', array[]::text[]),
  (:'ORG_B', :'PROJ_B', 'ledger', 'other-org-fact',
   'The other organization has its own roles',
   'This card exists so the overlap filter is shown to run inside the tenant and not across every organization.',
   'be-dev', array['BE']);

-- ---------------------------------------------------------------- the vocabulary is closed

do $$
begin
  begin
    insert into cards (org_id, project_id, module, card_key, summary, why_not_obvious, author, roles)
    values ('14141414-1414-1414-1414-141414141414', '14141414-0000-0000-0000-000000000001',
            'x', 'bad-role-1', 'A card claiming a role that does not exist',
            'This row must never exist: the role vocabulary is a closed set of four.',
            'be-dev', array['MOBILE']);
    raise exception 'a card was allowed to claim a role outside the vocabulary';
  exception when check_violation then null;
  end;

  -- Case matters: 'be' is not 'BE', and a silent fold would make the filter lie.
  begin
    insert into cards (org_id, project_id, module, card_key, summary, why_not_obvious, author, roles)
    values ('14141414-1414-1414-1414-141414141414', '14141414-0000-0000-0000-000000000001',
            'x', 'bad-role-2', 'A card claiming the role in the wrong case',
            'This row must never exist: the enum is stored as written and compared as written.',
            'be-dev', array['be']);
    raise exception 'a card was allowed to claim a role in the wrong case';
  exception when check_violation then null;
  end;

  -- One valid and one invalid is still refused: no partial acceptance.
  begin
    insert into cards (org_id, project_id, module, card_key, summary, why_not_obvious, author, roles)
    values ('14141414-1414-1414-1414-141414141414', '14141414-0000-0000-0000-000000000001',
            'x', 'bad-role-3', 'A card claiming one good role and one bad one',
            'This row must never exist: the check is over the whole array, not its first element.',
            'be-dev', array['BE', 'QA']);
    raise exception 'a card was allowed to smuggle an invalid role beside a valid one';
  exception when check_violation then null;
  end;
end $$;

-- ---------------------------------------------------------------- stored shape

do $$
declare r text[];
begin
  select roles into r from cards where card_key = 'rounding-rule';
  if r <> array['BE', 'FE'] then raise exception 'a two-role card stored %, expected BE and FE', r; end if;

  select roles into r from cards where card_key = 'legacy-note';
  if r <> array[]::text[] then raise exception 'a card with no roles stored %', r; end if;
end $$;

-- ---------------------------------------------------------------- the application role

create role roles_app nologin;
grant usage on schema public, app to roles_app;
grant select, insert, update, delete on all tables in schema public to roles_app;
grant execute on all functions in schema app to roles_app;

set role roles_app;
select set_config('app.current_org_id', :'ORG_A', false);

-- ---------------------------------------------------------------- the overlap filter

do $$
declare n int;
begin
  -- One role: only the card that carries it.
  select count(*) into n from cards where roles && array['FE']::text[];
  if n <> 1 then raise exception 'the FE filter saw % cards, expected 1', n; end if;

  select count(*) into n from cards where roles && array['CLOUD']::text[];
  if n <> 1 then raise exception 'the CLOUD filter saw % cards, expected 1', n; end if;

  -- Two roles in the filter: either is enough.
  select count(*) into n from cards where roles && array['BE', 'CLOUD']::text[];
  if n <> 2 then raise exception 'the BE-or-CLOUD filter saw % cards, expected 2', n; end if;

  -- A card with several roles is found by each of them, which is the whole point of
  -- the array.
  select count(*) into n from cards where roles && array['BE']::text[] and card_key = 'rounding-rule';
  if n <> 1 then raise exception 'a two-role card was invisible to one of its own roles'; end if;

  -- An empty filter is not "no filter": it matches nothing. The tool layer must
  -- therefore drop the parameter rather than send an empty array.
  select count(*) into n from cards where roles && array[]::text[];
  if n <> 0 then raise exception 'an empty role filter matched % cards', n; end if;

  -- No filter at all still sees every card of the tenant, including the one with no
  -- role. That is the regression guard for the read tools.
  select count(*) into n from cards;
  if n <> 3 then raise exception 'with no filter the tenant saw % cards, expected 3', n; end if;

  -- The filter runs inside the tenant: the other organization's BE card is not here.
  select count(*) into n from cards where roles && array['BE']::text[];
  if n <> 1 then raise exception 'the BE filter reached across organizations, saw %', n; end if;
end $$;
