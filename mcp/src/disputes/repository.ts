import type { PoolClient } from "pg";

import { describeKeys, listKeys, requireExistingProject } from "../projects.js";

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
 * Names the keys that DO exist, because a mistyped card_key is the usual cause
 * and the fix is a lookup the caller would otherwise have to make blind.
 */
async function requireCard(
  client: PoolClient,
  projectId: string,
  project: string,
  cardKey: string,
): Promise<void> {
  const exists = await client.query(
    "select 1 from cards where project_id = $1 and card_key = $2",
    [projectId, cardKey],
  );
  if (exists.rows.length > 0) return;

  const known = describeKeys(project, "card", await listKeys(client, projectId, "card"));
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
  const projectId = await requireExistingProject(client, input.project, "A dispute");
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
  const projectId = await requireExistingProject(client, input.project, "A dispute");
  await requireCard(client, projectId, input.project, input.card_key);

  const closed = await client.query(
    `update card_disputes
        set resolved_at = now(), resolved_by = $3, resolution_note = $4
      where project_id = $1 and card_key = $2 and resolved_at is null`,
    [projectId, input.card_key, input.resolved_by, input.note ?? null],
  );
  return { closed: closed.rowCount ?? 0 };
}
