import type { PoolClient } from "pg";

import type { ReportCardProblemInput, ResolveDisputeInput } from "./schema.js";

export type ReportResult = {
  /** Open disputes on the card after this one, this one included. */
  openDisputes: number;
};

export type ResolveResult = {
  /** Zero means nothing was open, which is not the same as nothing existing. */
  closed: number;
};

/**
 * Disputes never create a project, so an unknown slug is a refusal rather than
 * an insert. resolveProject cannot be reused: its `allowCreate` flag is about
 * the near-miss guard, not about refusing a new name.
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
      `There is no project \`${project}\` on this board. A dispute never creates ` +
        "one — check list_projects for the name in use.",
    );
  }
  return id;
}

/**
 * Names the keys that DO exist, because a mistyped card_key is the usual cause
 * and the fix is a lookup the caller would otherwise have to make blind.
 */
async function requireCard(
  client: PoolClient,
  projectId: string,
  project: string,
  cardKey: string,
): Promise<void> {
  const found = await client.query<{ card_key: string }>(
    "select card_key from cards where project_id = $1 order by card_key",
    [projectId],
  );
  if (found.rows.some((row) => row.card_key === cardKey)) return;

  const keys = found.rows.map((row) => `\`${row.card_key}\``);
  const known =
    keys.length === 0
      ? `${project} has no cards yet.`
      : `The cards in ${project} are: ${keys.join(", ")}.`;
  throw new Error(
    `There is no card \`${cardKey}\` in ${project}, so nothing was created. ${known}`,
  );
}

async function countOpen(
  client: PoolClient,
  projectId: string,
  cardKey: string,
): Promise<number> {
  const result = await client.query<{ open: number }>(
    `select count(*)::int as open
       from card_disputes
      where project_id = $1 and card_key = $2 and resolved_at is null`,
    [projectId, cardKey],
  );
  return result.rows[0]?.open ?? 0;
}

export async function reportCardProblem(
  client: PoolClient,
  orgId: string,
  input: ReportCardProblemInput,
): Promise<ReportResult> {
  const projectId = await requireProject(client, input.project);
  await requireCard(client, projectId, input.project, input.card_key);

  await client.query(
    `insert into card_disputes
       (org_id, project_id, card_key, reporter, what_wrong, evidence)
     values ($1, $2, $3, $4, $5, $6)`,
    [
      orgId,
      projectId,
      input.card_key,
      input.reporter,
      input.what_wrong,
      input.evidence ?? null,
    ],
  );
  return { openDisputes: await countOpen(client, projectId, input.card_key) };
}

/**
 * Closes, never deletes: each row keeps who raised it and now who settled it.
 * Only the card's open disputes are touched, so an earlier resolution keeps its
 * original resolver.
 */
export async function resolveDispute(
  client: PoolClient,
  input: ResolveDisputeInput,
): Promise<ResolveResult> {
  const projectId = await requireProject(client, input.project);
  await requireCard(client, projectId, input.project, input.card_key);

  const closed = await client.query(
    `update card_disputes
        set resolved_at = now(), resolved_by = $3, resolution_note = $4
      where project_id = $1 and card_key = $2 and resolved_at is null`,
    [projectId, input.card_key, input.resolved_by, input.note ?? null],
  );
  return { closed: closed.rowCount ?? 0 };
}
