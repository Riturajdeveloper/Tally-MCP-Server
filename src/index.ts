#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { loadDotEnv } from "./env.js";
import { createServer } from "./server.js";
import { resolveTallyAddress } from "./tally/client.js";

loadDotEnv();

const address = resolveTallyAddress();
serveStdio(() => createServer());
console.error(`tallyprime-mcp 0.5.0 listening on stdio. Tally XML endpoint is ${address.hostname}:${address.port}.`);
