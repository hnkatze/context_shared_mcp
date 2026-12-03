import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import pg from "pg";

const DATABASE_URL = "postgres://mcp_app:mcp@localhost:55432/context_shared";
const API_KEY = "ctx_dev_key";
const RIVAL_KEY = "ctx_rival_key";
/** A key scoped to one project: the half of the scope rule the org-wide keys cannot exercise. */
const SCOPED_KEY = "ctx_scoped_probe";
const SCOPED_PROJECT = "checkout";
/** Another project of the same organization, outside the key above. */
const OTHER_PROJECT = "billing";

const WHY =
  "The Swagger shows a plain string field, but the key is only unique within a " +
  "merchant and expires after 24h, so a retry the next day silently creates a " +
  "second order instead of returning the first one.";

const POOLER_WHY =
  "Nothing in the connection string says so, but a serverless instance must dial " +
  "the transaction pooler on 6543 and cap its pool at one, because many isolated " +
  "instances exhaust Postgres long before the traffic does.";

let failures = 0;

function check(name: string, passed: boolean, detail?: string): void {
  if (passed) {
    console.log(`  ok   ${name}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL ${name}${detail === undefined ? "" : `\n       ${detail}`}`);
}

type CallResult = Awaited<ReturnType<Client["callTool"]>>;

function textOf(result: CallResult): string {
  const content: unknown = result.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: unknown) => {
      if (typeof block !== "object" || block === null) return "";
      const record = block as Record<string, unknown>;
      return record["type"] === "text" && typeof record["text"] === "string"
        ? record["text"]
        : "";
    })
    .join("\n");
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function cardPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    project: "checkout",
    module: "checkout",
    card_key: "idempotency-scope",
    summary: "Idempotency keys are scoped per merchant",
    why_not_obvious: WHY,
    decisions: [
      {
        choice: "Scope the key to the merchant",
        rejected: "Globally unique keys",
        reason: "Two merchants legitimately reuse the same client-generated id",
      },
    ],
    gotchas: ["A retry after 24h creates a second order"],
    consumer_notes: ["The FE must regenerate the key per attempt, not per session"],
    source_refs: [{ kind: "endpoint", ref: "POST /v1/orders" }],
    tags: ["idempotency", "orders"],
    author: "be-dev",
    ...overrides,
  };
}

const WINDOW_CHANGE =
  "The idempotency key used to survive 24h. It now expires after 60 minutes, and a " +
  "key reused past that point creates a second order instead of returning the first.";

/**
 * Deliberately anchored to the same endpoint the card names, and only in
 * source_refs: neither the title nor the prose repeats the route, so a search
 * that finds this note proves the ref reached the index rather than the title.
 */
function changePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    project: "checkout",
    module: "orders",
    change_key: "idempotency-window-2026-08",
    title: "The idempotency window on the order-creation endpoint dropped to 1h",
    what_changed: WINDOW_CHANGE,
    why: "The 24h window held merchant keys long enough to collide during batch replays",
    impact: "Any caller that retries an order more than an hour after the first attempt",
    do_this: ["Regenerate the idempotency key per attempt, not per session"],
    do_not: ["Do not reuse a stale key to check whether an order already exists"],
    test_cases: [
      {
        scenario: "Retry with the same key after 61 minutes",
        expected: "A second order is created, not the original returned",
      },
    ],
    source_refs: [
      { kind: "pr", ref: "https://github.com/acme/api/pull/412" },
      { kind: "endpoint", ref: "POST /v1/orders" },
    ],
    supersedes_cards: ["idempotency-scope"],
    tags: ["orders", "idempotency"],
    author: "gustavo",
    occurred_at: "2026-08-14",
    ...overrides,
  };
}

function makeTransport(apiKey: string): StdioClientTransport {
  return new StdioClientTransport({
    command: process.execPath,
    args: ["dist/stdio.js"],
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
      CONTEXT_SHARED_DATABASE_URL: DATABASE_URL,
      CONTEXT_SHARED_API_KEY: apiKey,
    },
  });
}


/**
 * The suite asserts insert-versus-update and first-time project creation, so it
 * cannot inherit either from a previous run. Clearing through the same tenant
 * mechanism the server uses keeps the test honest about what an ordinary role may do.
 */
