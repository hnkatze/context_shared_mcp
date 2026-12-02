-- Behaviour tests for the key's own scope: which projects it reaches, whether it
-- may write, when it stops resolving, and which session issued it. Run against a
-- database with every migration applied. Every assertion raises, so
-- psql -v ON_ERROR_STOP=1 turns a broken guarantee into a non-zero exit code.
--
-- Self-contained on purpose: its own orgs, its own projects and its own
-- application role, so it passes whether or not any other suite ran against the
-- same database. Every id lives in the 1212/1313 families, which are reserved for
-- this suite — organizations.slug is unique across the whole database and the other
-- suites already own theirs.

\set ORG_S '12121212-1212-1212-1212-121212121212'
\set ORG_T '13131313-1313-1313-1313-131313131313'
\set PROJ_ALPHA '12121212-0000-0000-0000-00000000000a'
\set PROJ_BETA  '12121212-0000-0000-0000-00000000000b'
\set PROJ_TAU   '13131313-0000-0000-0000-00000000000c'

insert into organizations (id, slug, name) values
  (:'ORG_S', 'scope-s', 'Scope S'),
  (:'ORG_T', 'scope-t', 'Scope T');

insert into projects (id, org_id, slug, name) values
  (:'PROJ_ALPHA', :'ORG_S', 'alpha', 'Alpha'),
  (:'PROJ_BETA',  :'ORG_S', 'beta',  'Beta'),
  (:'PROJ_TAU',   :'ORG_T', 'tau',   'Tau');

insert into cards (org_id, project_id, module, card_key, summary, why_not_obvious, author)
values
  (:'ORG_S', :'PROJ_ALPHA', 'orders', 'alpha-fact',
   'Alpha rounds down',
   'The endpoint returns two decimals but the ledger keeps four, so a total read from the API can differ from the invoice by a cent.',
   'be-dev'),
  (:'ORG_S', :'PROJ_BETA', 'orders', 'beta-fact',
   'Beta ships on weekends',
   'The calendar in the Swagger marks weekends as closed, but the fulfilment queue runs on Saturday and a weekend order is picked the same day.',
   'be-dev'),
  (:'ORG_T', :'PROJ_TAU', 'payroll', 'tau-fact',
   'Tau pays twice a month',
   'The pay schedule is semi-monthly, not biweekly, so the two are not interchangeable and a biweekly calculation is off by two periods a year.',
   'be-dev');

-- One shared password per organization; there are no per-person accounts.
insert into app.org_credentials (org_id, password_hash) values
  (:'ORG_S', 'scrypt:stub:scope-s'),
  (:'ORG_T', 'scrypt:stub:scope-t');

-- Raw tokens are only ever stored as a sha256 hex, exactly as the server does it.
insert into api_keys (id, org_id, name, key_prefix, key_hash, role, expires_at, revoked_at, issued_by) values
  ('12121212-0000-0000-0000-0000000000f1', :'ORG_S', 'org-wide', 'ctx_org_wide',
   encode(sha256(convert_to('ctx_org_wide', 'utf8')), 'hex'), 'write', null, null, 'root'),
  ('12121212-0000-0000-0000-0000000000f2', :'ORG_S', 'alpha-read', 'ctx_proj_alp',
   encode(sha256(convert_to('ctx_proj_alpha', 'utf8')), 'hex'), 'read', null, null, 'root'),
  ('12121212-0000-0000-0000-0000000000f3', :'ORG_S', 'expired', 'ctx_expired',
   encode(sha256(convert_to('ctx_expired', 'utf8')), 'hex'), 'write', now() - interval '1 hour', null, 'org'),
  ('12121212-0000-0000-0000-0000000000f4', :'ORG_S', 'revoked', 'ctx_revoked',
   encode(sha256(convert_to('ctx_revoked', 'utf8')), 'hex'), 'write', null, now(), 'org'),
  ('13131313-0000-0000-0000-0000000000f5', :'ORG_T', 'other-org', 'ctx_weyland',
   encode(sha256(convert_to('ctx_weyland', 'utf8')), 'hex'), 'write', null, null, 'org'),
  ('12121212-0000-0000-0000-0000000000f6', :'ORG_S', 'two-projects', 'ctx_two_pro',
   encode(sha256(convert_to('ctx_two_projects', 'utf8')), 'hex'), 'write', null, null, 'org');

-- The projects a key reaches. No rows at all means the whole organization.
insert into api_key_projects (api_key_id, org_id, project_id) values
  ('12121212-0000-0000-0000-0000000000f2', :'ORG_S', :'PROJ_ALPHA'),
  ('12121212-0000-0000-0000-0000000000f6', :'ORG_S', :'PROJ_ALPHA'),
  ('12121212-0000-0000-0000-0000000000f6', :'ORG_S', :'PROJ_BETA');

-- ---------------------------------------------------------------- the key's shape
--
-- A key must not be handed a project of another organization. The composite foreign
-- key is what makes that impossible, not a check in the panel.

