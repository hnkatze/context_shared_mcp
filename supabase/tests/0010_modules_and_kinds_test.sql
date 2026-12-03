-- Behaviour tests for modules as a table and for the kind a card declares. Every assertion
-- raises, so psql -v ON_ERROR_STOP=1 turns a broken guarantee into a non-zero exit code.
--
-- Self-contained: its own orgs, its own projects, its own role. Ids live in the 1818/1919
-- families, reserved for this suite.

\set ORG_M '18181818-1818-1818-1818-181818181818'
\set ORG_N '19191919-1919-1919-1919-191919191919'
\set PROJ_M '18181818-0000-0000-0000-000000000001'
\set PROJ_N '19191919-0000-0000-0000-000000000001'

insert into organizations (id, slug, name) values
  (:'ORG_M', 'modules-a', 'Modules A'),
  (:'ORG_N', 'modules-b', 'Modules B');

insert into projects (id, org_id, slug, name) values
  (:'PROJ_M', :'ORG_M', 'gateway', 'Gateway'),
  (:'PROJ_N', :'ORG_N', 'ledger', 'Ledger');

-- ---------------------------------------------------------------- the normalisation is the migration's

do $$
begin
  if app.module_slug('Checkout') <> 'checkout' then
    raise exception 'module_slug did not lowercase: %', app.module_slug('Checkout');
  end if;
  if app.module_slug('  order  history ') <> 'order-history' then
    raise exception 'module_slug did not collapse runs: %', app.module_slug('  order  history ');
  end if;
  if app.module_slug('--payments--') <> 'payments' then
    raise exception 'module_slug left the edges: %', app.module_slug('--payments--');
  end if;
end $$;

-- ---------------------------------------------------------------- a module belongs to a project

insert into modules (org_id, project_id, slug, name) values
  (:'ORG_M', :'PROJ_M', 'payments', 'Payments'),
  (:'ORG_N', :'PROJ_N', 'payroll', 'Payroll');

-- The trigger derives the module from the text, so a card can never carry a module of another
-- project by naming one: the row it points at is the one it created, or found, inside its own.
do $$
declare derived uuid;
declare expected uuid;
begin
  insert into cards (org_id, project_id, module, card_key, summary, why_not_obvious, author, kind)
  values ('18181818-1818-1818-1818-181818181818', '18181818-0000-0000-0000-000000000001',
          'Payments', 'trigger-derives-module', 'The trigger derives the module row',
          'Inserted here to prove that the module comes from the text a publisher writes and never from the caller.',
          'be-dev', 'fact');

  select module_id into derived from cards where card_key = 'trigger-derives-module';
  select id into expected from modules
   where org_id = '18181818-1818-1818-1818-181818181818' and slug = 'payments';
  if derived is distinct from expected then
    raise exception 'the card was not attached to its own project module';
  end if;

  -- The composite foreign key is still there for a writer that names module_id itself and so
  -- never fires the trigger.
  begin
    update cards
       set module_id = (select id from modules
                         where org_id = '19191919-1919-1919-1919-191919191919' and slug = 'payroll')
     where card_key = 'trigger-derives-module';
    raise exception 'a card was allowed to point at another organization''s module';
  exception
    when foreign_key_violation or insufficient_privilege then null;
  end;
end $$;

-- Two modules with the same slug in one project: refused.
do $$
begin
  insert into modules (org_id, project_id, slug, name)
  values ('18181818-1818-1818-1818-181818181818', '18181818-0000-0000-0000-000000000001',
          'payments', 'Payments again');
  raise exception 'a duplicate module slug was accepted inside one project';
exception
  when unique_violation then null;
end $$;

-- The same slug in a different project is a different module: that is the point of scoping it.
insert into modules (org_id, project_id, slug, name)
values (:'ORG_N', :'PROJ_N', 'payments', 'Payments');

-- ---------------------------------------------------------------- the kind vocabulary is closed

do $$
begin
  begin
    insert into cards (org_id, project_id, module, module_id, card_key, summary, why_not_obvious, author, kind)
    values ('18181818-1818-1818-1818-181818181818', '18181818-0000-0000-0000-000000000001',
            'payments', (select id from modules where org_id = '18181818-1818-1818-1818-181818181818' and slug = 'payments'),
            'bad-kind', 'A card claiming a kind that does not exist',
            'This row must never exist: the kind vocabulary is a closed set, like the role vocabulary.',
            'be-dev', 'opinion');
    raise exception 'a card was allowed a kind outside the vocabulary';
  exception
    when check_violation then null;
  end;
