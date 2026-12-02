import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { loadConfig } from "./config.js";
import { createPool, resolveKeyScope } from "./db/pool.js";
import { createContextServer } from "./server.js";

/**
 * Local transport: one process serves one developer, so the whole scope is
 * resolved once at startup. A revoked key must stop the server, not degrade it.
 */
const config = loadConfig(process.env);
const db = createPool(config.databaseUrl);

const scope = await resolveKeyScope(db, config.apiKey);
if (scope === null) {
  throw new Error("CONTEXT_SHARED_API_KEY is not a valid or active key");
}

serveStdio(() => createContextServer(db, scope));
