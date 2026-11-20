import * as z from "zod/v4";

import { sourceRefSchema } from "../refs.js";

/**
 * Accepts a date or a full timestamp. Validated here rather than left to
 * Postgres so a malformed value comes back as a readable refusal instead of a
 * cast error from three layers down.
 */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ][\d:.+-]*Z?)?$/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ][\d:.+-]*Z?$/;

export const testCaseSchema = z.object({
  scenario: z
    .string()
    .min(1)
    .max(500)
    .describe("What a tester does, in one line of at most 500 characters"),
  expected: z
    .string()
    .min(1)
    .max(500)
    .describe("What must happen for the change to be correct, at most 500 characters"),
});

export const publishChangeInputSchema = z.object({
  project: z
    .string()
    .min(1)
    .describe(
      "Project this change belongs to, written however you say it. It is created " +
        "on first use; a near-miss of an existing project is refused instead.",
    ),
  module: z.string().min(1).describe("Feature or module that changed, e.g. checkout"),
  change_key: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/)
    .describe(
      "Stable kebab-case slug for this change. Republishing it corrects the note; " +
        "a later change to the same module is a new key, not an edit of this one.",
    ),
  title: z
    .string()
    .min(1)
    .max(300)
    .describe("One line: what happened, at most 300 characters"),
  what_changed: z
    .string()
    .min(1)
    .max(4000)
    .describe(
      "The delta in prose — endpoints, fields, behaviour, defaults. At most 4000 characters",
    ),
  why: z
    .string()
    .min(1)
    .max(4000)
    .describe("The reason the change was made, at most 4000 characters"),
  impact: z
    .string()
    .min(1)
    .max(4000)
    .optional()
    .describe(
      "Who this breaks and how. Omit when it breaks nobody. At most 4000 characters",
    ),
  do_this: z
    .array(z.string().min(1).max(500))
    .max(20)
    .default([])
    .describe(
      "What a consumer has to do now, one action per entry. At most 20 entries, " +
        "each at most 500 characters",
    ),
  do_not: z
    .array(z.string().min(1).max(500))
    .max(20)
    .default([])
    .describe(
      "What a consumer must stop doing, or would reasonably assume and get wrong. " +
        "The half a diff never tells you. At most 20 entries, each at most 500 characters.",
    ),
  test_cases: z
    .array(testCaseSchema)
    .max(20)
    .default([])
    .describe(
      "How a reader proves the change works on their side. At most 20 entries",
    ),
  source_refs: z
    .array(sourceRefSchema)
    .min(1)
    .max(20)
    .describe(
      "At least one commit, PR, endpoint or file, at most 20. This is the gate: a " +
        "change note with nothing verifiable behind it cannot be told apart from a rumour.",
    ),
  supersedes_cards: z
    .array(z.string().min(1))
    .max(20)
    .default([])
    .describe(
      "card_keys this change made stale, so a reader knows not to trust them. " +
        "At most 20 entries",
    ),
  tags: z.array(z.string().min(1)).max(20).default([]).describe("At most 20 entries"),
  author: z.string().min(1),
  occurred_at: z
    .string()
    .regex(ISO_DATE)
    .optional()
    .describe(
      "When the change landed, if that is not today. Defaults to now on a new note, " +
        "and is left untouched when an existing note is corrected.",
    ),
  expected_updated_at: z
    .string()
    .regex(ISO_TIMESTAMP)
    .optional()
    .describe(
      "The `updated_at` of the version you are replacing, exactly as the server " +
        "handed it out. Provide it and the publish is refused — writing nothing — " +
        "if somebody republished the note since, and the refusal names who did. " +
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

export const recentChangesInputSchema = z.object({
  project: z.string().min(1).optional().describe("Omit to sweep every project in the org"),
  module: z.string().min(1).optional(),
  since: z
    .string()
    .regex(ISO_DATE)
    .optional()
    .describe("Only changes that happened on or after this date, e.g. 2026-08-01"),
  limit: z.number().int().min(1).max(50).default(10),
});

export type PublishChangeInput = z.infer<typeof publishChangeInputSchema>;
export type RecentChangesInput = z.infer<typeof recentChangesInputSchema>;
