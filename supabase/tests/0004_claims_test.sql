-- Behaviour tests for claims, the ephemeral coordination state the board keeps
-- apart from knowledge. Run against a database that has every migration
-- applied. Every assertion raises, so psql -v ON_ERROR_STOP=1 turns a broken
-- guarantee into a non-zero exit code.
--
-- Self-contained on purpose: its own orgs and its own application role, so it
-- passes whether or not 0001_tenancy_test.sql ran against the same database.

\set ORG_G '10101010-1010-1010-1010-101010101010'
\set ORG_H '20202020-2020-2020-2020-202020202020'
\set PROJ_G 'a1a1a1a1-0000-0000-0000-000000000001'
\set PROJ_H 'b2b2b2b2-0000-0000-0000-000000000001'

insert into organizations (id, slug, name) values
  (:'ORG_G', 'wayne', 'Wayne Enterprises'),
  (:'ORG_H', 'soylent', 'Soylent');

insert into projects (id, org_id, slug, name) values
  (:'PROJ_G', :'ORG_G', 'checkout', 'Checkout'),
  (:'PROJ_H', :'ORG_H', 'imports', 'Imports');

create role claims_app nologin;
grant usage on schema public, app to claims_app;
grant select, insert, update, delete on all tables in schema public to claims_app;
grant execute on all functions in schema app to claims_app;

set role claims_app;
select set_config('app.current_org_id', :'ORG_G', false);

-- ---------------------------------------------------------------- the shape

-- A claim with nothing behind it is not a claim. A blank subject names nothing,
-- and an expiry that is already in the past is a claim nobody can rely on.
do $$
begin
  insert into claims (org_id, project_id, subject, agent, expires_at)
  values ('10101010-1010-1010-1010-101010101010',
          'a1a1a1a1-0000-0000-0000-000000000001', '   ', 'someone',
          now() + interval '45 minutes');
  raise exception 'a claim with a blank subject was accepted';
exception when check_violation then null;
end $$;

do $$
begin
  insert into claims (org_id, project_id, subject, agent, expires_at)
  values ('10101010-1010-1010-1010-101010101010',
          'a1a1a1a1-0000-0000-0000-000000000001', 'checkout', 'someone',
          now() - interval '1 minute');
  raise exception 'a claim that expires before it starts was accepted';
exception when check_violation then null;
end $$;

-- A claim hangs off a project that already exists. Claims never create one:
-- a claim in a project nobody can see has no reader.
do $$
begin
  insert into claims (org_id, project_id, subject, agent, expires_at)
  values ('10101010-1010-1010-1010-101010101010',
          'c3c3c3c3-0000-0000-0000-000000000999', 'checkout', 'someone',
          now() + interval '45 minutes');
  raise exception 'a claim was accepted in a project that does not exist';
exception when foreign_key_violation then null;
end $$;

-- ---------------------------------------------------------------- tenancy

-- Naming another org's project must not work, whichever check catches it
-- first: the policy (insufficient_privilege) or the composite key.
do $$
begin
  insert into claims (org_id, project_id, subject, agent, expires_at)
  values ('20202020-2020-2020-2020-202020202020',
          'a1a1a1a1-0000-0000-0000-000000000001', 'checkout', 'someone',
          now() + interval '45 minutes');
  raise exception 'a claim was accepted across tenants';
exception when insufficient_privilege or foreign_key_violation then null;
end $$;

-- ---------------------------------------------------------------- expiry

-- An expired claim is history, not a holder. It must not conflict even with
-- the subject it named, or a crashed agent would block a file for a day.
insert into claims (org_id, project_id, subject, agent, claimed_at, expires_at)
values (:'ORG_G', :'PROJ_G', 'mcp/src/oauth', 'agent-stale',
        now() - interval '2 hours', now() - interval '1 hour');

do $$
declare n int;
begin
  select count(*) into n
    from app.claim_conflicts(
      'a1a1a1a1-0000-0000-0000-000000000001'::uuid, 'mcp/src/oauth', 'agent-other');
  if n <> 0 then
    raise exception 'an expired claim still counted as a conflict, saw %', n;
  end if;
end $$;

-- ---------------------------------------------------------------- the rule

insert into claims (org_id, project_id, subject, agent, note, expires_at)
values (:'ORG_G', :'PROJ_G', 'mcp/src/oauth', 'agent-live',
        'rewriting the consent page', now() + interval '45 minutes');

do $$
declare n int;
begin
  -- A nested file conflicts with the directory that holds it.
  select count(*) into n
    from app.claim_conflicts(
      'a1a1a1a1-0000-0000-0000-000000000001'::uuid,
      'mcp/src/oauth/routes.ts', 'agent-other');
  if n <> 1 then
    raise exception 'a nested file must conflict with its directory, saw %', n;
  end if;

  -- The boundary is a path separator, not a character: a sibling whose name
  -- merely starts the same way is a different subject.
  select count(*) into n
    from app.claim_conflicts(
      'a1a1a1a1-0000-0000-0000-000000000001'::uuid, 'mcp/src/oauthx', 'agent-other');
  if n <> 0 then
    raise exception 'a longer sibling name must not conflict, saw %', n;
  end if;

  -- The holder's own claim never conflicts with the holder.
  select count(*) into n
    from app.claim_conflicts(
      'a1a1a1a1-0000-0000-0000-000000000001'::uuid, 'mcp/src/oauth', 'agent-live');
  if n <> 0 then
    raise exception 'a claim conflicted with its own holder, saw %', n;
  end if;

  -- Agents type subjects by hand, so comparison folds case.
  select count(*) into n
    from app.claim_conflicts(
      'a1a1a1a1-0000-0000-0000-000000000001'::uuid, 'MCP/SRC/OAUTH', 'agent-other');
  if n <> 1 then
    raise exception 'subject comparison must fold case, saw %', n;
  end if;
end $$;

-- ---------------------------------------------------------------- one holder

-- Re-claiming extends the row instead of stacking a second one. The repository
-- relies on this index for its `on conflict`, and it folds case for the same
-- reason the rule does.
do $$
begin
  insert into claims (org_id, project_id, subject, agent, expires_at)
  values ('10101010-1010-1010-1010-101010101010',
          'a1a1a1a1-0000-0000-0000-000000000001', 'MCP/SRC/OAUTH', 'Agent-Live',
          now() + interval '45 minutes');
  raise exception 'the same agent got a second claim on one subject';
exception when unique_violation then null;
end $$;

-- ---------------------------------------------------------------- isolation

select set_config('app.current_org_id', :'ORG_H', false);

do $$
declare n int;
begin
  select count(*) into n from claims;
  if n <> 0 then
    raise exception 'org F must see none of org E claims, saw %', n;
  end if;

  -- The rule must not become a way to read another tenant: the function is
  -- security invoker, so the policy still decides what it can see.
  select count(*) into n
    from app.claim_conflicts(
      'a1a1a1a1-0000-0000-0000-000000000001'::uuid,
      'mcp/src/oauth/routes.ts', 'agent-other');
  if n <> 0 then
    raise exception 'conflict detection leaked across tenants, saw %', n;
  end if;
end $$;

select set_config('app.current_org_id', :'ORG_G', false);

do $$
declare n int;
begin
  select count(*) into n from claims;
  if n <> 2 then
    raise exception 'org E must see exactly its own claims, saw %', n;
  end if;
end $$;

reset role;

\echo 'ALL CLAIM TESTS PASSED'
