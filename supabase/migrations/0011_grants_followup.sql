-- context_shared 0011: privileges that survive the next table.
--
-- 0009 granted on the tables that existed then, and it could not do more: a GRANT is a point
-- in time. The moment 0010 created `modules`, the application role had no privileges on it and
-- every publish failed with `permission denied for table modules` -- in production, where the
-- blanket grant from the README ran long before the table existed. Local development never saw
-- it, because dev_seed runs after the migrations and grants on all of public.
--
-- Two things here, and the second is the one that matters:
--
--   1. A catch-up grant, so the tables that exist right now are covered.
--   2. ALTER DEFAULT PRIVILEGES, so every table and function created later by the same owner
--      arrives already granted. This is the part that ends the class of bug rather than the
--      instance: the next migration to add a table does not need to remember anything.
--
-- Both are idempotent. Running this twice changes nothing, and running it after any future
-- migration that adds a table is harmless and fixes the same problem.

do $$
declare
  app_role text;
begin
  foreach app_role in array array['context_app', 'mcp_app'] loop
    if not exists (select 1 from pg_roles where rolname = app_role) then
      continue;
    end if;

    -- 1. what exists today
    execute format('grant usage on schema public, app to %I', app_role);
    execute format('grant select, insert, update, delete on all tables in schema public to %I', app_role);
    execute format('grant execute on all functions in schema app to %I', app_role);

    -- 2. what will exist tomorrow, as long as it is created by the role that runs migrations.
    --    Postgres applies default privileges at creation time, from the role doing the create.
    execute format(
      'alter default privileges for role postgres in schema public
         grant select, insert, update, delete on tables to %I',
      app_role
    );
    execute format(
      'alter default privileges for role postgres in schema app
         grant execute on functions to %I',
      app_role
    );
  end loop;
end
$$;
