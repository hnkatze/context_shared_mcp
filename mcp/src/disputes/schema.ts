import * as z from "zod/v4";

const projectField = z
  .string()
  .min(1)
  .describe(
    "The project slug. It must already exist on the board: a dispute never " +
      "creates one, because doubt about a card needs a card to point at.",
  );

const cardKeyField = z
  .string()
  .min(1)
  .describe("The card_key of the card, exactly as list_cards or search_context shows it");

export const reportCardProblemInputSchema = z.object({
  project: projectField,
  card_key: cardKeyField,
  reporter: z
    .string()
    .min(1)
    .max(120)
    .describe(
      "Who is reporting, as you want it to read to the card's author. " +
        "Self-declared and unverifiable.",
    ),
  what_wrong: z
    .string()
    .min(10)
    .describe(
      "What the card says that is no longer true, or never was. Say what you " +
        "observed instead: a complaint with no content gives the author nothing " +
        "to act on.",
    ),
  evidence: z
    .string()
    .min(1)
    .max(2000)
    .optional()
    .describe(
      "How to check it: an endpoint, a commit, a log line, a failing call. " +
        "2000 characters",
    ),
});

export type ReportCardProblemInput = z.infer<typeof reportCardProblemInputSchema>;

export const resolveDisputeInputSchema = z.object({
  project: projectField,
  card_key: cardKeyField,
  resolved_by: z
    .string()
    .min(1)
    .max(120)
    .describe("Who is closing the disputes. Recorded beside each one it closes"),
  note: z
    .string()
    .min(1)
    .optional()
    .describe("What settled it, in one line, e.g. 'card republished' or 'reporter was wrong'"),
});

export type ResolveDisputeInput = z.infer<typeof resolveDisputeInputSchema>;
