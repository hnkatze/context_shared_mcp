import type { PoolClient } from "pg";

import { looseQuery } from "../fts.js";
import { toSlug } from "../slug.js";
import { describeKeys, listKeys, requireExistingProject } from "../projects.js";
import type { SourceRef } from "../refs.js";
import type { SearchInput } from "../search.js";
import type { ListCardsInput, PublishInput } from "./schema.js";

export type Decision = {
  readonly choice: string;
  readonly rejected: string;
  readonly reason: string;
};

export type Card = {
  readonly cardKey: string;
  readonly project: string;
  readonly module: string;
  readonly summary: string;
  readonly whyNotObvious: string;
  readonly decisions: readonly Decision[];
  readonly gotchas: readonly string[];
  readonly consumerNotes: readonly string[];
  readonly sourceRefs: readonly SourceRef[];
  readonly tags: readonly string[];
  /** BE, FE, MB, CLOUD — what the fact is about. Empty means no role was stated. */
  readonly roles: readonly string[];
  readonly author: string;
  readonly updatedAt: string;
  /** Disputes nobody has resolved yet; zero renders nothing. */
  readonly openDisputes: number;
};

export type PublishResult = {
  readonly cardKey: string;
  readonly created: boolean;
  readonly updatedAt: string;
  readonly project: string;
};

export async function publishCard(
  client: PoolClient,
  orgId: string,
  input: PublishInput,
): Promise<PublishResult> {
  // No creation here: the board's projects are created in the panel. The refusal names
  // what exists, so a typo costs one round trip and a deliberate new project is an ask.
  const projectId = await requireExistingProject(client, input.project, "Publishing a card");
  const projectSlug = toSlug(input.project);

  // A guarded publish locks the row before reading it, which is what makes the
  // check and the write one step: a competing publish blocks here and then
  // reads the version the winner committed. The unguarded path pays nothing.
  if (input.expected_updated_at !== undefined) {
    const current = await client.query<{ author: string; updated_at: Date }>(
      `select author, updated_at from cards
        where project_id = $1 and card_key = $2
          for update`,
      [projectId, input.card_key],
    );
    const held = current.rows[0];
    if (held === undefined) {
      // Naming the keys that do exist turns a dead end into one round trip: the
      // caller came looking for a card and left knowing which cards there are.
      const listed = await listKeys(client, projectId, "card");
      throw new Error(
        `There is no card \`${input.card_key}\` in ${projectSlug} to update: ` +
          "`expected_updated_at` was given, so nothing was created. " +
          describeKeys(projectSlug, "card", listed),
      );
    }
    // Compared as the strings the server hands out, never in SQL: updated_at
    // carries microseconds and toISOString truncates to milliseconds, so a
    // caller echoing back exactly what it was given must still match.
    if (held.updated_at.toISOString() !== input.expected_updated_at) {
      throw new Error(
        `\`${input.card_key}\` changed since you read it: ${held.author} ` +
          `republished it at ${held.updated_at.toISOString()}. Re-read the card ` +
          "and publish again with that version, or omit `expected_updated_at` " +
          "to overwrite deliberately.",
      );
    }
  }

  // xmax is zero on a freshly inserted row, so it distinguishes an insert from
  // an update without a second round trip.
  const result = await client.query<{
    card_key: string;
    created: boolean;
    updated_at: Date;
  }>(
    `insert into cards (
       org_id, project_id, module, card_key, summary, why_not_obvious,
       decisions, gotchas, consumer_notes, source_refs, tags, roles, author
     ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::jsonb, $11, $12, $13)
     on conflict (project_id, card_key) do update set
       module          = excluded.module,
       summary         = excluded.summary,
       why_not_obvious = excluded.why_not_obvious,
       decisions       = excluded.decisions,
       gotchas         = excluded.gotchas,
       consumer_notes  = excluded.consumer_notes,
       source_refs     = excluded.source_refs,
       tags            = excluded.tags,
       roles           = excluded.roles,
       author          = excluded.author
     returning card_key, (xmax = 0) as created, updated_at`,
    [
      orgId,
      projectId,
      input.module,
      input.card_key,
      input.summary,
      input.why_not_obvious,
      JSON.stringify(input.decisions),
      input.gotchas,
      input.consumer_notes,
      JSON.stringify(input.source_refs),
      input.tags,
      input.roles,
      input.author,
    ],
  );

  const row = result.rows[0];
  if (row === undefined) throw new Error("publish returned no row");
  return {
    cardKey: row.card_key,
    created: row.created,
    updatedAt: row.updated_at.toISOString(),
    project: projectSlug,
  };
}

type CardRow = {
  card_key: string;
  project: string;
  module: string;
  summary: string;
  why_not_obvious: string;
  decisions: readonly Decision[];
  gotchas: readonly string[];
  consumer_notes: readonly string[];
  source_refs: readonly SourceRef[];
  tags: readonly string[];
  roles: readonly string[];
  author: string;
  updated_at: Date;
  open_disputes: number;
};

