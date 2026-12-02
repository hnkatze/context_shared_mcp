-- context_shared 0008: the panel's super admin, inside rls.
--
-- The root session creates organizations, and to do that from a page it has to see the
-- ones that already exist. organizations carries FORCE row level security keyed on the
-- tenant, and a root session has no tenant by definition: it belongs to none.
--
-- The answer is not a bypass but a second, read-only door. A transaction may declare
-- itself root, and root may READ the directory; writes still go through the definer
-- functions of 0006, so this exception cannot create, rename or delete a single row.
--
-- The flag is a GUC, which means anything that can run set_config can claim it. That is
-- the same trust the panel already places in withTenant to set the org, and it is why only
-- the two application roles can set a GUC at all. Written down because it is the exact
-- shape of the boundary: RLS protects tenants from each other, not the application from
-- itself.

create or replace function app.current_panel_role()
returns text
language sql
stable
as $$
  select nullif(current_setting('app.panel_role', true), '')
$$;

-- Split rather than widened: `for all` was one policy doing two things, and the root
-- exception must not be able to write.
drop policy org_is_current on organizations;

create policy org_is_current on organizations
  for all
  using (id = app.current_org_id())
  with check (id = app.current_org_id());

create policy org_root_reads_all on organizations
  for select
  using (app.current_panel_role() = 'root');
