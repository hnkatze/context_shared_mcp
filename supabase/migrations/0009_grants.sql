-- context_shared 0009: privileges on the tables the earlier migrations added.
--
-- A grant is a point in time. `grant ... on all tables in schema public to context_app`
-- was run once, when five tables existed; the tables 0004, 0005 and 0006 created later
-- were never covered by it. The application still worked, because everything that reads
-- them does so from a SECURITY DEFINER function, so the gap stayed invisible — until the
-- first deployment where `api_key_projects` came up with no privileges at all while every
-- other table had them.
--
-- Writing it as its own migration rather than editing 0006: environments that already
-- applied 0006 need the fix too, and this is idempotent, so running it where the grants
-- already exist changes nothing.
--
-- Only the application roles are touched. The Supabase roles (anon, authenticated,
-- service_role) already carry default privileges and are not this schema's business:
-- RLS is what constraints them, and the app roles are the only ones that connect here.

do $$
declare
  app_role text;
  target   text;
  tables   text[] := array['api_key_projects', 'claims', 'card_disputes'];
begin
  foreach app_role in array array['context_app', 'mcp_app'] loop
    if exists (select 1 from pg_roles where rolname = app_role) then
      foreach target in array tables loop
        execute format(
          'grant select, insert, update, delete on public.%I to %I',
          target, app_role
        );
      end loop;
    end if;
  end loop;
end
$$;
