import * as z from "zod/v4";

const projectField = z
  .string()
  .min(1)
  .describe(
    "The project slug. It must already exist on the board: unlike a publish, a " +
      "claim never creates one, because a claim in a project nobody can see has " +
      "no reader.",
  );

const subjectField = z
  .string()
  .min(1)
  .max(200)
  .describe(
    "What you are working on: a module, a directory, a file or a ticket. Two " +
      "claims overlap when their subjects are equal, ignoring case, or when one " +
      "holds the other at a `/` boundary — `mcp/src/oauth` and " +
      "`mcp/src/oauth/routes.ts` collide, `mcp/src/oauth` and `mcp/src/oauthx` " +
      "do not.",
  );

const agentField = z
  .string()
  .min(1)
  .max(120)
  .describe(
    "Who holds the claim, as you want it to read to the next agent. Self-declared " +
      "and unverifiable: the board sees what you tell it, not your editor.",
  );

export const claimWorkInputSchema = z.object({
  project: projectField,
  subject: subjectField,
  agent: agentField,
  note: z
    .string()
    .min(1)
    .optional()
    .describe("What you are doing, in one line. Omit when the subject says it"),
  ttl_minutes: z
    .number()
    .int()
    .min(1)
    .max(480)
    .default(45)
    .describe(
      "How long the claim lives before it expires on its own. Defaults to 45 " +
        "minutes and is capped at 480: a lapsed claim is better than an " +
        "abandoned one, and re-claiming extends it",
    ),
});

export type ClaimWorkInput = z.infer<typeof claimWorkInputSchema>;

export const releaseWorkInputSchema = z.object({
  project: projectField,
  subject: subjectField,
  agent: agentField,
});

export type ReleaseWorkInput = z.infer<typeof releaseWorkInputSchema>;

export const activeClaimsInputSchema = z.object({
  project: z
    .string()
    .min(1)
    .optional()
    .describe("Omit to sweep every project in the organization"),
});

export type ActiveClaimsInput = z.infer<typeof activeClaimsInputSchema>;
