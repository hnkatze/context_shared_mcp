import type { ListCardsResult, StructuredCard } from "../structured.js";

function section(title: string, lines: readonly string[]): readonly string[] {
  if (lines.length === 0) return [];
  return [`**${title}**`, ...lines.map((line) => `- ${line}`), ""];
}

/**
 * A disputed card keeps its full body: a reader found something wrong, which is
 * evidence of doubt and not a verdict. The label leads, like STALE, so a
 * truncated read still carries it. Zero open disputes renders nothing.
 */
function disputedLabel(card: StructuredCard): readonly string[] {
  if (card.openDisputes === 0) return [];
  return [
    `> **DISPUTED** — ${card.openDisputes} open dispute(s). A reader reported ` +
      "this card as wrong and nobody has settled it. Treat it as unverified.",
    "",
  ];
}

/**
 * Rendered for a reading agent rather than a browser: the why comes before the
 * detail, so a truncated read still carries the part that cannot be inferred.
 */
export function formatCard(card: StructuredCard): string {
  const lines: string[] = [
    ...disputedLabel(card),
    `## ${card.summary}`,
    `\`${card.project}/${card.module}\` · key: \`${card.cardKey}\` · ${card.author} · updated ${card.updatedAt}`,
    "",
    "**Why this is not obvious**",
    card.whyNotObvious,
    "",
    ...section(
      "Decisions",
      card.decisions.map((d) => `${d.choice} (over: ${d.rejected}) — ${d.reason}`),
    ),
    ...section("Gotchas", card.gotchas),
    ...section("For the consumer", card.consumerNotes),
    ...section(
      "Sources",
      card.sourceRefs.map((r) => `${r.kind}: ${r.ref}`),
    ),
  ];
  if (card.roles.length > 0) lines.push(`roles: ${card.roles.join(", ")}`);
  if (card.tags.length > 0) lines.push(`tags: ${card.tags.join(", ")}`);
  return lines.join("\n").trimEnd();
}

const EMPTY_LIST =
  "Nobody published any card matching those filters. This is an empty board for " +
  "that scope, not a failed search: nothing here has been written down yet.";

/**
 * The only path from a list_cards result to text: the markdown is derived from
 * the structured value the tool also returns, never written beside it.
 *
 * A stale card keeps its full body: it is labelled above the card rather than
 * dropped, because what used to be true is still evidence. The label leads so a
 * truncated read still carries the warning.
 */
export function formatCardPage(page: ListCardsResult): string {
  if (page.cards.length === 0) return EMPTY_LIST;

  const shown =
    page.total > page.cards.length
      ? `${page.cards.length} of ${page.total} shown — raise limit or add filters for the rest`
      : `${page.cards.length}`;
  const blocks = page.cards.map((card) => {
    const body = formatCard(card);
    if (card.staleBy === null || card.staleAt === null) return body;
    return (
      `> **STALE** — superseded by change \`${card.staleBy}\` on ` +
      `${card.staleAt.slice(0, 10)}. Read that change before trusting this card.\n\n${body}`
    );
  });
  return `# Cards (${shown})\n\n${blocks.join("\n\n---\n\n")}`;
}
