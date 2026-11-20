-- Behaviour tests for card disputes, the correction loop the board keeps apart
-- from the cards themselves. Run against a database that has every migration
-- applied. Every assertion raises, so psql -v ON_ERROR_STOP=1 turns a broken
-- guarantee into a non-zero exit code.
--
-- Self-contained on purpose: its own orgs and its own application role, so it
-- passes whether or not any other suite ran against the same database.

\set ORG_X '30303030-3030-3030-3030-303030303030'
\set ORG_Y '40404040-4040-4040-4040-404040404040'
\set PROJ_X 'd4d4d4d4-0000-0000-0000-000000000001'
\set PROJ_Y 'e5e5e5e5-0000-0000-0000-000000000001'

insert into organizations (id, slug, name) values
  (:'ORG_X', 'cyberdyne', 'Cyberdyne Systems'),
  (:'ORG_Y', 'tyrell', 'Tyrell Corporation');

insert into projects (id, org_id, slug, name) values
  (:'PROJ_X', :'ORG_X', 'billing', 'Billing'),
  (:'PROJ_Y', :'ORG_Y', 'payroll', 'Payroll');

insert into cards (org_id, project_id, module, card_key, summary, why_not_obvious, author)
values
  (:'ORG_X', :'PROJ_X', 'invoicing', 'rounding-rule',
   'Invoices round half to even',
   'The spec says round, but the ledger rounds half to even per line, so a total can differ by a cent from the sum of its displayed lines.',
   'be-dev'),
  (:'ORG_Y', :'PROJ_Y', 'payslips', 'overtime-rule',
   'Overtime starts after 40 hours',
   'The threshold is per pay period, not per week, so a short week does not reset it and a long one is not paid twice.',
   'be-dev');

create role disputes_app nologin;
grant usage on schema public, app to disputes_app;
grant select, insert, update, delete on all tables in schema public to disputes_app;
grant execute on all functions in schema app to disputes_app;

set role disputes_app;
select set_config('app.current_org_id', :'ORG_X', false);

-- ---------------------------------------------------------------- the shape

-- A dispute with nothing in it is not a dispute: a blank reporter names nobody
-- and a one-word complaint gives the card's author nothing to act on.
do $$
begin
  insert into card_disputes (org_id, project_id, card_key, reporter, what_wrong)
  values ('30303030-3030-3030-3030-303030303030',
          'd4d4d4d4-0000-0000-0000-000000000001', 'rounding-rule', '   ',
          'The card says half to even but the ledger rounds half up');
  raise exception 'a dispute with a blank reporter was accepted';
exception when check_violation then null;
end $$;

do $$
begin
  insert into card_disputes (org_id, project_id, card_key, reporter, what_wrong)
  values ('30303030-3030-3030-3030-303030303030',
          'd4d4d4d4-0000-0000-0000-000000000001', 'rounding-rule', 'fe-dev',
          '  wrong  ');
  raise exception 'a dispute with a trivially short complaint was accepted';
exception when check_violation then null;
end $$;

-- Resolution is accountable: a dispute cannot be closed by nobody.
do $$
begin
  insert into card_disputes (org_id, project_id, card_key, reporter, what_wrong, resolved_at)
  values ('30303030-3030-3030-3030-303030303030',
          'd4d4d4d4-0000-0000-0000-000000000001', 'rounding-rule', 'fe-dev',
          'The card says half to even but the ledger rounds half up', now());
  raise exception 'a dispute was resolved without saying by whom';
exception when check_violation then null;
end $$;

-- ---------------------------------------------------------------- references

-- A dispute points at a card that exists. The board records doubt about a fact,
-- and a fact nobody published has nothing to doubt.
do $$
begin
  insert into card_disputes (org_id, project_id, card_key, reporter, what_wrong)
  values ('30303030-3030-3030-3030-303030303030',
          'd4d4d4d4-0000-0000-0000-000000000001', 'no-such-card', 'fe-dev',
          'This card does not exist, so there is nothing to dispute');
  raise exception 'a dispute was accepted on a card_key that does not exist';
exception when foreign_key_violation then null;
end $$;

-- ---------------------------------------------------------------- tenancy

-- Naming another org's card must not work, whichever check catches it first:
-- the policy (insufficient_privilege) or the composite keys.
do $$
begin
  insert into card_disputes (org_id, project_id, card_key, reporter, what_wrong)
  values ('40404040-4040-4040-4040-404040404040',
          'e5e5e5e5-0000-0000-0000-000000000001', 'overtime-rule', 'fe-dev',
          'Filed from another tenant against that tenant card');
  raise exception 'a dispute was accepted on a card in another org';
exception when insufficient_privilege or foreign_key_violation then null;
end $$;

do $$
begin
  insert into card_disputes (org_id, project_id, card_key, reporter, what_wrong)
  values ('30303030-3030-3030-3030-303030303030',
          'e5e5e5e5-0000-0000-0000-000000000001', 'overtime-rule', 'fe-dev',
          'Own org, but the project and card belong to another org');
  raise exception 'a dispute was accepted on another org project';
exception when foreign_key_violation then null;
end $$;

-- ---------------------------------------------------------------- open and resolved

