import type { ReportResult, ResolveResult } from "./repository.js";

export function formatReport(
  result: ReportResult,
  project: string,
  cardKey: string,
): string {
  return (
    `Recorded a dispute on \`${cardKey}\` in ${project}. The card is unchanged: ` +
    "the board records doubt, it does not rewrite a published fact. " +
    `It now has ${result.openDisputes} open dispute(s) and is labelled ` +
    "DISPUTED wherever it is read."
  );
}

export function formatResolve(
  result: ResolveResult,
  project: string,
  cardKey: string,
  note: string | undefined,
): string {
  if (result.closed === 0) {
    return (
      `Nothing was open on \`${cardKey}\` in ${project}, so there was nothing ` +
      "to close."
    );
  }
  const noted = note === undefined ? "" : ` Note: ${note}`;
  return (
    `Closed ${result.closed} open dispute(s) on \`${cardKey}\` in ${project}. ` +
    `They are kept as history, not deleted.${noted}`
  );
}