do $$
begin
  begin
    insert into api_key_projects (api_key_id, org_id, project_id)
    values ('12121212-0000-0000-0000-0000000000f1',
            '12121212-1212-1212-1212-121212121212',
            '13131313-0000-0000-0000-00000000000c');
    raise exception 'a key was allowed to reach another organization''s project';
  exception
    when foreign_key_violation then null;
  end;
end $$;

-- ---------------------------------------------------------------- the application role
--
-- Neither superuser nor table owner: the only way RLS is real.

create role keyscope_app nologin;
grant usage on schema public, app to keyscope_app;
grant select, insert, update, delete on all tables in schema public to keyscope_app;
grant execute on all functions in schema app to keyscope_app;

set role keyscope_app;

-- ---------------------------------------------------------------- the scope arrives whole

do $$
declare scope record;
begin
  select * into scope from app.resolve_api_key_scope('ctx_org_wide');
  if scope is null then raise exception 'an active org-wide key did not resolve'; end if;
  if scope.org_id <> '12121212-1212-1212-1212-121212121212' then
    raise exception 'resolved to the wrong org: %', scope.org_id;
  end if;
  if scope.project_ids is not null then
    raise exception 'an org-wide key resolved with projects: %', scope.project_ids;
  end if;
  if scope.role <> 'write' then raise exception 'role lost in resolution: %', scope.role; end if;

  select * into scope from app.resolve_api_key_scope('ctx_proj_alpha');
  if scope.project_ids <> array['12121212-0000-0000-0000-00000000000a']::uuid[] then
    raise exception 'the project did not survive resolution: %', scope.project_ids;
  end if;
  if scope.role <> 'read' then raise exception 'a read key resolved as %', scope.role; end if;

  -- More than one project is the point of the set: order is normalised by the
  -- function so two callers comparing arrays get the same answer.
  select * into scope from app.resolve_api_key_scope('ctx_two_projects');
  if scope.project_ids <> array['12121212-0000-0000-0000-00000000000a',
                               '12121212-0000-0000-0000-00000000000b']::uuid[] then
    raise exception 'a two-project key resolved as %', scope.project_ids;
  end if;

  if (select count(*) from app.resolve_api_key_scope('ctx_expired')) <> 0 then
    raise exception 'an expired key still resolved';
  end if;
  if (select count(*) from app.resolve_api_key_scope('ctx_revoked')) <> 0 then
    raise exception 'a revoked key still resolved';
  end if;
  if (select count(*) from app.resolve_api_key_scope('ctx_never_existed')) <> 0 then
    raise exception 'an unknown key resolved';
  end if;
end $$;

-- Setting the tenant here, not below, because reading api_keys is itself subject to
-- the org policy: with no tenant there is no row to inspect.
select set_config('app.current_org_id', :'ORG_S', false);
select set_config('app.current_project_ids', '', false);
select set_config('app.current_key_role', '', false);

-- Resolution is what touches the key, so it must be what records the use.
do $$
declare touched timestamptz;
begin
  select last_used_at into touched from api_keys where name = 'org-wide';
  if touched is null then raise exception 'resolving a key did not update last_used_at'; end if;
end $$;

-- ---------------------------------------------------------------- an org-wide key sees the org

do $$
declare n int;
begin
  select count(*) into n from projects;
  if n <> 2 then raise exception 'org-wide key saw % projects, expected 2', n; end if;

  select count(*) into n from cards;
  if n <> 2 then raise exception 'org-wide key saw % cards, expected 2', n; end if;

  select count(*) into n from cards where project_id = '13131313-0000-0000-0000-00000000000c';
  if n <> 0 then raise exception 'org-wide key leaked another organization'; end if;
end $$;

-- An org-wide key may write anywhere in its org — the narrowing must not have
-- quietly turned every key read-only.
insert into cards (org_id, project_id, module, card_key, summary, why_not_obvious, author)
values (:'ORG_S', :'PROJ_BETA', 'orders', 'written-by-org-key',
        'A fact published by an org-wide key',
        'Written by the test to prove that moving the narrowing into RLS did not make every key read-only.',
        'be-dev');

do $$
declare n int;
begin
  select count(*) into n from cards;
  if n <> 3 then raise exception 'the org-wide write did not land, saw % cards', n; end if;
end $$;

-- ---------------------------------------------------------------- one project

select set_config('app.current_project_ids', :'PROJ_ALPHA', false);

do $$
declare n int;
begin
  select count(*) into n from projects;
  if n <> 1 then raise exception 'project key saw % projects, expected 1', n; end if;

  select count(*) into n from cards;
  if n <> 1 then raise exception 'project key saw % cards, expected 1', n; end if;

  select count(*) into n from cards where project_id = '12121212-0000-0000-0000-00000000000b';
  if n <> 0 then raise exception 'project key read the sibling project'; end if;

  -- Narrowing is not a filter the caller could drop: reading the other project's
  -- rows by key must be exactly as impossible as listing them.
  select count(*) into n from cards where card_key = 'beta-fact';
  if n <> 0 then raise exception 'project key read a card of another project by key'; end if;
end $$;