insert into card_disputes (org_id, project_id, card_key, reporter, what_wrong, evidence)
values (:'ORG_X', :'PROJ_X', 'rounding-rule', 'fe-dev',
        'The ledger rounds half up on invoice INV-204, not half to even',
        'GET /v1/invoices/INV-204'),
       (:'ORG_X', :'PROJ_X', 'rounding-rule', 'qa-bot',
        'A 3-line invoice totals one cent more than the card predicts', null);

-- S6: a report never touches the card's own columns. Compared as a hash of the
-- text a reader sees, so "byte-identical" is literal.
create temp table card_before as
  select md5(summary || '|' || why_not_obvious) as fingerprint, updated_at
    from cards where card_key = 'rounding-rule';
grant select on card_before to disputes_app;

do $$
declare n int;
begin
  select count(*) into n from card_disputes
   where card_key = 'rounding-rule' and resolved_at is null;
  if n <> 2 then
    raise exception 'two reports must be two open disputes, saw %', n;
  end if;

  if exists (
    select 1 from cards c, card_before b
     where c.card_key = 'rounding-rule'
       and (md5(c.summary || '|' || c.why_not_obvious) <> b.fingerprint
            or c.updated_at <> b.updated_at)
  ) then
    raise exception 'reporting a dispute changed the card';
  end if;
end $$;

-- Resolve one. The row must stay: it keeps who raised it and who settled it.
update card_disputes
   set resolved_at = now(), resolved_by = 'be-dev'
 where card_key = 'rounding-rule' and reporter = 'fe-dev';

do $$
declare total int; open_n int; who text;
begin
  select count(*) into total from card_disputes where card_key = 'rounding-rule';
  select count(*) into open_n from card_disputes
   where card_key = 'rounding-rule' and resolved_at is null;
  if total <> 2 then
    raise exception 'resolving must not delete the row, total is %', total;
  end if;
  if open_n <> 1 then
    raise exception 'a resolved dispute must leave the open count, saw %', open_n;
  end if;

  select resolved_by into who from card_disputes
   where card_key = 'rounding-rule' and reporter = 'fe-dev';
  if who is distinct from 'be-dev' then
    raise exception 'the resolved row lost who settled it, saw %', who;
  end if;
end $$;

-- Close the other one as well, then prove S6 once more after a resolve.
update card_disputes
   set resolved_at = now(), resolved_by = 'be-dev'
 where card_key = 'rounding-rule' and resolved_at is null;

do $$
declare total int; open_n int;
begin
  select count(*) into total from card_disputes where card_key = 'rounding-rule';
  select count(*) into open_n from card_disputes
   where card_key = 'rounding-rule' and resolved_at is null;
  if total <> 2 or open_n <> 0 then
    raise exception 'expected 2 rows and 0 open, saw % and %', total, open_n;
  end if;

  if exists (
    select 1 from cards c, card_before b
     where c.card_key = 'rounding-rule'
       and (md5(c.summary || '|' || c.why_not_obvious) <> b.fingerprint
            or c.updated_at <> b.updated_at)
  ) then
    raise exception 'resolving a dispute changed the card';
  end if;
end $$;

-- ---------------------------------------------------------------- isolation

select set_config('app.current_org_id', :'ORG_Y', false);

do $$
declare n int;
begin
  select count(*) into n from card_disputes;
  if n <> 0 then
    raise exception 'org Y must see none of org X disputes, saw %', n;
  end if;
end $$;

select set_config('app.current_org_id', :'ORG_X', false);

-- ---------------------------------------------------------------- the resolution note

-- A note about a resolution, with no resolution, records nothing.
do $$
begin
  insert into card_disputes (
    org_id, project_id, card_key, reporter, what_wrong, resolution_note)
  values ('30303030-3030-3030-3030-303030303030',
          'd4d4d4d4-0000-0000-0000-000000000001', 'rounding-rule', 'fe-dev',
          'The card says half to even but the ledger rounds half up', 'dismissed');
  raise exception 'a resolution note was stored without a resolution';
exception when check_violation then null;
end $$;

-- And when there is a resolution, the note is kept: accepting one and dropping
-- it on the floor would be a lie about what the board recorded.
--
-- This block has to run BEFORE the cascade section below, which deletes the
-- card and takes its disputes with it. Appended after it, the update would
-- match zero rows and the assertion would fail for the wrong reason.
update card_disputes
   set resolution_note = 'confirmed against ledger v2'
 where card_key = 'rounding-rule' and reporter = 'fe-dev';

do $$
declare kept text;
begin
  select resolution_note into kept from card_disputes
   where card_key = 'rounding-rule' and reporter = 'fe-dev';
  if kept is distinct from 'confirmed against ledger v2' then
    raise exception 'the resolution note was not kept, saw %', coalesce(kept, '<null>');
  end if;
end $$;

-- ---------------------------------------------------------------- cascade

-- A dispute about a card that is gone has no reader, so it goes with the card.
delete from cards where card_key = 'rounding-rule';

do $$
declare n int;
begin
  select count(*) into n from card_disputes;
  if n <> 0 then
    raise exception 'deleting the card must cascade its disputes, saw %', n;
  end if;
end $$;

reset role;

\echo 'ALL DISPUTE TESTS PASSED'
