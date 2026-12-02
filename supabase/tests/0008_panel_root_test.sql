-- Behaviour tests for the panel's root door: it reads the whole organization directory,
-- it cannot write through it, and without the flag nothing changes. Every assertion raises,
-- so psql -v ON_ERROR_STOP=1 turns a broken guarantee into a non-zero exit code.
--
-- Self-contained: its own orgs and its own application role. Ids live in the 1616/1717
-- families, reserved for this suite.

\set ORG_P '16161616-1616-1616-1616-161616161616'
\set ORG_Q '17171717-1717-1717-1717-171717171717'

insert into organizations (id, slug, name) values
  (:'ORG_P', 'panel-root-a', 'Panel Root A'),
  (:'ORG_Q', 'panel-root-b', 'Panel Root B');

create role panelroot_app nologin;
grant usage on schema public, app to panelroot_app;
grant select, insert, update, delete on all tables in schema public to panelroot_app;
grant execute on all functions in schema app to panelroot_app;

set role panelroot_app;

-- ---------------------------------------------------------------- without the flag, nothing new
--
-- This is the regression guard: the door 0001 built still behaves exactly as it did.

select set_config('app.panel_role', '', false);
select set_config('app.current_org_id', :'ORG_P', false);

do $$
declare n int;
begin
  select count(*) into n from organizations;
  if n <> 1 then raise exception 'an org session saw % organizations, expected 1', n; end if;
end $$;

select set_config('app.current_org_id', '', false);

do $$
declare n int;
begin
  select count(*) into n from organizations;
  if n <> 0 then raise exception 'with no tenant and no root, % organizations were visible', n; end if;
end $$;

-- ---------------------------------------------------------------- the root door reads

select set_config('app.panel_role', 'root', false);

do $$
declare n int;
begin
  select count(*) into n from organizations;
  if n < 2 then raise exception 'root saw % organizations, expected at least 2', n; end if;

  -- The two this suite created, by name, so a count of "at least 2" cannot pass by accident.
  select count(*) into n from organizations where slug in ('panel-root-a', 'panel-root-b');
  if n <> 2 then raise exception 'root could not read its own two organizations, saw %', n; end if;

  -- Reading the directory must not have widened anything else.
  select count(*) into n from cards;
  if n <> 0 then raise exception 'root read % cards without a tenant', n; end if;
end $$;

-- ---------------------------------------------------------------- and nothing more

do $$
begin
  begin
    insert into organizations (slug, name) values ('panel-root-c', 'Panel Root C');
    raise exception 'root was allowed to insert an organization outside the definer function';
  exception
    when insufficient_privilege then null;
  end;

  begin
    update organizations set name = 'renamed' where slug = 'panel-root-a';
    if found then raise exception 'root was allowed to rename an organization'; end if;
  exception
    when insufficient_privilege then null;
  end;
end $$;

-- The definer functions remain the only way to write, and they work under this role.
do $$
declare created uuid;
begin
  created := app.create_organization('panel-root-c', 'Panel Root C', 'scrypt:stub:panel-root');
  if created is null then raise exception 'the definer function refused to create an organization'; end if;

  perform set_config('app.panel_role', 'root', false);
  if (select count(*) from organizations where id = created) <> 1 then
    raise exception 'the created organization is not visible through the root door';
  end if;
end $$;
