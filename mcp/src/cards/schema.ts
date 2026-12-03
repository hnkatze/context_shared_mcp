import * as z from "zod/v4";

import { sourceRefSchema } from "../refs.js";

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ][\d:.+-]*Z?$/;

/**
 * The closed role vocabulary, mirrored by the cards_roles_known check in migration
 * 0007. One list, two places that must agree: the database refuses anything else and
 * the tool schema refuses it before a round trip.
 */
export const ROLES = ["BE", "FE", "MB", "CLOUD"] as const;

export const decisionSchema = z.object({
  choice: z.string().min(1).max(500).describe("What was decided, at most 500 characters"),
  rejected: z
    .string()
    .min(1)
    .max(500)
    .describe("The alternative that was turned down, at most 500 characters"),
  reason: z
    .string()
    .min(1)
    .max(500)
    .describe("Why the alternative lost, at most 500 characters"),
});

export const publishInputSchema = z.object({
  project: z
    .string()
    .min(1)
    .describe(
      "Project this card belongs to, written however you say it. It is created " +
        "on first use; a near-miss of an existing project is refused instead.",
    ),
  module: z.string().min(1).describe("Feature or module name, e.g. checkout"),
  card_key: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/)
    .describe("Stable kebab-case slug for this fact. Republishing it updates the card"),
  summary: z.string().min(1).max(200).describe("One line stating the fact, at most 200 characters"),
  why_not_obvious: z
    .string()
    .min(40)
    .max(4000)
    .describe(
      "What a reader cannot learn from the code or the OpenAPI spec. If this can " +
        "only restate the signature, there is no card worth publishing. At most 4000 characters.",
    ),
  decisions: z
    .array(decisionSchema)
    .max(20)
    .default([])
    .describe("At most 20 entries"),
  gotchas: z
    .array(z.string().min(1).max(500))
    .max(20)
    .default([])
    .describe("At most 20 entries, each at most 500 characters"),
  consumer_notes: z
    .array(z.string().min(1).max(500))
    .max(20)
    .default([])
    .describe("At most 20 entries, each at most 500 characters"),
  source_refs: z
    .array(sourceRefSchema)
    .max(20)
    .default([])
    .describe(
      "Verifiable anchors, so a card written from a stale session can be checked. " +
        "At most 20 entries",
    ),
  /**
   * Who needs to know this: BE, FE, MB, CLOUD. A label, not a permission — an
   * agent working on the front end still needs the rule it must not break. Omit
   * it and the card states no role, which is different from stating any of them.
   */
  roles: z
    .array(z.enum(ROLES))
    .max(4)
    .default([])
    .describe("Any of BE, FE, MB, CLOUD; omit if the fact is not specific to one"),
  tags: z.array(z.string().min(1)).max(20).default([]).describe("At most 20 entries"),
  author: z.string().min(1),
  expected_updated_at: z
    .string()
    .regex(ISO_TIMESTAMP)
    .optional()
    .describe(
      "The `updated_at` of the version you are replacing, exactly as the server " +
        "handed it out. Provide it and the publish is refused — writing nothing — " +
        "if somebody republished the card since, and the refusal names who did. " +
        "Omit it and the publish overwrites in place.",
    ),
  create_project: z
    .boolean()
    .default(false)
    .describe(
      "Only after a refusal: confirms the new project is meant to sit beside the " +
        "similar one already on the board, rather than being a misspelling of it.",
    ),
});

export type PublishInput = z.infer<typeof publishInputSchema>;

export const listCardsInputSchema = z.object({
  project: z
    .string()
    .min(1)
    .optional()
    .describe("Only this project; omit to sweep every project in the organization"),
  module: z.string().min(1).optional().describe("Only this module, e.g. checkout"),
  tags: z
    .array(z.string().min(1))
    .optional()
    .describe("Matches a card carrying any of these"),
  roles: z
    .array(z.enum(ROLES))
    .optional()
    .describe(
      "Matches a card carrying any of these roles, e.g. ['FE'] for what a front-end " +
        "reader needs. A card tagged BE and FE comes back for either; omit to narrow nothing",
    ),
  card_key: z
    .string()
    .min(1)
    .optional()
    .describe("Fetch exactly this card, by the key it was published under"),
  stale_only: z
    .boolean()
    .default(false)
    .describe("Only cards a later change note says are out of date"),
  disputed_only: z
    .boolean()
    .default(false)
    .describe(
      "Only cards a reader has an open dispute against. Combined with stale_only, " +
        "a card must be both",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe("Page size; the reply always states the total next to what it returned"),
});

export type ListCardsInput = z.infer<typeof listCardsInputSchema>;
