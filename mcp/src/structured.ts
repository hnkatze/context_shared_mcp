import * as z from "zod/v4";

import { decisionSchema } from "./cards/schema.js";
import type { Card, CardPage } from "./cards/repository.js";
import type { ChangeNote } from "./changes/repository.js";
import type { Coverage } from "./coverage.js";
import { sourceRefSchema } from "./refs.js";

/**
 * The structured twin of what list_cards and search_context already return.
 * It describes the rows the query selected, nothing more: the markdown is
 * rendered FROM a value of these types, so the text cannot say more or less
 * than the structure does.
 */
export const cardSchema = z.object({
  cardKey: z.string(),
  project: z.string(),
  module: z.string(),
  summary: z.string(),
  whyNotObvious: z.string(),
  decisions: z.array(decisionSchema),
  gotchas: z.array(z.string()),
  consumerNotes: z.array(z.string()),
  sourceRefs: z.array(sourceRefSchema),
  tags: z.array(z.string()),
  roles: z.array(z.string()),
  author: z.string(),
  updatedAt: z.string(),
  openDisputes: z.number().int().min(0),
  /** change_key of the note that supersedes this card; null when it is current. */
  staleBy: z.string().nullable(),
  staleAt: z.string().nullable(),
});

export const changeSchema = z.object({
  changeKey: z.string(),
  project: z.string(),
  module: z.string(),
  title: z.string(),
  whatChanged: z.string(),
  why: z.string(),
  impact: z.string().nullable(),
  doThis: z.array(z.string()),
  doNot: z.array(z.string()),
  testCases: z.array(z.object({ scenario: z.string(), expected: z.string() })),
  sourceRefs: z.array(sourceRefSchema),
  supersedesCards: z.array(z.string()),
  tags: z.array(z.string()),
  author: z.string(),
  occurredAt: z.string(),
  updatedAt: z.string(),
});

export const coverageSchema = z.object({
  cards: z.number().int().min(0),
  changes: z.number().int().min(0),
  lastPublishedAt: z.string().nullable(),
});

export const listCardsOutputSchema = z.object({
  cards: z.array(cardSchema),
  /** Matches before the limit was applied. */
  total: z.number().int().min(0),
  returned: z.number().int().min(0),
});

export const searchOutputSchema = z.object({
  changes: z.array(changeSchema),
  cards: z.array(cardSchema),
  /** Present only when nothing matched: what the scope holds, so the void is renderable. */
  coverage: coverageSchema.optional(),
});

export type StructuredCard = z.infer<typeof cardSchema>;
export type StructuredChange = z.infer<typeof changeSchema>;
export type ListCardsResult = z.infer<typeof listCardsOutputSchema>;
export type SearchResult = z.infer<typeof searchOutputSchema>;

type SourceRefKind = z.infer<typeof sourceRefSchema>["kind"];

// The repository types a ref kind as a plain string; the database constrains it
// to the enum, and the SDK validates the output against the schema anyway.
function refs(
  list: readonly { readonly kind: string; readonly ref: string }[],
): { kind: SourceRefKind; ref: string }[] {
  return list.map((r) => ({ kind: r.kind as SourceRefKind, ref: r.ref }));
}

/** search_context cards carry no stale label (only list_cards computes one): null here. */
type CardRow = Card & {
  readonly staleBy?: string | null | undefined;
  readonly staleAt?: string | null | undefined;
};

export function toStructuredCard(card: CardRow): StructuredCard {
  return {
    cardKey: card.cardKey,
    project: card.project,
    module: card.module,
    summary: card.summary,
    whyNotObvious: card.whyNotObvious,
    decisions: card.decisions.map((d) => ({ ...d })),
    gotchas: [...card.gotchas],
    consumerNotes: [...card.consumerNotes],
    sourceRefs: refs(card.sourceRefs),
    tags: [...card.tags],
    roles: [...card.roles],
    author: card.author,
    updatedAt: card.updatedAt,
    openDisputes: card.openDisputes,
    staleBy: card.staleBy ?? null,
    staleAt: card.staleAt ?? null,
  };
}

export function toStructuredChange(change: ChangeNote): StructuredChange {
  return {
    changeKey: change.changeKey,
    project: change.project,
    module: change.module,
    title: change.title,
    whatChanged: change.whatChanged,
    why: change.why,
    impact: change.impact,
    doThis: [...change.doThis],
    doNot: [...change.doNot],
    testCases: change.testCases.map((t) => ({ ...t })),
    sourceRefs: refs(change.sourceRefs),
    supersedesCards: [...change.supersedesCards],
    tags: [...change.tags],
    author: change.author,
    occurredAt: change.occurredAt,
    updatedAt: change.updatedAt,
  };
}

export function toListCardsResult(page: CardPage): ListCardsResult {
  return {
    cards: page.cards.map(toStructuredCard),
    total: page.total,
    returned: page.cards.length,
  };
}

export function toSearchResult(
  cards: readonly Card[],
  changes: readonly ChangeNote[],
  coverage?: Coverage,
): SearchResult {
  const result: SearchResult = {
    changes: changes.map(toStructuredChange),
    cards: cards.map(toStructuredCard),
  };
  if (coverage !== undefined) result.coverage = { ...coverage };
  return result;
}
