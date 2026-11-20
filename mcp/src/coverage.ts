import type { PoolClient } from "pg";

export type Coverage = {
  readonly cards: number;
  readonly changes: number;
  readonly lastPublishedAt: string | null;
};

export type CoverageScope = {
  readonly project?: string | undefined;
  readonly module?: string | undefined;
};

/**
 * Counts what the caller's scope holds, ignoring their query and tags: the
 * question is whether the board has anything there at all, which a query that
 * missed cannot tell. Scalar subqueries rather than a join, so neither count
 * multiplies the other.
 */
export async function scopeCoverage(
  client: PoolClient,
  scope: CoverageScope,
): Promise<Coverage> {
  const result = await client.query<{
    cards: string;
    changes: string;
    last_at: Date | null;
  }>(
    `select (select count(*) from cards c join projects p on p.id = c.project_id
              where ($1::text is null or p.slug = $1)
                and ($2::text is null or c.module = $2))::text as cards,
            (select count(*) from change_notes n join projects p on p.id = n.project_id
              where ($1::text is null or p.slug = $1)
                and ($2::text is null or n.module = $2))::text as changes,
            greatest(
              (select max(c.updated_at) from cards c join projects p on p.id = c.project_id
                where ($1::text is null or p.slug = $1)
                  and ($2::text is null or c.module = $2)),
              (select max(n.occurred_at) from change_notes n join projects p on p.id = n.project_id
                where ($1::text is null or p.slug = $1)
                  and ($2::text is null or n.module = $2))
            ) as last_at`,
    [scope.project ?? null, scope.module ?? null],
  );
  const row = result.rows[0];
  return {
    cards: row === undefined ? 0 : Number(row.cards),
    changes: row === undefined ? 0 : Number(row.changes),
    lastPublishedAt: row?.last_at == null ? null : row.last_at.toISOString(),
  };
}

/** A plain sentence fragment: "3 weeks ago", never a library. */
export function relativeAge(iso: string, now: Date = new Date()): string {
  const days = Math.floor((now.getTime() - new Date(iso).getTime()) / 86_400_000);
  if (days < 1) return "today";
  const unit = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"} ago`;
  if (days < 7) return unit(days, "day");
  if (days < 30) return unit(Math.floor(days / 7), "week");
  if (days < 365) return unit(Math.floor(days / 30), "month");
  return unit(Math.floor(days / 365), "year");
}

function describeScope(scope: CoverageScope): string {
  if (scope.project !== undefined && scope.module !== undefined) {
    return `${scope.project}/${scope.module}`;
  }
  if (scope.project !== undefined) return `project ${scope.project}`;
  if (scope.module !== undefined) return `module ${scope.module} (in any project)`;
  return "this organization";
}

/**
 * The two messages must not read alike: one says "try another query", the other
 * says "there is nothing to find, you are on your own".
 */
export function formatCoverage(scope: CoverageScope, coverage: Coverage): string {
  const where = describeScope(scope);
  if (coverage.cards === 0 && coverage.changes === 0) {
    return (
      `Nobody has published anything in ${where} yet: 0 cards and 0 change notes. ` +
      "This is an empty board, not a missing match, so rewording the query will not help."
    );
  }
  const last =
    coverage.lastPublishedAt === null
      ? ""
      : ` The most recent was published ${coverage.lastPublishedAt.slice(0, 10)} ` +
        `(${relativeAge(coverage.lastPublishedAt)}).`;
  return (
    `${where} holds ${coverage.cards} cards and ${coverage.changes} change notes, but ` +
    `your query matched none of them.${last} Try a broader query, or call list_cards ` +
    "to read everything there."
  );
}
