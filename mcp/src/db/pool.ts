import pg from "pg";
import type { PoolClient } from "pg";

export type Db = pg.Pool;

/**
 * Everything one key is allowed to touch, resolved once per request (HTTP) or
 * once per process (stdio). The organization is always one value; the projects
 * are a set, and `null` there means "the whole organization".
 */
export type KeyScope = {
  readonly orgId: string;
  readonly projectIds: readonly string[] | null;
  readonly role: "read" | "write";
};

export function createPool(databaseUrl: string): Db {
  return new pg.Pool({ connectionString: databaseUrl, max: 4 });
}

/**
 * Runs before any tenant is known, which is why the database function is SECURITY
 * DEFINER. Returns null for an unknown, revoked or expired key — the three are one
 * answer on purpose — and otherwise the whole scope in a single round trip.
 */
export async function resolveKeyScope(db: Db, token: string): Promise<KeyScope | null> {
  const result = await db.query<{
    org_id: string;
    project_ids: string[] | null;
    role: string;
  }>("select org_id, project_ids, role from app.resolve_api_key_scope($1)", [token]);
  const row = result.rows[0];
  if (row === undefined) return null;
  return {
    orgId: row.org_id,
    projectIds: row.project_ids,
    role: row.role === "read" ? "read" : "write",
  };
}

/**
 * The third argument to set_config scopes each value to this transaction. A pooled
 * connection must never carry one tenant's scope into the next checkout.
 *
 * The project list travels as comma-separated uuids because a GUC is a string; the
 * database parses it in one place, app.current_project_ids(). An empty string is
 * "no narrowing", which is what an org-wide key means.
 */
export async function withTenant<TResult>(
  db: Db,
  scope: KeyScope,
  run: (client: PoolClient) => Promise<TResult>,
): Promise<TResult> {
  const client = await db.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.current_org_id', $1, true)", [scope.orgId]);
    await client.query("select set_config('app.current_project_ids', $1, true)", [
      scope.projectIds === null ? "" : scope.projectIds.join(","),
    ]);
    await client.query("select set_config('app.current_key_role', $1, true)", [scope.role]);
    const result = await run(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
