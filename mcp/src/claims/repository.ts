import type { PoolClient } from "pg";

import type {
  ActiveClaimsInput,
  ClaimWorkInput,
  ReleaseWorkInput,
} from "./schema.js";

export type Claim = {
  subject: string;
  agent: string;
  note: string | null;
  expiresAt: Date;
  minutesLeft: number;
};

export type ClaimResult = {
  claim: Claim;
  created: boolean;
  conflicts: readonly Claim[];
};

/** Nothing of yours was deleted, and the reason is either "someone else holds
 * it" or "nobody does" — two different things to do next. */
export type ReleaseResult =
  | { released: true; subject: string; agent: string }
  | { released: false; holders: readonly string[] };

type ClaimRow = {
  subject: string;
  agent: string;
  note: string | null;
  expires_at: Date;
  minutes_left: number;
};

function toClaim(row: ClaimRow): Claim {
  return {
    subject: row.subject,
    agent: row.agent,
    note: row.note,
    expiresAt: row.expires_at,
    minutesLeft: row.minutes_left,
  };
}

/**
 * Claims never create a project, so an unknown slug is a refusal rather than an
 * insert. resolveProject cannot be reused here: its `allowCreate` flag is about
 * overriding the near-miss guard, not about refusing a new name.
 */
async function requireProject(
  client: PoolClient,
  project: string,
): Promise<string> {
  const result = await client.query<{ id: string }>(
    "select id from projects where slug = $1",
    [project],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error(
      `There is no project \`${project}\` on this board. A claim never creates ` +
        "one — publish something into it first, or check list_projects for the " +
        "name in use.",
    );
  }
  return id;
}

/**
 * Creates the claim, or extends the caller's own one: the conflict clause rides
 * on the unique index over (project, lower(subject), lower(agent)), so this is
 * one statement rather than a read-then-write that two agents could interleave.
 *
 * Overlapping claims by other holders are returned, never enforced — the board
 * cannot see an editor, and a refusal would only stop the caller who asked.
 */
export async function claimWork(
  client: PoolClient,
  orgId: string,
  input: ClaimWorkInput,
): Promise<ClaimResult> {
  const projectId = await requireProject(client, input.project);

  const claimed = await client.query<ClaimRow & { created: boolean }>(
    `insert into claims (org_id, project_id, subject, agent, note, expires_at)
     values ($1, $2, $3, $4, $5, now() + make_interval(mins => $6::int))
       on conflict (project_id, lower(subject), lower(agent))
       do update set subject    = excluded.subject,
                     note       = coalesce(excluded.note, claims.note),
                     expires_at = excluded.expires_at
     returning subject, agent, note, expires_at, (xmax = 0) as created,
               ceil(extract(epoch from (expires_at - now())) / 60)::int
                 as minutes_left`,
    [
      orgId,
      projectId,
      input.subject,
      input.agent,
      input.note ?? null,
      input.ttl_minutes,
    ],
  );
  const row = claimed.rows[0];
  if (row === undefined) throw new Error("claim upsert returned no row");

  const conflicts = await client.query<ClaimRow>(
    `select subject, agent, note, expires_at,
            ceil(extract(epoch from (expires_at - now())) / 60)::int
              as minutes_left
       from app.claim_conflicts($1, $2, $3)`,
    [projectId, input.subject, input.agent],
  );

  return {
    claim: toClaim(row),
    created: row.created,
    conflicts: conflicts.rows.map(toClaim),
  };
}

/**
 * Removes the caller's own claim. An expired claim is already gone as far as
 * anyone can tell, so releasing one reports that nobody holds the subject.
 */
export async function releaseWork(
  client: PoolClient,
  input: ReleaseWorkInput,
): Promise<ReleaseResult> {
  const projectId = await requireProject(client, input.project);

  const deleted = await client.query<{ subject: string; agent: string }>(
    `delete from claims
      where project_id = $1
        and lower(subject) = lower($2)
        and lower(agent)   = lower($3)
        and expires_at > now()
    returning subject, agent`,
    [projectId, input.subject, input.agent],
  );
  const removed = deleted.rows[0];
  if (removed !== undefined) {
    return { released: true, subject: removed.subject, agent: removed.agent };
  }

  // Nothing was removed. Naming the holder is the point: "someone else has it"
  // and "nobody has it" lead to different next moves, and a silent no-op tells
  // the caller neither.
  const holders = await client.query<{ agent: string }>(
    `select agent from claims
      where project_id = $1
        and lower(subject) = lower($2)
        and expires_at > now()
      order by expires_at`,
    [projectId, input.subject],
  );
  return { released: false, holders: holders.rows.map((row) => row.agent) };
}

/** Expired claims are history. They are filtered here rather than deleted, so a
 * reader never needs a write to see a truthful board. */
export async function activeClaims(
  client: PoolClient,
  input: ActiveClaimsInput,
): Promise<readonly Claim[]> {
  const result = await client.query<ClaimRow>(
    `select c.subject, c.agent, c.note, c.expires_at,
            ceil(extract(epoch from (c.expires_at - now())) / 60)::int
              as minutes_left
       from claims c
       join projects p on p.id = c.project_id
      where c.expires_at > now()
        and ($1::text is null or p.slug = $1)
      order by c.expires_at`,
    [input.project ?? null],
  );
  return result.rows.map(toClaim);
}