-- ---------------------------------------------------------------- several projects

select set_config('app.current_project_ids',
  '12121212-0000-0000-0000-00000000000a,12121212-0000-0000-0000-00000000000b', false);

do $$
declare n int;
begin
  select count(*) into n from projects;
  if n <> 2 then raise exception 'two-project key saw % projects, expected 2', n; end if;

  select count(*) into n from cards;
  if n <> 3 then raise exception 'two-project key saw % cards, expected 3', n; end if;

  select count(*) into n from cards where module = 'payroll';
  if n <> 0 then raise exception 'two-project key read the other organization'; end if;
end $$;

-- ---------------------------------------------------------------- the database refuses a read key

select set_config('app.current_project_ids', :'PROJ_ALPHA', false);
select set_config('app.current_key_role', 'read', false);

do $$
begin
  begin
    insert into cards (org_id, project_id, module, card_key, summary, why_not_obvious, author)
    values ('12121212-1212-1212-1212-121212121212', '12121212-0000-0000-0000-00000000000a',
            'orders', 'read-key-wrote', 'A card written by a read-only key',
            'This row must never exist: the write check has to refuse a key whose role is read.',
            'be-dev');
    raise exception 'a read key wrote to the board';
  exception
    when insufficient_privilege then null;
  end;
end $$;

-- ---------------------------------------------------------------- outside the scope is refused

select set_config('app.current_project_ids', :'PROJ_ALPHA', false);
select set_config('app.current_key_role', '', false);

do $$
begin
  begin
    insert into cards (org_id, project_id, module, card_key, summary, why_not_obvious, author)
    values ('12121212-1212-1212-1212-121212121212', '12121212-0000-0000-0000-00000000000b',
            'orders', 'escape-attempt', 'A card written outside the key scope',
            'This row must never exist: the write check has to refuse a project outside the scope of the key.',
            'be-dev');
    raise exception 'a project-scoped key wrote into a project outside its scope';
  exception
    when insufficient_privilege then null;
  end;
end $$;

-- ---------------------------------------------------------------- no tenant, no rows

select set_config('app.current_org_id', '', false);
select set_config('app.current_project_ids', '', false);

do $$
declare n int;
begin
  select count(*) into n from cards;
  if n <> 0 then raise exception 'without a tenant, % cards were visible', n; end if;

  select count(*) into n from projects;
  if n <> 0 then raise exception 'without a tenant, % projects were visible', n; end if;
end $$;

-- ---------------------------------------------------------------- the panel's identity

do $$
declare
  created uuid;
begin
  -- An organization session reads only its own stored hash.
  if (select count(*) from app.panel_org_credentials('12121212-1212-1212-1212-121212121212')) <> 1 then
    raise exception 'an organization with a password did not resolve its credentials';
  end if;
  if (select password_hash from app.panel_org_credentials('12121212-1212-1212-1212-121212121212'))
     <> 'scrypt:stub:scope-s' then
    raise exception 'the wrong organization password hash came back';
  end if;
  if (select count(*) from app.panel_org_credentials('99999999-9999-9999-9999-999999999999')) <> 0 then
    raise exception 'an unknown organization produced credentials';
  end if;

  -- The super admin creates an organization and its password in one call.
  created := app.create_organization('scope-new', 'Scope New', 'scrypt:stub:scope-new');
  if created is null then raise exception 'creating an organization returned no id'; end if;

  -- The new organization is readable under its own tenant, which is the only tenant
  -- that may read it.
  perform set_config('app.current_org_id', created::text, false);
  if (select count(*) from organizations where id = created) <> 1 then
    raise exception 'the created organization is not readable under its own tenant';
  end if;
  if (select slug from organizations where id = created) <> 'scope-new' then
    raise exception 'the created organization came back with the wrong slug';
  end if;

  if (select count(*) from app.panel_org_credentials(created)) <> 1 then
    raise exception 'the created organization has no password';
  end if;

  -- Rotation is a real write.
  if not app.set_org_password(created, 'scrypt:stub:rotated') then
    raise exception 'rotating a password reported failure';
  end if;
  if (select password_hash from app.panel_org_credentials(created)) <> 'scrypt:stub:rotated' then
    raise exception 'rotation did not change the stored hash';
  end if;
  if app.set_org_password('99999999-9999-9999-9999-999999999999', 'x') then
    raise exception 'rotating an unknown organization reported success';
  end if;

  -- A duplicate slug is refused.
  begin
    perform app.create_organization('scope-new', 'Scope New Again', 'scrypt:stub:dup');
    raise exception 'a duplicate organization slug was accepted';
  exception when unique_violation then null;
  end;

  -- issued_by is a two-value vocabulary, not free text. This needs the key's own
  -- tenant back: an org can only see its own rows.
  perform set_config('app.current_org_id', '12121212-1212-1212-1212-121212121212', false);
  begin
    update api_keys set issued_by = 'nobody' where name = 'org-wide';
    raise exception 'an api key was allowed to claim an impossible issuer';
  exception when check_violation then null;
  end;
end $$;
