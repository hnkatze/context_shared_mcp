import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import { formatCardPage } from "./cards/format.js";
import { listCards, publishCard, searchCards } from "./cards/repository.js";
import { listCardsInputSchema, publishInputSchema } from "./cards/schema.js";
import { formatChanges } from "./changes/format.js";
import { publishChange, recentChanges, searchChanges } from "./changes/repository.js";
import { publishChangeInputSchema, recentChangesInputSchema } from "./changes/schema.js";
import {
  formatActiveClaims,
  formatClaimResult,
  formatReleaseResult,
} from "./claims/format.js";
import { activeClaims, claimWork, releaseWork } from "./claims/repository.js";
import {
  activeClaimsInputSchema,
  claimWorkInputSchema,
  releaseWorkInputSchema,
} from "./claims/schema.js";
import { formatReport, formatResolve } from "./disputes/format.js";
import { reportCardProblem, resolveDispute } from "./disputes/repository.js";
import {
  reportCardProblemInputSchema,
  resolveDisputeInputSchema,
} from "./disputes/schema.js";
import { scopeCoverage } from "./coverage.js";
import type { Db, KeyScope } from "./db/pool.js";
import { withTenant } from "./db/pool.js";
import { SKILL_DOC, USAGE_GUIDE } from "./guide.js";
import {
  ConfusableProjectError,
  formatProjects,
  listProjects,
  UnusableProjectNameError,
} from "./projects.js";
import { formatResults, searchInputSchema } from "./search.js";
import {
  listCardsOutputSchema,
  searchOutputSchema,
  toListCardsResult,
  toSearchResult,
} from "./structured.js";

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
};

function ok(text: string): ToolResult {
  return { content: [{ type: "text", text }] };
}

/**
 * The SDK rejects a tool that declares an outputSchema but returns no
 * structuredContent, and validates the value it does return. Errors skip that
 * check (isError), so fail() stays text-only on the two structured tools too.
 */
function okStructured(text: string, structuredContent: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text }], structuredContent };
}