end $$;

-- ---------------------------------------------------------------- a card carries both module columns

insert into cards (org_id, project_id, module, module_id, card_key, summary, why_not_obvious, author, kind)
values
  (:'ORG_M', :'PROJ_M', 'Payments',
   (select id from modules where org_id = :'ORG_M' and slug = 'payments'),
   'settlement-window', 'Settlements close at 18:00 UTC',
   'The endpoint accepts a payout after the cut-off and queues it for the next window, so a late payout is not late at all -- it is tomorrow.',
   'be-dev', 'rule'),
  (:'ORG_M', :'PROJ_M', 'Payments',
   (select id from modules where org_id = :'ORG_M' and slug = 'payments'),
   'refund-limit', 'Refunds are capped per day',
   'The cap is per merchant per day and resets at midnight UTC, which is not the merchant local midnight and has caught the FE twice.',
   'be-dev', 'fact');

do $$
declare n int;
begin
  -- The default is what every card written before this migration means.
  select count(*) into n from cards where kind = 'fact';
  if n < 1 then raise exception 'no card carries the default kind'; end if;

  select count(*) into n from cards where kind = 'rule' and card_key = 'settlement-window';
  if n <> 1 then raise exception 'the declared kind did not survive the insert'; end if;
end $$;

-- ---------------------------------------------------------------- search still finds a module by name
--
-- The whole reason cards.module stays denormalised: search_vector is generated from it, and a
-- generated column cannot join.

do $$
declare hits int;
begin
  select count(*) into hits
    from cards
   where search_vector @@ plainto_tsquery('simple', 'Payments');
  if hits < 2 then
    raise exception 'search no longer matches on the module name, saw % hits', hits;
  end if;
end $$;

-- ---------------------------------------------------------------- rename keeps the two columns honest

do $$
declare target uuid;
declare touched int;
begin
  -- Qualified and renamed on purpose: a plpgsql variable called module_id collides with the
  -- column of the same name and the statement stops meaning what it reads like.
  select m.id into target
    from modules m
   where m.org_id = '18181818-1818-1818-1818-181818181818' and m.slug = 'payments';

  -- What a rename is: the registry changes its name and the slug follows it, and then every card
  -- that names the module is written with the new text. The trigger sees a text whose slug matches
  -- the module the card already points at, so it adopts the name instead of forking a new module.
  update modules
     set name = 'Payments API',
         slug = app.module_slug('Payments API')
   where modules.id = target;

  update cards set module = 'Payments API' where cards.module_id = target;
  get diagnostics touched = row_count;

  if (select count(*) from cards where cards.module_id = target and cards.module <> 'Payments API') <> 0 then
    raise exception 'a card kept the old module name after a rename';
  end if;

  -- Every card of the module was reached, whatever that count happens to be: asserting a fixed
  -- number here would make the suite fail the next time a test adds a card to this module.
  if touched <> (select count(*) from cards where cards.module_id = target) then
    raise exception 'the rename reached % cards of %', touched, (select count(*) from cards where cards.module_id = target);
  end if;
end $$;

-- ---------------------------------------------------------------- isolation, through the app role

create role modules_app nologin;
grant usage on schema public, app to modules_app;
grant select, insert, update, delete on all tables in schema public to modules_app;
grant execute on all functions in schema app to modules_app;

set role modules_app;
select set_config('app.current_org_id', :'ORG_M', false);
select set_config('app.current_key_role', 'write', false);

do $$
declare n int;
begin
  select count(*) into n from modules;
  if n <> 1 then raise exception 'org M sees % modules, expected its own one', n; end if;

  select count(*) into n from modules where slug = 'payroll';
  if n <> 0 then raise exception 'a module leaked from another organization'; end if;
end $$;

-- Narrowed to another project, the module disappears with it.
select set_config('app.current_project_ids', '19191919-0000-0000-0000-000000000001', false);

do $$
declare n int;
begin
  select count(*) into n from modules;
  if n <> 0 then raise exception 'a project-scoped key saw % modules outside its project', n; end if;
end $$;
