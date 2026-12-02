import * as z from "zod/v4";

import { formatCard } from "./cards/format.js";
import { ROLES } from "./cards/schema.js";
import { formatChange } from "./changes/format.js";
import { formatCoverage } from "./coverage.js";
import type { CoverageScope } from "./coverage.js";
import type { SearchResult } from "./structured.js";

/**
 * One query shape for both entities. `limit` applies per kind rather than to
 * the merged result: a reader who asks for ten and gets ten changes and no
 * cards has been told less than they asked for, and which half gets truncated
 * would depend on nothing they can see.
 */
export const searchInputSchema = z.object({
  query: z.string().min(1).optional().describe("Free text; omit to browse by filter alone"),
  project: z.string().min(1).optional(),
  module: z.string().min(1).optional(),
  tags: z.array(z.string().min(1)).optional().describe("Matches an entry carrying any of these"),
  roles: z
    .array(z.enum(ROLES))
    .optional()
    .describe(
      "Cards carrying any of these roles, e.g. ['FE']. Changes are role-less, so this " +
        "narrows only the cards; omit to narrow nothing",
    ),
  kind: z
    .enum(["card", "change", "both"])
    .default("both")
    .describe(
      "card: durable facts about how a module behaves. change: dated notes about " +
        "what someone changed and what you must do about it. Default sweeps both.",
    ),
  limit: z.number().int().min(1).max(50).default(10),
});

export type SearchInput = z.infer<typeof searchInputSchema>;

/**
 * Changes lead. When a card and a change note disagree, the change is the more
 * recent account by construction, and a reader who stops after the first entry
 * should stop on that one rather than on the fact it just invalidated.
 *
 * The only path from a search result to text. When nothing matched, the
 * structured value carries `coverage` (only the caller can count what the scope
 * holds, so only the caller can tell an empty board from a query that missed),
 * and the sentence is derived from it. `scope` is the caller's own filter, which
 * the result does not echo back.
 */
export function formatResults(result: SearchResult, scope: CoverageScope): string {
  const { cards, changes, coverage } = result;
  const blocks: string[] = [];

  if (changes.length > 0) {
    blocks.push(
      `# Changes (${changes.length})`,
      changes.map(formatChange).join("\n\n---\n\n"),
    );
  }
  if (cards.length > 0) {
    blocks.push(`# Cards (${cards.length})`, cards.map(formatCard).join("\n\n---\n\n"));
  }

  if (blocks.length > 0) return blocks.join("\n\n");
  if (coverage === undefined) {
    throw new Error("An empty search result must carry coverage to be rendered");
  }
  return formatCoverage(scope, coverage);
}