function fail(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The two refusals a publisher can act on; anything else is a real failure. */
function describePublishError(error: unknown): string {
  if (error instanceof ConfusableProjectError) return error.message;
  if (error instanceof UnusableProjectNameError) return error.message;
  return describe(error);
}

/**
 * The scope is bound at construction, never read from shared state. Over HTTP one
 * instance serves exactly one caller's request, so a cached tenant would hand the
 * first caller's board to everyone after them.
 *
 * Every read and write goes through withTenant, which sets all three tenants GUCs
 * in one transaction: the org, the project set and the key's role. Nothing here
 * filters by project itself — the database does, so a tool that forgets cannot
 * widen what its caller may see.
 */
export function createContextServer(db: Db, scope: KeyScope): McpServer {
  const orgId = scope.orgId;
  const server = new McpServer({ name: "context-shared", version: "0.8.0" });

  /**
   * A refused row reaches the caller as a sentence about their key, not as the
   * name of a policy. The refusal itself is the database's: this only explains it.
   */
  function describeRefusal(error: unknown): string {
    const message = describe(error);
    if (!message.includes("row-level security policy")) return message;
    if (scope.role === "read") {
      return (
        "This key is read-only, so it cannot write to the board. A key cannot be both " +
        "reader and writer — ask for one with role 'write'."
      );
    }
    return (
      "This key is scoped to specific projects and that write landed outside them. " +
      `Publish into ${(scope.projectIds ?? []).join(", ")} or ask for a key that covers ` +
      "the project you meant."
    );
  }

  server.registerTool(
    "list_projects",
    {
      description:
        "List the projects in this organization, with how many context cards and how " +
        "many change notes each holds. Call this before publishing to see which names " +
        "are already in use.",
      inputSchema: z.object({}),
    },
    async (): Promise<ToolResult> => {
      try {
        return ok(formatProjects(await withTenant(db, scope, listProjects)));
      } catch (error) {
        return fail(describeRefusal(error));
      }
    },
  );

  server.registerTool(
    "publish_context",
    {
      description:
        "Publish a context card: what a consumer of this module cannot learn from the " +
        "code or the OpenAPI spec. This is for a durable fact about how the module " +
        "behaves. To record something that just changed, use publish_change instead. " +
        "Republishing the same card_key updates the card rather than creating a " +
        "duplicate. The project is created on first use.",
      inputSchema: publishInputSchema,
    },
    async (input): Promise<ToolResult> => {
      try {
        const result = await withTenant(db, scope, (client) =>
          publishCard(client, orgId, input),
        );
        const verb = result.created ? "Published" : "Updated";
        const note = result.projectCreated
          ? ` New project on the board: \`${result.project}\`.`
          : "";
        return ok(
          `${verb} \`${result.cardKey}\` in ${result.project}/${input.module}.${note}` +
            ` Version \`${result.updatedAt}\`.`,
        );
      } catch (error) {
        return fail(describePublishError(error));
      }
    },
  );

  server.registerTool(
    "publish_change",
    {
      description:
        "Publish a change note: something you changed, when it landed, and what the " +
        "people who consume it must do and must not do about it. This is the tool for " +
        "'I shipped X, here is what my teammates need to know' — including the test " +
        "cases that prove it works. At least one source_ref is required. Republishing " +
        "the same change_key corrects the note; a later change is a new key.",
      inputSchema: publishChangeInputSchema,
    },
    async (input): Promise<ToolResult> => {
      try {
        const result = await withTenant(db, scope, (client) =>
          publishChange(client, orgId, input),
        );
        const verb = result.created ? "Published" : "Updated";
        const projectNote = result.projectCreated
          ? ` New project on the board: \`${result.project}\`.`
          : "";
        const staleNote =
          result.supersededCards.length > 0
            ? ` Marked stale: ${result.supersededCards.map((k) => `\`${k}\``).join(", ")}.`
            : "";
        return ok(
          `${verb} change \`${result.changeKey}\` in ` +
            `${result.project}/${input.module}.${projectNote}${staleNote}` +
            ` Version \`${result.updatedAt}\`.`,
        );
      } catch (error) {
        return fail(describePublishError(error));
      }
    },
  );

  server.registerTool(
    "search_context",
    {
      description:
        "Search the shared board — cards and change notes together. Use it before " +
        "asking a teammate how a module behaves, before assuming an OpenAPI spec tells " +
        "the whole story, and to find out what somebody changed. Ask in plain prose. " +
        "Omitting project sweeps every project in the organization.",
      inputSchema: searchInputSchema,
      outputSchema: searchOutputSchema,
    },
    async (input): Promise<ToolResult> => {
      try {
        const results = await withTenant(db, scope, async (client) => ({
          cards: input.kind === "change" ? [] : await searchCards(client, input),
          changes: input.kind === "card" ? [] : await searchChanges(client, input),
        }));
        // A name of its own: `scope` in this factory is the key's, and shadowing it
        // here once silently sent a coverage query to the wrong tenant.
        const coverageScope = { project: input.project, module: input.module };
        // An empty result carries coverage, because only this handler can tell an
        // empty board from a query that missed. The text is rendered from the same
        // structured value the client receives.
        const empty = results.cards.length === 0 && results.changes.length === 0;
        const coverage = empty
          ? await withTenant(db, scope, (client) => scopeCoverage(client, coverageScope))
          : undefined;
        const structured = toSearchResult(results.cards, results.changes, coverage);
        return okStructured(formatResults(structured, coverageScope), structured);
      } catch (error) {
        return fail(describeRefusal(error));
      }
    },
  );

  server.registerTool(
    "list_cards",
    {
      description:
        "List context cards deterministically, ordered project, module, card_key, so " +
        "the same filters always give the same page. Use it when you want everything " +
        "about a module rather than a guess at a query. All filters are optional; " +
        "omitting them sweeps the organization. The reply states the total beside the " +
        "number returned, and a card a later change note supersedes is labelled with " +
        "that change_key and date, never hidden (stale_only shows only those). A card " +
        "with open disputes is labelled DISPUTED with their number, never hidden " +
        "either (disputed_only shows only those).",
      inputSchema: listCardsInputSchema,
      outputSchema: listCardsOutputSchema,
    },
    async (input): Promise<ToolResult> => {
      try {
        const page = await withTenant(db, scope, (client) => listCards(client, input));
        const structured = toListCardsResult(page);
        return okStructured(formatCardPage(structured), structured);
      } catch (error) {
        return fail(describeRefusal(error));
      }
    },
  );

  server.registerTool(
    "report_card_problem",
    {
      description:
        "Say that a card is wrong. Use it when you read a card, tried what it says, and " +
        "found otherwise. This records doubt; it does not edit the card, and the card " +
        "stays readable, labelled DISPUTED with the number of open disputes. The project " +
        "and the card_key must already exist: an unknown card_key is refused and the " +
        "reply lists the keys that do exist.",
      inputSchema: reportCardProblemInputSchema,
    },
    async (input): Promise<ToolResult> => {
      try {
        const result = await withTenant(db, scope, (client) =>
          reportCardProblem(client, orgId, input),
        );
        return ok(formatReport(result, input.project, input.card_key));
      } catch (error) {
        return fail(describeRefusal(error));
      }
    },
  );

  server.registerTool(
    "resolve_dispute",
    {
      description:
        "Close every open dispute on a card, once it was republished or the report " +
        "turned out wrong. Closing keeps the rows as history, with who settled them, " +
        "and the DISPUTED label goes away. It says plainly when nothing was open.",
      inputSchema: resolveDisputeInputSchema,
    },
    async (input): Promise<ToolResult> => {
      try {
        const result = await withTenant(db, scope, (client) =>
          resolveDispute(client, input),
        );
        return ok(formatResolve(result, input.project, input.card_key, input.note));
      } catch (error) {
        return fail(describeRefusal(error));
      }
    },
  );

  server.registerTool(
    "recent_changes",
    {
      description:
        "The feed: what changed lately, newest first. Call this when you know somebody " +
        "touched something but not what to search for — after a deploy, before picking " +
        "up work on a module a teammate has been in, or when returning from time off.",
      inputSchema: recentChangesInputSchema,
    },
    async (input): Promise<ToolResult> => {
      try {
        const changes = await withTenant(db, scope, (client) =>
          recentChanges(client, input),
        );
        return ok(formatChanges(changes));
      } catch (error) {
        return fail(describeRefusal(error));
      }
    },
  );

  server.registerTool(
    "claim_work",
    {
      description:
        "Declare that you are working on a subject right now — a module, a " +
        "directory, a file, a ticket. This is coordination state, not knowledge: it " +
        "never appears in search_context, and it expires on its own. Call it before " +
        "you start editing so the next agent sees you coming instead of finding " +
        "your edits. Calling it again for the same subject extends the claim rather " +
        "than stacking a second one. Overlapping claims are reported, never " +
        "enforced: nothing here can stop another agent, only tell it.",
      inputSchema: claimWorkInputSchema,
    },
    async (input): Promise<ToolResult> => {
      try {
        const result = await withTenant(db, scope, (client) =>
          claimWork(client, orgId, input),
        );
        return ok(formatClaimResult(result, input.project));
      } catch (error) {
        return fail(describeRefusal(error));
      }
    },
  );

  server.registerTool(
    "release_work",
    {
      description:
        "Drop your own claim when you are done, or when you are handing the subject " +
        "to somebody else. Releasing a claim you do not hold is refused and names " +
        "the holder: a claim belongs to whoever declared it, and a silent delete " +
        "would be a way to seize someone else's work.",
      inputSchema: releaseWorkInputSchema,
    },
    async (input): Promise<ToolResult> => {
      try {
        const result = await withTenant(db, scope, (client) =>
          releaseWork(client, input),
        );
        return ok(formatReleaseResult(result, input.project, input.subject));
      } catch (error) {
        return fail(describeRefusal(error));
      }
    },
  );

  server.registerTool(
    "whats_being_worked_on",
    {
      description:
        "The live claims: who is working on what right now, soonest to expire " +
        "first. Call it before picking up a subject so you do not duplicate " +
        "somebody else's work. Expired claims are never shown, so an empty answer " +
        "means nobody declared anything — not that nobody is working.",
      inputSchema: activeClaimsInputSchema,
    },
    async (input): Promise<ToolResult> => {
      try {
        const claims = await withTenant(db, scope, (client) =>
          activeClaims(client, input),
        );
        return ok(formatActiveClaims(claims, input.project));
      } catch (error) {
        return fail(describeRefusal(error));
      }
    },
  );

  server.registerTool(
    "usage_guide",
    {
      description:
        "How this board expects to be used: when to publish a card and when a change " +
        "note, what clears each quality gate, how a project gets named, and how to " +
        "search before asking a teammate. Read it once per session, before the first " +
        "publish.",
      inputSchema: z.object({
        as_skill: z
          .boolean()
          .default(false)
          .describe("Return the guide as a SKILL.md file, ready to drop into an agent"),
      }),
    },
    (input): ToolResult => ok(input.as_skill ? SKILL_DOC : USAGE_GUIDE),
  );

  return server;
}
