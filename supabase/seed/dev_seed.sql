-- Development seed only. It creates a login role with a known password and a
-- known API key; never run it against a real deployment.

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'mcp_app') then
    alter role mcp_app login password 'mcp';
  else
    create role mcp_app login password 'mcp';
  end if;
end $$;

grant usage on schema public, app to mcp_app;
grant select, insert, update, delete on all tables in schema public to mcp_app;
grant execute on all functions in schema app to mcp_app;

insert into organizations (id, slug, name)
values ('33333333-3333-3333-3333-333333333333', 'dev', 'Dev Org')
on conflict (slug) do nothing;

insert into projects (org_id, slug, name)
values ('33333333-3333-3333-3333-333333333333', 'checkout', 'Checkout'),
       ('33333333-3333-3333-3333-333333333333', 'billing',  'Billing')
on conflict (org_id, slug) do nothing;

insert into api_keys (org_id, name, key_prefix, key_hash)
values ('33333333-3333-3333-3333-333333333333', 'dev', 'ctx_dev',
        encode(sha256(convert_to('ctx_dev_key', 'utf8')), 'hex'))
on conflict (key_hash) do nothing;

-- A second tenant, so isolation can be exercised end to end. It deliberately
-- reuses the checkout slug: project slugs are unique per org, not globally.
insert into organizations (id, slug, name)
values ('44444444-4444-4444-4444-444444444444', 'rival', 'Rival Org')
on conflict (slug) do nothing;

insert into projects (org_id, slug, name)
values ('44444444-4444-4444-4444-444444444444', 'checkout', 'Rival Checkout')
on conflict (org_id, slug) do nothing;

insert into api_keys (org_id, name, key_prefix, key_hash)
values ('44444444-4444-4444-4444-444444444444', 'rival', 'ctx_riv',
        encode(sha256(convert_to('ctx_rival_key', 'utf8')), 'hex'))
on conflict (key_hash) do nothing;

-- The panel's way in, for development only: password `dev-panel-password`, hashed by
-- scripts/hash-password.mjs. The sign-in form wants the organization id and this password,
-- which is exactly what a real operator types. Last in the file on purpose: the
-- credentials reference organizations, so both of them must exist first.
insert into app.org_credentials (org_id, password_hash) values
  ('33333333-3333-3333-3333-333333333333', 'scrypt:16384:8:1:u2E601CV03pkSUVpOmfi7Q==:1Cll5dkxEFwqDbzvRw7023TzyXmE/uJTPbhveYC/hmY='),
  ('44444444-4444-4444-4444-444444444444', 'scrypt:16384:8:1:u2E601CV03pkSUVpOmfi7Q==:1Cll5dkxEFwqDbzvRw7023TzyXmE/uJTPbhveYC/hmY=')
on conflict (org_id) do nothing;