async function runSearch(
  client: PoolClient,
  input: SearchInput,
  queryText: string | null,
  loose: boolean,
): Promise<readonly Card[]> {
  const result = await client.query<CardRow>(
    `select c.card_key, p.slug as project, c.module, c.summary, c.why_not_obvious,
            c.decisions, c.gotchas, c.consumer_notes, c.source_refs, c.tags, c.roles,
            c.author, c.updated_at, q.open_disputes
       from cards c
       join projects p on p.id = c.project_id
       left join lateral (select count(*)::int as open_disputes
                            from card_disputes d
                           where d.project_id = c.project_id
                             and d.card_key = c.card_key
                             and d.resolved_at is null) q on true
      where ($1::text is null or p.slug = $1)
        and ($2::text is null or c.module = $2)
        and ($3::text[] is null or c.tags && $3)
        and ($7::text[] is null or c.roles && $7)
        and ($4::text is null
             or c.search_vector @@ (case when $6::bool then to_tsquery('simple', $4) else websearch_to_tsquery('simple', $4) end))
      order by case
                 when $4::text is null then 0
                 else ts_rank(c.search_vector, (case when $6::bool then to_tsquery('simple', $4) else websearch_to_tsquery('simple', $4) end))
               end desc,
               c.updated_at desc
      limit $5`,
    [
      input.project ?? null,
      input.module ?? null,
      input.tags ?? null,
      queryText,
      input.limit,
      loose,
      input.roles ?? null,
    ],
  );

  return result.rows.map((row) => ({
    cardKey: row.card_key,
    project: row.project,
    module: row.module,
    summary: row.summary,
    whyNotObvious: row.why_not_obvious,
    decisions: row.decisions,
    gotchas: row.gotchas,
    consumerNotes: row.consumer_notes,
    sourceRefs: row.source_refs,
    tags: row.tags,
    roles: row.roles,
    author: row.author,
    updatedAt: row.updated_at.toISOString(),
    openDisputes: row.open_disputes,
  }));
}

export async function searchCards(
  client: PoolClient,
  input: SearchInput,
): Promise<readonly Card[]> {
  const strict = await runSearch(client, input, input.query ?? null, false);
  if (strict.length > 0 || input.query === undefined) return strict;

  const loose = looseQuery(input.query);
  if (loose === null) return strict;
  return runSearch(client, input, loose, true);
}

/**
 * Staleness is a property of a listing, not of a card: it is derived from change
 * notes at read time, so it lives on this type and the plain `Card` stays what
 * search returns.
 */
export type ListedCard = Card & {
  readonly staleBy: string | null;
  readonly staleAt: string | null;
};

export type CardPage = {
  readonly cards: readonly ListedCard[];
  /** Matches before the limit was applied. */
  readonly total: number;
};

type ListedRow = CardRow & {
  stale_by: string | null;
  stale_at: Date | null;
  total: string;
};

/**
 * No text query, so the order can be total: project, module, key. The same
 * filters therefore always return the same page. The lateral join picks the
 * newest change note that supersedes the card, so a card replaced twice names
 * the most recent replacement and never multiplies rows.
 */
export async function listCards(
  client: PoolClient,
  input: ListCardsInput,
): Promise<CardPage> {
  const result = await client.query<ListedRow>(
    `select c.card_key, p.slug as project, c.module, c.summary, c.why_not_obvious,
            c.decisions, c.gotchas, c.consumer_notes, c.source_refs, c.tags, c.roles,
            c.author, c.updated_at,
            q.open_disputes, s.change_key as stale_by, s.occurred_at as stale_at,
            count(*) over () as total
       from cards c
       join projects p on p.id = c.project_id
       left join lateral (select n.change_key, n.occurred_at
                            from change_notes n
                           where n.project_id = c.project_id
                             and c.card_key = any(n.supersedes_cards)
                           order by n.occurred_at desc
                           limit 1) s on true
       left join lateral (select count(*)::int as open_disputes
                            from card_disputes d
                           where d.project_id = c.project_id
                             and d.card_key = c.card_key
                             and d.resolved_at is null) q on true
      where ($1::text is null or p.slug = $1)
        and ($2::text is null or c.module = $2)
        and ($3::text[] is null or c.tags && $3)
        and ($8::text[] is null or c.roles && $8)
        and ($4::text is null or c.card_key = $4)
        and ($5::bool = false or s.change_key is not null)
        and ($6::bool = false or q.open_disputes > 0)
      order by p.slug, c.module, c.card_key
      limit $7`,
    [
      input.project ?? null,
      input.module ?? null,
      input.tags ?? null,
      input.card_key ?? null,
      input.stale_only,
      input.disputed_only,
      input.limit,
      input.roles ?? null,
    ],
  );

  const first = result.rows[0];
  return {
    total: first === undefined ? 0 : Number(first.total),
    cards: result.rows.map((row) => ({
      cardKey: row.card_key,
      project: row.project,
      module: row.module,
      summary: row.summary,
      whyNotObvious: row.why_not_obvious,
      decisions: row.decisions,
      gotchas: row.gotchas,
      consumerNotes: row.consumer_notes,
      sourceRefs: row.source_refs,
      tags: row.tags,
      roles: row.roles,
      author: row.author,
      updatedAt: row.updated_at.toISOString(),
      openDisputes: row.open_disputes,
      staleBy: row.stale_by,
      staleAt: row.stale_at === null ? null : row.stale_at.toISOString(),
    })),
  };
}
