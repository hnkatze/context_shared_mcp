import type { Claim, ClaimResult, ReleaseResult } from "./repository.js";

function claimLine(claim: Claim): string {
  const note = claim.note === null ? "" : ` — ${claim.note}`;
  return (
    `- \`${claim.subject}\` — ${claim.agent}, expires in ` +
    `${claim.minutesLeft} min${note}`
  );
}

export function formatClaimResult(
  result: ClaimResult,
  project: string,
): string {
  const verb = result.created ? "Claimed" : "Extended";
  const blocks = [
    `${verb} \`${result.claim.subject}\` in ${project} for the next ` +
      `${result.claim.minutesLeft} min.`,
  ];

  if (result.conflicts.length > 0) {
    // Saying "nothing was blocked" matters: the caller has to know this is a
    // warning, not a refusal, or it will stop and wait for nothing.
    blocks.push(
      `**${result.conflicts.length} other claim(s) overlap this subject. ` +
        "Nothing was blocked — decide whether to coordinate or pick another " +
        `subject.**\n\n${result.conflicts.map(claimLine).join("\n")}`,
    );
  }

  return blocks.join("\n\n");
}

export function formatReleaseResult(
  result: ReleaseResult,
  project: string,
  subject: string,
): string {
  if (result.released) {
    return `Released \`${result.subject}\` in ${project}.`;
  }
  if (result.holders.length > 0) {
    return (
      `\`${subject}\` in ${project} is held by ${result.holders.join(", ")}, not ` +
      "you. A claim belongs to whoever declared it: ask them to release it, or " +
      "re-claim what you actually need."
    );
  }
  return (
    `Nobody holds \`${subject}\` in ${project} right now, so there is nothing to ` +
    "release. The claim may have expired on its own."
  );
}

export function formatActiveClaims(
  claims: readonly Claim[],
  project?: string,
): string {
  const where = project === undefined ? "this organization" : project;
  if (claims.length === 0) {
    return (
      `Nothing is claimed in ${where} right now. That means nobody declared ` +
      "anything — claims expire on their own, so absence is not proof that the " +
      "work is idle."
    );
  }
  return [
    `# Active claims (${claims.length}) in ${where}`,
    claims.map(claimLine).join("\n"),
  ].join("\n\n");
}