async function resetCards(): Promise<void> {
  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  try {
    for (const key of [API_KEY, RIVAL_KEY]) {
      const resolved = await pool.query<{ org_id: string | null }>(
        "select app.resolve_api_key($1) as org_id",
        [key],
      );
      const orgId = resolved.rows[0]?.org_id;
      if (orgId === null || orgId === undefined) {
        throw new Error(`seed key ${key} did not resolve to an org; run scripts/dev-up.sh`);
      }
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query("select set_config('app.current_org_id', $1, true)", [orgId]);
        await client.query("delete from claims");
        await client.query("delete from change_notes");
        await client.query("delete from cards");
        await client.query("delete from projects where slug not in ('checkout', 'billing')");
        // La key acotada que usan las aserciones de alcance: existe sólo para esta suite.
        await client.query(
          `insert into api_keys (org_id, name, key_prefix, key_hash, role)
           values ($1, 'scoped-probe', 'ctx_scoped_p',
                   encode(sha256(convert_to($2, 'utf8')), 'hex'), 'write')
           on conflict (key_hash) do nothing`,
          [orgId, SCOPED_KEY],
        );
        await client.query(
          `insert into api_key_projects (api_key_id, org_id, project_id)
           select k.id, k.org_id, p.id
             from api_keys k
             join projects p on p.org_id = k.org_id
            where k.key_hash = encode(sha256(convert_to($1, 'utf8')), 'hex')
              and p.slug = $2
           on conflict do nothing`,
          [SCOPED_KEY, SCOPED_PROJECT],
        );
        await client.query("commit");
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  await resetCards();

  const client = new Client({ name: "context-shared-e2e", version: "0.1.0" });
  const transport = makeTransport(API_KEY);

  await client.connect(transport);

  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  check(
    "exposes the twelve tools",
    names.join(",") ===
      "claim_work,list_cards,list_projects,publish_change,publish_context,recent_changes," +
        "release_work,report_card_problem,resolve_dispute,search_context,usage_guide," +
        "whats_being_worked_on",
    `got: ${names.join(",")}`,
  );

  // ------------------------------------------- a claim is coordination, not knowledge

  const claimed = await client.callTool({
    name: "claim_work",
    arguments: {
      project: "checkout",
      subject: "mcp/src/oauth",
      agent: "agent-one",
      note: "rewriting the consent page",
    },
  });
  check("claim_work claims a subject", textOf(claimed).startsWith("Claimed"), textOf(claimed));
  check("a lone claim reports no overlap", !textOf(claimed).includes("overlap"), textOf(claimed));

  const nested = await client.callTool({
    name: "claim_work",
    arguments: { project: "checkout", subject: "mcp/src/oauth/routes.ts", agent: "agent-two" },
  });
  check(
    "a nested subject overlaps the directory that holds it",
    textOf(nested).includes("1 other claim(s) overlap"),
    textOf(nested),
  );
  check(
    "an overlap is reported, never refused",
    nested.isError !== true && textOf(nested).startsWith("Claimed"),
    textOf(nested),
  );

  const extended = await client.callTool({
    name: "claim_work",
    arguments: {
      project: "checkout",
      subject: "mcp/src/oauth",
      agent: "agent-one",
      ttl_minutes: 90,
    },
  });
  check(
    "re-claiming extends instead of duplicating",
    textOf(extended).startsWith("Extended"),
    textOf(extended),
  );

  const board = textOf(
    await client.callTool({ name: "whats_being_worked_on", arguments: { project: "checkout" } }),
  );
  check("whats_being_worked_on lists both claims", board.includes("Active claims (2)"), board);

  const unknown = await client.callTool({
    name: "claim_work",
    arguments: { project: "no-such-project", subject: "x", agent: "agent-one" },
  });
  check(
    "a claim never creates the project it names",
    unknown.isError === true && textOf(unknown).includes("no project"),
    textOf(unknown),
  );

  const seized = await client.callTool({
    name: "release_work",
    arguments: { project: "checkout", subject: "mcp/src/oauth", agent: "agent-two" },
  });
  check(
    "releasing a claim you do not hold names the holder",
    seized.isError !== true && textOf(seized).includes("held by agent-one"),
    textOf(seized),
  );

  const released = await client.callTool({
    name: "release_work",
    arguments: { project: "checkout", subject: "mcp/src/oauth", agent: "agent-one" },
  });
  check("the holder can release its own claim", textOf(released).startsWith("Released"), textOf(released));

  const notFoundOnTheBoard = textOf(
    await client.callTool({ name: "search_context", arguments: { query: "rewriting the consent page" } }),
  );
  check(
    "a claim never shows up in search_context",
    !notFoundOnTheBoard.includes("mcp/src/oauth"),
    notFoundOnTheBoard,
  );

  const projects = textOf(await client.callTool({ name: "list_projects", arguments: {} }));
  check(
    "list_projects shows the seeded projects",
    projects.includes("checkout") && projects.includes("billing"),
    projects,
  );

  const created = await client.callTool({
    name: "publish_context",
    arguments: cardPayload(),
  });
  check("publish creates a card", textOf(created).startsWith("Published"), textOf(created));

  const found = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { query: "idempotency" },
    }),
  );
  check("search finds it by text", found.includes("scoped per merchant"), found);
  check("search renders the why first", found.includes("Why this is not obvious"));
  check("search renders the rejected alternative", found.includes("Globally unique keys"));

  const republished = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({ summary: "Idempotency keys are scoped per merchant and expire in 24h" }),
  });
  check(
    "republishing the same key updates",
    textOf(republished).startsWith("Updated"),
    textOf(republished),
  );

  const afterUpdate = textOf(
    await client.callTool({ name: "search_context", arguments: { query: "idempotency" } }),
  );
  check(
    "republishing did not duplicate",
    occurrences(afterUpdate, "key: `idempotency-scope`") === 1,
    afterUpdate,
  );
  check("the update is visible", afterUpdate.includes("expire in 24h"), afterUpdate);

  // The reason the board exists: an agent asks in prose, not in boolean syntax.
  const naturalQuestion = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { query: "how do idempotency keys behave when a request is retried" },
    }),
  );
  check(
    "a natural-language question finds the card",
    naturalQuestion.includes("idempotency-scope"),
    naturalQuestion,
  );

  const quotedPhrase = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { query: "\"scoped per merchant\"" },
    }),
  );
  check("a quoted phrase still works", quotedPhrase.includes("idempotency-scope"), quotedPhrase);

  const byTag = textOf(
    await client.callTool({ name: "search_context", arguments: { tags: ["orders"] } }),
  );
  check("search by tag works", byTag.includes("scoped per merchant"), byTag);

  const empty = textOf(
    await client.callTool({ name: "search_context", arguments: { query: "nonexistentterm" } }),
  );
  // The old bare "Nothing on the board matched" is gone by design: the board has
  // a card here, so the reply must say the query missed rather than the board being empty.
  check(
    "empty search explains itself",
    empty.includes("matched none of them") && !empty.includes("Nothing on the board matched"),
    empty,
  );

  const thin = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({ card_key: "thin-card", why_not_obvious: "idk" }),
  });
  check("a thin why_not_obvious is rejected", thin.isError === true, textOf(thin));

  // ------------------------------------------ a project is a name, not a registration

  const newProject = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      project: "BipBip BackOffice",
      module: "db",
      card_key: "pooler-limit",
      summary: "Serverless callers must dial the transaction pooler",
      why_not_obvious: POOLER_WHY,
      tags: ["db"],
    }),
  });
  check(
    "publishing under an unknown name creates the project",
    textOf(newProject).startsWith("Published") &&
      textOf(newProject).includes("bipbip-backoffice"),
    textOf(newProject),
  );

  const withNew = textOf(await client.callTool({ name: "list_projects", arguments: {} }));
  check(
    "the created project keeps the name as written",
    withNew.includes("`bipbip-backoffice` — BipBip BackOffice"),
    withNew,
  );

  const confusable = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      project: "bipbipbackoffice",
      card_key: "typo-card",
      why_not_obvious: POOLER_WHY,
    }),
  });
  check(
    "a near-miss name is refused instead of forking the board",
    confusable.isError === true && textOf(confusable).includes("bipbip-backoffice"),
    textOf(confusable),
  );

  const afterRefusal = textOf(await client.callTool({ name: "list_projects", arguments: {} }));
  check(
    "the refused name created nothing",
    !afterRefusal.includes("`bipbipbackoffice`"),
    afterRefusal,
  );

  const forced = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      project: "bipbipbackoffice",
      card_key: "typo-card",
      why_not_obvious: POOLER_WHY,
      create_project: true,
    }),
  });
  check(
    "create_project overrides the guard when the split is deliberate",
    textOf(forced).startsWith("Published"),
    textOf(forced),
  );

  const acrossProjects = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { query: "pooler", limit: 50 },
    }),
  );
  check(
    "an unfiltered search reaches every project in the org",
    acrossProjects.includes("pooler-limit"),
    acrossProjects,
  );

  // ------------------------------------------------- change notes: what someone shipped

  const changePublished = await client.callTool({
    name: "publish_change",
    arguments: changePayload(),
  });
  check(
    "publish_change creates a note and reports what it made stale",
    textOf(changePublished).startsWith("Published change") &&
      textOf(changePublished).includes("idempotency-scope"),
    textOf(changePublished),
  );

  const unanchored = await client.callTool({
    name: "publish_change",
    arguments: changePayload({ change_key: "unanchored-note", source_refs: [] }),
  });
  check(
    "a change note with no source_refs is refused",
    unanchored.isError === true,
    textOf(unanchored),
  );

  // The question the board exists to answer: what happened to an endpoint I
  // consume. Neither entry names the route anywhere but in source_refs, so this
  // fails the moment the index fix is reverted.
  const byEndpoint = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { query: "POST /v1/orders", limit: 50 },
    }),
  );
  check(
    "an endpoint named only in source_refs finds the change note",
    byEndpoint.includes("change: `idempotency-window-2026-08`"),
    byEndpoint,
  );
  check(
    "and finds the card that names the same endpoint",
    byEndpoint.includes("key: `idempotency-scope`"),
    byEndpoint,
  );
  check(
    "changes are rendered above cards",
    byEndpoint.indexOf("# Changes") < byEndpoint.indexOf("# Cards"),
    byEndpoint,
  );
  check("the note carries what not to do", byEndpoint.includes("**Do not**"), byEndpoint);
  check(
    "the note carries its test cases",
    byEndpoint.includes("Retry with the same key after 61 minutes"),
    byEndpoint,
  );
  check(
    "the note names the card it made stale",
    byEndpoint.includes("Supersedes cards"),
    byEndpoint,
  );

  const changesOnly = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { query: "idempotency", kind: "change", limit: 50 },
    }),
  );
  check(
    "kind narrows the sweep to change notes",
    changesOnly.includes("change: `idempotency-window-2026-08`") &&
      !changesOnly.includes("# Cards"),
    changesOnly,
  );

  const cardsOnly = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { query: "idempotency", kind: "card", limit: 50 },
    }),
  );
  check(
    "kind narrows the sweep to cards",
    cardsOnly.includes("key: `idempotency-scope`") && !cardsOnly.includes("# Changes"),
    cardsOnly,
  );

  // ------------------------------------------------------------------------ the feed

  const newer = await client.callTool({
    name: "publish_change",
    arguments: changePayload({
      change_key: "order-status-enum-2026-08",
      title: "A fifth value joined the order status enum",
      what_changed: 'status can now be "held", between "pending" and "paid"',
      why: "Manual review for flagged merchants needed a state of its own",
      source_refs: [{ kind: "commit", ref: "9f2c1ab" }],
      supersedes_cards: [],
      occurred_at: "2026-08-17",
    }),
  });
  check(
    "a later change to the same module is a second note, not an edit",
    textOf(newer).startsWith("Published change"),
    textOf(newer),
  );

  const feed = textOf(
    await client.callTool({ name: "recent_changes", arguments: { limit: 50 } }),
  );
  check(
    "the feed is newest first",
    feed.indexOf("order-status-enum-2026-08") < feed.indexOf("idempotency-window-2026-08"),
    feed,
  );

  const sinceFilter = textOf(
    await client.callTool({
      name: "recent_changes",
      arguments: { since: "2026-08-16", limit: 50 },
    }),
  );
  check(
    "since drops what happened before it",
    sinceFilter.includes("order-status-enum-2026-08") &&
      !sinceFilter.includes("idempotency-window-2026-08"),
    sinceFilter,
  );

  // ------------------------------------------------------- correcting, not overwriting

  const withoutDate = changePayload();
  delete withoutDate["occurred_at"];
  const corrected = await client.callTool({
    name: "publish_change",
    arguments: {
      ...withoutDate,
      what_changed: "Corrected: the window runs from first receipt, not from response",
    },
  });
  check(
    "republishing a change_key corrects the note",
    textOf(corrected).startsWith("Updated change"),
    textOf(corrected),
  );

  const afterCorrection = textOf(
    await client.callTool({ name: "recent_changes", arguments: { limit: 50 } }),
  );
  check(
    "correcting a note did not duplicate it",
    occurrences(afterCorrection, "change: `idempotency-window-2026-08`") === 1,
    afterCorrection,
  );
  check(
    "the correction is visible",
    afterCorrection.includes("from first receipt"),
    afterCorrection,
  );
  check(
    "correcting a note left the date the change landed alone",
    afterCorrection.includes("happened 2026-08-14"),
    afterCorrection,
  );

  const counted = textOf(await client.callTool({ name: "list_projects", arguments: {} }));
  check(
    "list_projects counts changes beside cards",
    /`checkout` — Checkout \(\d+ cards, 2 changes[,)]/.test(counted),
    counted,
  );

  // ---------------------------------------------------------------- usage guide

  const guide = textOf(await client.callTool({ name: "usage_guide", arguments: {} }));
  check("usage_guide states the card quality gate", guide.includes("why_not_obvious"), guide);
  check(
    "usage_guide states the change note gate",
    guide.includes("source_refs") && guide.includes("rumour"),
    guide,
  );
  // The guide is the contract an agent learns first. A sentence that used to be true and is not
  // any more is worse than a missing one: this is the check that pins the correction.
  check(
    "usage_guide says the key carries its own scope",
    guide.includes("Your key decides all three") && guide.includes("Read or write"),
    guide,
  );
  check(
    "usage_guide says a read key cannot write",
    guide.includes("the database refuses the write"),
    guide,
  );
  check(
    "usage_guide documents roles as labels",
    guide.includes("who needs to know it") && guide.includes("BE, FE, MB, CLOUD"),
    guide,
  );

  check(
    "usage_guide names the tools it documents",
    guide.includes("publish_context") &&
      guide.includes("publish_change") &&
      guide.includes("recent_changes"),
    guide,
  );

  const skill = textOf(
    await client.callTool({ name: "usage_guide", arguments: { as_skill: true } }),
  );
  check("usage_guide can emit a skill file", skill.startsWith("---\nname:"), skill);


  // ---------------------------------------------------------------- isolation

  // A second org, reached with its own API key through its own server process.
  const rival = new Client({ name: "context-shared-e2e-rival", version: "0.1.0" });
  await rival.connect(makeTransport(RIVAL_KEY));

  const rivalPublish = await rival.callTool({
    name: "publish_context",
    arguments: cardPayload({
      card_key: "rival-only-fact",
      summary: "Rival pricing tiers are resolved at checkout time",
      why_not_obvious:
        "This card belongs to another organization entirely and must never surface " +
        "in the first tenant's searches, no matter how the query is phrased.",
      tags: ["orders", "rival"],
    }),
  });
  check(
    "the second org can publish into its own checkout project",
    textOf(rivalPublish).startsWith("Published"),
    textOf(rivalPublish),
  );

  const rivalSees = textOf(
    await rival.callTool({ name: "search_context", arguments: { query: "rival" } }),
  );
  check("the second org sees its own card", rivalSees.includes("rival-only-fact"), rivalSees);

  const rivalLooksForOurs = textOf(
    await rival.callTool({ name: "search_context", arguments: { query: "idempotency" } }),
  );
  check(
    "the second org cannot read the first org's cards",
    !rivalLooksForOurs.includes("idempotency-scope"),
    rivalLooksForOurs,
  );

  const weLookForTheirs = textOf(
    await client.callTool({ name: "search_context", arguments: { query: "rival" } }),
  );
  check(
    "the first org cannot read the second org's cards",
    !weLookForTheirs.includes("rival-only-fact"),
    weLookForTheirs,
  );

  const broadSweep = textOf(
    await client.callTool({ name: "search_context", arguments: { tags: ["orders"], limit: 50 } }),
  );
  check(
    "a broad tag sweep stays inside the tenant",
    broadSweep.includes("idempotency-scope") && !broadSweep.includes("rival-only-fact"),
    broadSweep,
  );

  const rivalFeed = textOf(
    await rival.callTool({ name: "recent_changes", arguments: { limit: 50 } }),
  );
  check(
    "the second org's feed holds none of the first org's changes",
    !rivalFeed.includes("idempotency-window-2026-08"),
    rivalFeed,
  );

  const rivalSearchesChanges = textOf(
    await rival.callTool({
      name: "search_context",
      arguments: { query: "POST /v1/orders", kind: "change", limit: 50 },
    }),
  );
  check(
    "change notes do not cross the tenant boundary on search either",
    !rivalSearchesChanges.includes("idempotency-window-2026-08"),
    rivalSearchesChanges,
  );

  const rivalProjects = textOf(
    await rival.callTool({ name: "list_projects", arguments: {} }),
  );
  check(
    "project listing is tenant scoped",
    rivalProjects.includes("checkout") && !rivalProjects.includes("billing"),
    rivalProjects,
  );

  // --- publish concurrency guard (expected_updated_at) ---
  // Placed last and keyed on its own words so the earlier counts and searches
  // never see these rows.
  const versionOf = (text: string): string | undefined =>
    /Version `([^`]+)`/.exec(text)?.[1];
  const searchFor = async (query: string): Promise<string> =>
    textOf(await client.callTool({ name: "search_context", arguments: { query } }));

  const guardedFirst = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      card_key: "guard-ledger-rounding",
      summary: "Zorblatt ledger rounds half to even",
    }),
  });
  const versionOne = versionOf(textOf(guardedFirst));
  // Without the version in the success text a caller has nothing to guard its next write with.
  check("publish_context reports the version it created", versionOne !== undefined, textOf(guardedFirst));

  const guardedUpdate = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      card_key: "guard-ledger-rounding",
      summary: "Zorblatt ledger rounds half to even, winner",
      // A different author from the one holding versionOne, so the refusal has a
      // name to report that is not simply our own echoed back at us.
      author: "guarded-winner",
      expected_updated_at: versionOne,
    }),
  });
  const versionTwo = versionOf(textOf(guardedUpdate));
  // A matching version is the happy path; the new version must move or chained guarded writes could never be told apart.
  check(
    "a guarded republish with the current version updates and returns a new version",
    guardedUpdate.isError !== true &&
      textOf(guardedUpdate).startsWith("Updated") &&
      versionTwo !== undefined &&
      versionTwo !== versionOne,
    textOf(guardedUpdate),
  );

  const stale = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      card_key: "guard-ledger-rounding",
      summary: "Zorblatt ledger loser overwrite",
      expected_updated_at: versionOne,
    }),
  });
  check(
    "a stale expected_updated_at is refused, naming who won and the version",
    stale.isError === true &&
      textOf(stale).includes("changed since you read it") &&
      textOf(stale).includes("guarded-winner") &&
      versionTwo !== undefined &&
      textOf(stale).includes(versionTwo),
    textOf(stale),
  );
  // The refusal text alone proves nothing: the data loss this guard exists to stop is a write that happens anyway.
  const afterStale = await searchFor("Zorblatt ledger");
  check(
    "a refused stale publish wrote nothing",
    afterStale.includes("winner") && !afterStale.includes("loser overwrite"),
    afterStale,
  );

  const ghost = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      card_key: "guard-ghost-card",
      summary: "Quixnarf phantom card that must never exist",
      expected_updated_at: "2026-01-01T00:00:00.000Z",
    }),
  });
  check(
    "a guarded publish of a key that does not exist is refused",
    ghost.isError === true && textOf(ghost).includes("no card"),
    textOf(ghost),
  );
  // The refusal has to hand back what does exist. A caller who typed the wrong
  // key should not need a second round trip to discover the right one.
  check(
    "the refusal names the cards that do exist in that project",
    textOf(ghost).includes("The cards in checkout"),
    textOf(ghost),
  );
  // "Update version X" must not be satisfiable by creating a row that was never there.
  const ghostSearch = await searchFor("Quixnarf phantom");
  check(
    "a refused guarded publish created nothing",
    !ghostSearch.includes("guard-ghost-card") && !ghostSearch.includes("Quixnarf"),
    ghostSearch,
  );

  const unguarded = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      card_key: "guard-ledger-rounding",
      summary: "Zorblatt ledger deliberate unguarded overwrite",
    }),
  });
  // The field is optional so existing callers must keep their last-write-wins behaviour.
  const afterUnguarded = await searchFor("Zorblatt ledger");
  check(
    "omitting expected_updated_at still overwrites",
    unguarded.isError !== true &&
      textOf(unguarded).startsWith("Updated") &&
      afterUnguarded.includes("deliberate unguarded overwrite"),
    textOf(unguarded) + "\n" + afterUnguarded,
  );

  const raceBase = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      card_key: "guard-race-card",
      summary: "Blimpwick race card baseline",
    }),
  });
  const raceVersion = versionOf(textOf(raceBase));
  // Check-then-write must be atomic: two writers holding the same version cannot both win.
  const raced = await Promise.all(
    ["alpha", "beta"].map((who) =>
      client.callTool({
        name: "publish_context",
        arguments: cardPayload({
          card_key: "guard-race-card",
          summary: `Blimpwick race card by ${who}`,
          expected_updated_at: raceVersion,
        }),
      }),
    ),
  );
  const raceWins = raced.filter((r) => r.isError !== true).length;
  const raceRefusals = raced.filter((r) => r.isError === true).length;
  check(
    "of two concurrent guarded publishes exactly one wins",
    raceBase.isError !== true && raceWins === 1 && raceRefusals === 1,
    raced.map((r) => textOf(r)).join("\n"),
  );

  const guardedChange = await client.callTool({
    name: "publish_change",
    arguments: changePayload({
      change_key: "guard-change-note",
      title: "Snazzlewick original change title",
      supersedes_cards: [],
    }),
  });
  const changeVersion = versionOf(textOf(guardedChange));
  const changeUpdate = await client.callTool({
    name: "publish_change",
    arguments: changePayload({
      change_key: "guard-change-note",
      title: "Snazzlewick first correction",
      supersedes_cards: [],
      author: "note-winner",
      expected_updated_at: changeVersion,
    }),
  });
  const staleChange = await client.callTool({
    name: "publish_change",
    arguments: changePayload({
      change_key: "guard-change-note",
      title: "Snazzlewick stale correction",
      supersedes_cards: [],
      expected_updated_at: changeVersion,
    }),
  });
  // Change notes have their own publish path, so the guard needs its own proof; the intermediate correction makes the version stale.
  const changeSearch = await searchFor("Snazzlewick");
  check(
    "a stale correction of a change note is refused and writes nothing",
    changeVersion !== undefined &&
      changeUpdate.isError !== true &&
      staleChange.isError === true &&
      textOf(staleChange).includes("changed since you read it") &&
      textOf(staleChange).includes("note-winner") &&
      changeSearch.includes("first correction") &&
      !changeSearch.includes("stale correction"),
    textOf(staleChange) + "\n" + changeSearch,
  );

  // Same affordance on the change-note path: the note being corrected does not
  // exist, so the refusal says which notes do.
  const ghostNote = await client.callTool({
    name: "publish_change",
    arguments: changePayload({
      change_key: "guard-ghost-note",
      expected_updated_at: "2026-01-01T00:00:00.000Z",
    }),
  });
  check(
    "a guarded correction of a missing note lists the notes that do exist",
    ghostNote.isError === true &&
      textOf(ghostNote).includes("no change note") &&
      textOf(ghostNote).includes("The change notes in checkout"),
    textOf(ghostNote),
  );

  // ------------------------------------------------------ reading the board by sweep

  // A dedicated project, so the counts below are exact and cannot drift when an
  // earlier section publishes something into checkout.
  for (const [key, mod] of [
    ["ledger-alpha-rule", "ledger"],
    ["ledger-beta-rule", "ledger"],
    ["ledger-gamma-rule", "ledger"],
    ["ledger-omega-rule", "vault"],
  ] as const) {
    await client.callTool({
      name: "publish_context",
      arguments: cardPayload({
        project: "ledgerworks",
        module: mod,
        card_key: key,
        summary: `Quibblesnap ${key}`,
        tags: ["sweepable"],
      }),
    });
  }

  const sweep = textOf(
    await client.callTool({ name: "list_cards", arguments: { project: "ledgerworks" } }),
  );
  // Deterministic order is project, module, card_key: ledger before vault, alpha before beta.
  check(
    "list_cards sweeps a project, all of it, in key order",
    sweep.includes("# Cards (4)") &&
      sweep.indexOf("ledger-alpha-rule") < sweep.indexOf("ledger-beta-rule") &&
      sweep.indexOf("ledger-gamma-rule") < sweep.indexOf("ledger-omega-rule"),
    sweep,
  );

  const byModule = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: { project: "ledgerworks", module: "vault" },
    }),
  );
  check(
    "list_cards narrows to a module",
    byModule.includes("ledger-omega-rule") && !byModule.includes("ledger-alpha-rule"),
    byModule,
  );

  const single = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: { project: "ledgerworks", card_key: "ledger-gamma-rule" },
    }),
  );
  // Exactly one card: the header count and a single key line, nothing from its neighbours.
  check(
    "the card_key filter fetches exactly one card",
    single.includes("# Cards (1)") &&
      occurrences(single, "key: `") === 1 &&
      single.includes("ledger-gamma-rule"),
    single,
  );

  const clipped = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: { project: "ledgerworks", limit: 3 },
    }),
  );
  // A clipped page must say so; otherwise a reader takes 3 cards for the whole module.
  check(
    "list_cards reports the total beside the returned count when the limit clips",
    clipped.includes("3 of 4 shown") && occurrences(clipped, "key: `") === 3,
    clipped,
  );

  const fresh = textOf(
    await client.callTool({ name: "list_cards", arguments: { project: "ledgerworks" } }),
  );
  check("a card nobody superseded carries no stale label", !fresh.includes("STALE"), fresh);

  const superseding = await client.callTool({
    name: "publish_change",
    arguments: changePayload({
      project: "ledgerworks",
      module: "ledger",
      change_key: "ledger-beta-rewrite",
      title: "Quibblesnap beta rule replaced",
      supersedes_cards: ["ledger-beta-rule"],
    }),
  });
  check("the superseding change publishes", superseding.isError !== true, textOf(superseding));

  const labelled = textOf(
    await client.callTool({ name: "list_cards", arguments: { project: "ledgerworks" } }),
  );
  // Labelled, not hidden: all four are still there, and only beta names its replacement.
  check(
    "a superseded card is labelled with the change_key that replaced it, not hidden",
    labelled.includes("# Cards (4)") &&
      labelled.includes("superseded by change `ledger-beta-rewrite`") &&
      occurrences(labelled, "STALE") === 1,
    labelled,
  );

  const onlyStale = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: { project: "ledgerworks", stale_only: true },
    }),
  );
  check(
    "stale_only returns only the labelled cards",
    onlyStale.includes("# Cards (1)") &&
      onlyStale.includes("ledger-beta-rule") &&
      !onlyStale.includes("ledger-alpha-rule"),
    onlyStale,
  );

  const nobody = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: { project: "ledgerworks", module: "no-such-module" },
    }),
  );
  check(
    "list_cards on an unwritten scope says nobody published anything",
    nobody.includes("Nobody published") && !nobody.includes("# Cards"),
    nobody,
  );

  // ------------------------------------------- an empty answer says what it is empty of

  const missed = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { project: "ledgerworks", query: "zxqvnotaword" },
    }),
  );
  // Scope has 4 cards and 1 change: the reply must give the counts and blame the query, not the board.
  check(
    "a missed query states what the scope holds",
    missed.includes("4 cards") &&
      missed.includes("1 change notes") &&
      missed.includes("matched none of them") &&
      missed.includes("list_cards") &&
      !missed.includes("Nothing on the board matched"),
    missed,
  );

  const missedInModule = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { project: "ledgerworks", module: "vault", query: "zxqvnotaword" },
    }),
  );
  // The module is part of the scope: vault holds one card and no changes, not the project's totals.
  check(
    "coverage honours the module the caller searched",
    missedInModule.includes("1 cards") && missedInModule.includes("0 change notes"),
    missedInModule,
  );

  const voidScope = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { project: "ledgerworks", module: "no-such-module", query: "zxqvnotaword" },
    }),
  );
  check(
    "an empty scope says it is an empty board, not a missing match",
    voidScope.includes("Nobody has published anything") &&
      voidScope.includes("empty board") &&
      !voidScope.includes("matched none of them"),
    voidScope,
  );

  const successful = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { project: "ledgerworks", query: "Quibblesnap" },
    }),
  );
  check(
    "a successful search carries no coverage footer",
    successful.includes("ledger-alpha-rule") && !successful.includes("holds 4 cards"),
    successful,
  );

  const lastSeen = textOf(await client.callTool({ name: "list_projects", arguments: {} }));
  // Ledgerworks was written to a moment ago, so it must show a last-publish; the count-distinct
  // numbers beside it must also stay exact (4 cards, 1 change), not multiplied by the join.
  check(
    "list_projects reports a last-publish for a project with content",
    /`ledgerworks` — [^\n]*\(4 cards, 1 changes, last published \d{4}-\d{2}-\d{2}, /.test(lastSeen),
    lastSeen,
  );

  // ------------------------------------------- a dispute is doubt, not an edit

  // Its own project, so the counts above cannot drift. Two cards: one gets
  // disputed, the other proves a clean card is neither labelled nor listed.
  const DISPUTED_SUMMARY = "Wumpusfern settlements close at midnight UTC";
  for (const [key, summary] of [
    ["wumpusfern-cutoff", DISPUTED_SUMMARY],
    ["wumpusfern-clean", "Wumpusfern refunds post the same day"],
  ] as const) {
    await client.callTool({
      name: "publish_context",
      arguments: cardPayload({
        project: "disputeworks",
        module: "settlement",
        card_key: key,
        summary,
        tags: ["disputable"],
      }),
    });
  }

  const reported = await client.callTool({
    name: "report_card_problem",
    arguments: {
      project: "disputeworks",
      card_key: "wumpusfern-cutoff",
      reporter: "fe-dev",
      what_wrong: "The cutoff is 23:00 UTC in production, not midnight",
      evidence: "GET /v1/settlements/cutoff",
    },
  });
  check(
    "report_card_problem opens a dispute and returns the open count",
    reported.isError !== true && textOf(reported).includes("1 open dispute"),
    textOf(reported),
  );

  const listedDisputed = textOf(
    await client.callTool({ name: "list_cards", arguments: { project: "disputeworks" } }),
  );
  // Labelled, not hidden, and only the disputed one: both cards are still listed.
  check(
    "list_cards labels the disputed card with its open count, and only that card",
    listedDisputed.includes("# Cards (2)") &&
      occurrences(listedDisputed, "DISPUTED") === 1 &&
      listedDisputed.includes("1 open dispute") &&
      listedDisputed.includes(DISPUTED_SUMMARY),
    listedDisputed,
  );

  const searchedDisputed = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { project: "disputeworks", query: "Wumpusfern" },
    }),
  );
  // S3 names both readings; list_cards alone would leave search showing the card as trusted.
  check(
    "search_context labels the same card as disputed, once, and still shows it",
    searchedDisputed.includes("wumpusfern-cutoff") &&
      searchedDisputed.includes("wumpusfern-clean") &&
      occurrences(searchedDisputed, "DISPUTED") === 1,
    searchedDisputed,
  );

  const onlyDisputed = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: { project: "disputeworks", disputed_only: true },
    }),
  );
  check(
    "disputed_only returns the disputed card and not the clean one",
    onlyDisputed.includes("# Cards (1)") &&
      onlyDisputed.includes("wumpusfern-cutoff") &&
      !onlyDisputed.includes("wumpusfern-clean"),
    onlyDisputed,
  );

  const second = await client.callTool({
    name: "report_card_problem",
    arguments: {
      project: "disputeworks",
      card_key: "wumpusfern-cutoff",
      reporter: "qa-bot",
      what_wrong: "A settlement at 23:30 UTC landed on the next day",
    },
  });
  check(
    "a second report raises the open count to two",
    second.isError !== true && textOf(second).includes("2 open dispute"),
    textOf(second),
  );

  const unknownKey = await client.callTool({
    name: "report_card_problem",
    arguments: {
      project: "disputeworks",
      card_key: "wumpusfern-typo",
      reporter: "fe-dev",
      what_wrong: "This key does not exist at all",
    },
  });
  // The refusal must be actionable: it names the keys that do exist.
  check(
    "reporting on an unknown card_key is refused and names the keys that exist",
    unknownKey.isError === true &&
      textOf(unknownKey).includes("wumpusfern-typo") &&
      textOf(unknownKey).includes("wumpusfern-cutoff") &&
      textOf(unknownKey).includes("wumpusfern-clean"),
    textOf(unknownKey),
  );

  const unknownProject = await client.callTool({
    name: "report_card_problem",
    arguments: {
      project: "no-such-disputeworks",
      card_key: "wumpusfern-cutoff",
      reporter: "fe-dev",
      what_wrong: "This project does not exist at all",
    },
  });
  const projectsAfter = textOf(await client.callTool({ name: "list_projects", arguments: {} }));
  check(
    "reporting on an unknown project is refused and creates nothing",
    unknownProject.isError === true && !projectsAfter.includes("no-such-disputeworks"),
    textOf(unknownProject),
  );

  const resolved = await client.callTool({
    name: "resolve_dispute",
    arguments: {
      project: "disputeworks",
      card_key: "wumpusfern-cutoff",
      resolved_by: "be-dev",
      note: "card republished",
    },
  });
  check(
    "resolve_dispute closes every open dispute and reports how many",
    resolved.isError !== true && textOf(resolved).includes("Closed 2 open dispute"),
    textOf(resolved),
  );

  const afterResolve = textOf(
    await client.callTool({ name: "list_cards", arguments: { project: "disputeworks" } }),
  );
  check(
    "once resolved, the DISPUTED label disappears from list_cards",
    afterResolve.includes("# Cards (2)") && !afterResolve.includes("DISPUTED"),
    afterResolve,
  );

  const noneDisputed = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: { project: "disputeworks", disputed_only: true },
    }),
  );
  check(
    "disputed_only no longer returns a resolved card",
    noneDisputed.includes("Nobody published") && !noneDisputed.includes("wumpusfern-cutoff"),
    noneDisputed,
  );

  const again = await client.callTool({
    name: "resolve_dispute",
    arguments: {
      project: "disputeworks",
      card_key: "wumpusfern-cutoff",
      resolved_by: "be-dev",
    },
  });
  check(
    "resolving again says there was nothing open",
    again.isError !== true &&
      textOf(again).includes("Nothing was open") &&
      !textOf(again).includes("Closed"),
    textOf(again),
  );

  // S6: neither the report nor the resolve may rewrite what somebody published.
  const afterAll = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: { project: "disputeworks", card_key: "wumpusfern-cutoff" },
    }),
  );
  check(
    "the card's own summary and why-not-obvious are unchanged after report and resolve",
    afterAll.includes(`## ${DISPUTED_SUMMARY}`) && afterAll.includes(WHY),
    afterAll,
  );

  // S7: stale_only and disputed_only must AND, not OR. A mix-up between the two
  // parameters would filter on the wrong column and still look plausible, so the
  // setup builds a card that satisfies both and one that satisfies only stale.
  const bothKey = "wumpusfern-both-marks";
  await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      project: "disputeworks",
      module: "settlements",
      card_key: bothKey,
      summary: "Wumpusfern marks settle at the midday cut",
    }),
  });
  await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      project: "disputeworks",
      module: "settlements",
      card_key: "wumpusfern-stale-only",
      summary: "Wumpusfern card nobody ever doubted",
    }),
  });
  await client.callTool({
    name: "publish_change",
    arguments: changePayload({
      project: "disputeworks",
      module: "settlements",
      change_key: "wumpusfern-cut-moved",
      title: "The Wumpusfern cut moved to midday",
      supersedes_cards: [bothKey, "wumpusfern-stale-only"],
    }),
  });
  await client.callTool({
    name: "report_card_problem",
    arguments: {
      project: "disputeworks",
      card_key: bothKey,
      reporter: "fe-dev",
      what_wrong: "Midday only applies to new marks, not to settled ones",
    },
  });

  const bothFilters = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: {
        project: "disputeworks",
        stale_only: true,
        disputed_only: true,
      },
    }),
  );
  check(
    "stale_only and disputed_only both have to hold",
    bothFilters.includes(bothKey) &&
      !bothFilters.includes("wumpusfern-stale-only"),
    bothFilters,
  );

  // The same two cards, one filter: the stale one that was never doubted must
  // still be listed, or the previous check would pass for the wrong reason.
  const staleOnly = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: { project: "disputeworks", stale_only: true },
    }),
  );
  check(
    "stale_only alone still lists the card nobody disputed",
    staleOnly.includes("wumpusfern-stale-only") && staleOnly.includes(bothKey),
    staleOnly,
  );

  // ------------------------------------------------ ceilings and guiding refusals

  // A ceiling is only useful if the refusal tells the caller WHICH field to
  // shorten and to WHAT. The text is asserted, not just isError, because the
  // default zod message ("Too big: expected string to have <=200 characters")
  // is only as good as the path the SDK prefixes to it.
  const overlong = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      project: "quillmarsh",
      card_key: "quillmarsh-overlong",
      summary: "x".repeat(201),
    }),
  });
  check(
    "an over-long summary is refused and the refusal names the field and the limit",
    overlong.isError === true &&
      textOf(overlong).includes("summary") &&
      textOf(overlong).includes("200"),
    textOf(overlong),
  );

  const overlongNote = await client.callTool({
    name: "publish_change",
    arguments: changePayload({
      project: "quillmarsh",
      change_key: "quillmarsh-overlong-note",
      what_changed: "y".repeat(4001),
    }),
  });
  check(
    "an over-long what_changed is refused and the refusal names the field and the limit",
    overlongNote.isError === true &&
      textOf(overlongNote).includes("what_changed") &&
      textOf(overlongNote).includes("4000"),
    textOf(overlongNote),
  );

  const overlongEntry = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      project: "quillmarsh",
      card_key: "quillmarsh-overlong-entry",
      gotchas: ["z".repeat(501)],
    }),
  });
  check(
    "an over-long gotchas entry is refused and the refusal names the field and the limit",
    overlongEntry.isError === true &&
      textOf(overlongEntry).includes("gotchas") &&
      textOf(overlongEntry).includes("500"),
    textOf(overlongEntry),
  );

  const manyTags = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      project: "quillmarsh",
      card_key: "quillmarsh-many-tags",
      tags: Array.from({ length: 21 }, (_, i) => `quilltag${i}`),
    }),
  });
  check(
    "an array over 20 entries is refused and the refusal names the field and the limit",
    manyTags.isError === true &&
      textOf(manyTags).includes("tags") &&
      textOf(manyTags).includes("20"),
    textOf(manyTags),
  );

  const atLimit = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      project: "quillmarsh",
      card_key: "quillmarsh-at-limit",
      summary: "x".repeat(200),
      tags: Array.from({ length: 20 }, (_, i) => `quilltag${i}`),
    }),
  });
  // The boundary itself: a ceiling set one too low would refuse real cards.
  check("a card exactly at the ceilings is accepted", atLimit.isError !== true, textOf(atLimit));

  // A near-miss of an existing project, through a tool that never creates one:
  // the refusal must hand back the slug the caller most likely meant.
  const nearProject = await client.callTool({
    name: "claim_work",
    arguments: { project: "quillmarch", subject: "mcp/src/quill", agent: "agent-one" },
  });
  check(
    "an unknown project is refused and the nearest existing slug is named",
    nearProject.isError === true && textOf(nearProject).includes("quillmarsh"),
    textOf(nearProject),
  );
  check(
    "the near-project refusal still says there is no such project",
    textOf(nearProject).includes("no project"),
    textOf(nearProject),
  );

  const farProject = await client.callTool({
    name: "claim_work",
    arguments: { project: "zzyzx-unrelated", subject: "mcp/src/quill", agent: "agent-one" },
  });
  check(
    "an unknown project with nothing near it says so plainly",
    farProject.isError === true &&
      textOf(farProject).includes("no project") &&
      textOf(farProject).includes("nothing near"),
    textOf(farProject),
  );

  // Regression guard: the guarded publish must keep refusing a missing key,
  // and must not create the card as a side effect of refusing it.
  const ghostKey = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      project: "quillmarsh",
      card_key: "quillmarsh-ghost",
      expected_updated_at: "2026-01-01T00:00:00.000Z",
    }),
  });
  check(
    "a guarded publish on a card_key that does not exist is still refused",
    ghostKey.isError === true && textOf(ghostKey).includes("no card"),
    textOf(ghostKey),
  );

  // ------------------------------------ the typed twin is derived, not authored

  // Each check derives its expectation FROM the typed value and looks for it in
  // the prose. A check against hard-coded strings would keep passing if the two
  // renderings drifted apart; this one fails the moment they do.
  type TwinCard = { cardKey: string; summary: string };
  type TwinChange = { changeKey: string; title: string };
  const twinOf = (r: CallResult): Record<string, unknown> | undefined =>
    (r.structuredContent as Record<string, unknown> | undefined) ?? undefined;

  const twinList = await client.callTool({
    name: "list_cards",
    arguments: { project: "disputeworks", limit: 1 },
  });
  const twinListValue = twinOf(twinList);
  const twinListCards = (twinListValue?.["cards"] ?? []) as TwinCard[];
  const twinListText = textOf(twinList);
  check(
    "list_cards returns a typed twin whose cards length equals its returned count",
    twinListValue !== undefined &&
      Array.isArray(twinListValue["cards"]) &&
      twinListCards.length === twinListValue["returned"] &&
      twinListValue["returned"] === 1,
    JSON.stringify(twinListValue),
  );
  // total is the pre-limit match count, the one number a typed client cannot recompute.
  check(
    "list_cards typed total is the pre-limit count, and the prose states the same pair",
    typeof twinListValue?.["total"] === "number" &&
      twinListValue["total"] > twinListCards.length &&
      twinListText.includes(
        `${String(twinListValue["returned"])} of ${String(twinListValue["total"])} shown`,
      ),
    twinListText,
  );
  check(
    "every card in the list twin has its key and summary in the prose",
    twinListCards.length > 0 &&
      twinListCards.every(
        (c) => twinListText.includes(c.cardKey) && twinListText.includes(c.summary),
      ),
    twinListText,
  );

  const twinFull = await client.callTool({
    name: "list_cards",
    arguments: { project: "disputeworks" },
  });
  const twinFullCards = (twinOf(twinFull)?.["cards"] ?? []) as TwinCard[];
  check(
    "an unlimited list twin carries all cards and every one is in the prose",
    twinFullCards.length > 1 &&
      twinOf(twinFull)?.["total"] === twinFullCards.length &&
      twinOf(twinFull)?.["returned"] === twinFullCards.length &&
      textOf(twinFull).includes(`# Cards (${String(twinFullCards.length)})`) &&
      twinFullCards.every((c) => textOf(twinFull).includes(c.cardKey)),
    JSON.stringify(twinOf(twinFull)),
  );

  const twinSearch = await client.callTool({
    name: "search_context",
    arguments: { query: "idempotency" },
  });
  const twinSearchValue = twinOf(twinSearch);
  const twinSearchCards = (twinSearchValue?.["cards"] ?? []) as TwinCard[];
  const twinSearchChanges = (twinSearchValue?.["changes"] ?? []) as TwinChange[];
  const twinSearchText = textOf(twinSearch);
  check(
    "search_context returns both arrays, no coverage when something matched, and the prose names every key",
    Array.isArray(twinSearchValue?.["cards"]) &&
      Array.isArray(twinSearchValue?.["changes"]) &&
      twinSearchCards.length > 0 &&
      twinSearchChanges.length > 0 &&
      twinSearchValue?.["coverage"] === undefined &&
      twinSearchCards.every((c) => twinSearchText.includes(c.cardKey)) &&
      twinSearchChanges.every((c) => twinSearchText.includes(c.changeKey)),
    twinSearchText,
  );

  const twinVoid = await client.callTool({
    name: "search_context",
    arguments: { project: "disputeworks", query: "zzqxnomatchterm" },
  });
  const twinVoidValue = twinOf(twinVoid);
  const twinCoverage = twinVoidValue?.["coverage"] as
    | { cards: number; changes: number; lastPublishedAt: string | null }
    | undefined;
  // A client must be able to render the void itself, so the counts travel with
  // the empty arrays; the prose must state those same counts.
  check(
    "an empty search returns empty arrays plus coverage, and the prose states the same counts",
    twinVoid.isError !== true &&
      Array.isArray(twinVoidValue?.["cards"]) &&
      (twinVoidValue["cards"] as unknown[]).length === 0 &&
      (twinVoidValue["changes"] as unknown[]).length === 0 &&
      twinCoverage !== undefined &&
      twinCoverage.cards === twinFullCards.length &&
      textOf(twinVoid).includes(
        `${String(twinCoverage.cards)} cards and ${String(twinCoverage.changes)} change notes`,
      ),
    textOf(twinVoid),
  );

  // Only the two list tools earn a typed twin; a sentence or a confirmation does not.
  const twinOthers = await Promise.all([
    client.callTool({ name: "list_projects", arguments: {} }),
    client.callTool({ name: "recent_changes", arguments: {} }),
    client.callTool({ name: "whats_being_worked_on", arguments: { project: "checkout" } }),
  ]);
  check(
    "the other tools return no typed twin",
    twinOthers.every((r) => r.structuredContent === undefined),
    JSON.stringify(twinOthers.map((r) => r.structuredContent)),
  );

  // A mis-encoded byte once shipped inside the DISPUTED label and reached the
  // reader as the replacement character. Asserting it is absent keeps a broken
  // encoding visible instead of letting it render as punctuation on every card.
  const encodingProbe = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: { project: "disputeworks" },
    }),
  );
  check(
    "no replacement character leaks into rendered output",
    !encodingProbe.includes("\uFFFD"),
    encodingProbe,
  );

  // ------------------------------------------------------ what a card is about

  // Its own project, so the counts above cannot drift. One card for two readers, one
  // for a single role, one that states none at all.
  const rolesProject = "rolodex";
  for (const [key, roles] of [
    ["rounding-rule", ["BE", "FE"]],
    ["deploy-window", ["CLOUD"]],
    ["unattributed", []],
  ] as const) {
    await client.callTool({
      name: "publish_context",
      arguments: cardPayload({
        project: rolesProject,
        module: "roles",
        card_key: key,
        summary: `Rolessnap ${key}`,
        roles,
      }),
    });
  }

  const allRoles = textOf(
    await client.callTool({ name: "list_cards", arguments: { project: rolesProject } }),
  );
  check(
    "a published card carries its roles into the prose",
    allRoles.includes("roles: BE, FE") && allRoles.includes("roles: CLOUD"),
    allRoles,
  );
  // Two of the three cards state a role; the third must render nothing rather than an
  // empty line that reads like a role was recorded and lost.
  check(
    "a card that states no role renders no roles line at all",
    allRoles.split("roles: ").length - 1 === 2,
    allRoles,
  );

  const forFe = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: { project: rolesProject, roles: ["FE"] },
    }),
  );
  check(
    "the roles filter takes the reader's side: an FE reader sees the two-role card",
    forFe.includes("rounding-rule") && !forFe.includes("deploy-window"),
    forFe,
  );

  const forBe = textOf(
    await client.callTool({
      name: "list_cards",
      arguments: { project: rolesProject, roles: ["BE"] },
    }),
  );
  check(
    "a card with several roles comes back for each of them, and the role-less one never does",
    forBe.includes("rounding-rule") && !forBe.includes("unattributed"),
    forBe,
  );

  const searchRoles = textOf(
    await client.callTool({
      name: "search_context",
      arguments: { project: rolesProject, roles: ["CLOUD"] },
    }),
  );
  check(
    "search_context answers the same roles filter as list_cards",
    searchRoles.includes("deploy-window") && !searchRoles.includes("rounding-rule"),
    searchRoles,
  );

  const typedRoles = await client.callTool({
    name: "list_cards",
    arguments: { project: rolesProject, roles: ["FE"] },
  });
  const typedCard = (typedRoles.structuredContent as { cards?: { roles?: string[] }[] } | undefined)
    ?.cards?.[0];
  check(
    "the typed twin carries the roles, not only the prose",
    Array.isArray(typedCard?.roles) && typedCard.roles.includes("BE") && typedCard.roles.length === 2,
    JSON.stringify(typedRoles.structuredContent),
  );

  // The database refuses an unknown role, and the tool schema refuses it one round trip
  // earlier. The refusal has to name what exists, or the caller is left guessing.
  const badRole = await client.callTool({
    name: "publish_context",
    arguments: cardPayload({
      project: rolesProject,
      module: "roles",
      card_key: "bad-role",
      summary: "A card claiming a role that does not exist",
      roles: ["MOBILE"],
    }),
  });
  check(
    "an unknown role is refused, and the refusal names the vocabulary",
    badRole.isError === true && textOf(badRole).includes("CLOUD"),
    textOf(badRole),
  );

  // ------------------------------------------- what a project-scoped key may and may not do

  const scoped = new Client({ name: "context-shared-e2e-scoped", version: "0.1.0" });
  await scoped.connect(makeTransport(SCOPED_KEY));

  const invented = await scoped.callTool({
    name: "publish_context",
    arguments: cardPayload({ project: "a-project-it-cannot-reach", card_key: "scoped-invent" }),
  });
  check(
    "a project-scoped key cannot create a project, and the refusal says why",
    invented.isError === true && textOf(invented).includes("organization-wide"),
    textOf(invented),
  );

  const inside = await scoped.callTool({
    name: "publish_context",
    arguments: cardPayload({ project: SCOPED_PROJECT, card_key: "scoped-inside" }),
  });
  check(
    "and it still publishes inside its own project",
    textOf(inside).startsWith("Published"),
    textOf(inside),
  );

  // A sibling project exists but is invisible to this key, so the publish lands on the same
  // refusal -- and the message has to be honest about both cases.
  const outside = await scoped.callTool({
    name: "publish_context",
    arguments: cardPayload({ project: OTHER_PROJECT, card_key: "scoped-outside" }),
  });
  check(
    "a publish outside its projects is refused, saying the project may exist outside the scope",
    outside.isError === true && textOf(outside).includes("outside the"),
    textOf(outside),
  );

  await scoped.close();
  await rival.close();
  await client.close();

  console.log(failures === 0 ? "\nALL MCP E2E TESTS PASSED" : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
