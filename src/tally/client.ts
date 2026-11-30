import http from "node:http";

import { tallyFailure } from "./parse.js";

export class TallyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TallyError";
  }
}

export function resolveTallyAddress(): { hostname: string; port: number } {
  let host = (process.env.TALLY_HOST || "localhost").trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
  let port = Number(process.env.TALLY_PORT || "9000");
  const embedded = /^(.*):(\d+)$/.exec(host);
  if (embedded?.[1] && embedded[2] && !process.env.TALLY_PORT) {
    host = embedded[1];
    port = Number(embedded[2]);
  }
  if (!host) throw new TallyError("TALLY_HOST is empty.");
  // Node can resolve localhost to ::1; Tally's XML listener is usually IPv4-only.
  if (host.toLowerCase() === "localhost") host = "127.0.0.1";
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new TallyError("TALLY_PORT must be a whole number from 1 to 65535.");
  }
  return { hostname: host, port };
}

export function tallyTimeoutMs(): number {
  const value = Number(process.env.TALLY_TIMEOUT_MS || "60000");
  if (!Number.isInteger(value) || value < 1000) {
    throw new TallyError("TALLY_TIMEOUT_MS must be a whole number of milliseconds, at least 1000.");
  }
  return value;
}

export function decodeTallyBody(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString("utf16le").replace(/^\uFEFF/, "");
  }
  const sampleLength = Math.min(buffer.length, 64);
  let zeroBytes = 0;
  for (let index = 1; index < sampleLength; index += 2) {
    if (buffer[index] === 0) zeroBytes += 1;
  }
  const pairs = Math.floor(sampleLength / 2);
  const text = zeroBytes > pairs / 2 ? buffer.toString("utf16le") : buffer.toString("utf8");
  return text.replace(/^\uFEFF/, "");
}

let tallyQueue: Promise<void> = Promise.resolve();
let lastRequestEndedAt = 0;

/**
 * Post an XML envelope to TallyPrime.
 * Requests are queued one at a time with a short gap and retries, because Tally's XML port
 * drops the socket when it is busy or when a report date falls outside the company period.
 */
export function postTallyXml(xml: string): Promise<string> {
  const run = () => postTallyXmlWithRetry(xml);
  const result = tallyQueue.then(run, run);
  tallyQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function postTallyXmlWithRetry(xml: string): Promise<string> {
  const retries = Math.max(0, Number(process.env.TALLY_RETRIES || "3"));
  const gapMs = Math.max(0, Number(process.env.TALLY_REQUEST_GAP_MS || "250"));
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const waitForGap = Math.max(0, gapMs - (Date.now() - lastRequestEndedAt));
    if (waitForGap > 0) await sleep(waitForGap);
    if (attempt > 0) await sleep(Math.min(2000, 300 * attempt));

    try {
      const text = await postTallyXmlOnce(xml);
      lastRequestEndedAt = Date.now();
      return text;
    } catch (error) {
      lastRequestEndedAt = Date.now();
      lastError = error;
      if (!isRetryable(error) || attempt === retries) break;
    }
  }

  throw lastError instanceof Error ? lastError : new TallyError(String(lastError));
}

function postTallyXmlOnce(xml: string): Promise<string> {
  const { hostname, port } = resolveTallyAddress();
  const timeout = tallyTimeoutMs();
  const body = Buffer.from(xml, "utf16le");

  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        hostname,
        port,
        path: "/",
        method: "POST",
        headers: {
          "Content-Type": "text/xml;charset=utf-16",
          "Content-Length": body.length,
          Connection: "close",
        },
        timeout,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        response.on("end", () => {
          const text = decodeTallyBody(Buffer.concat(chunks)).trim();
          if (!text) {
            reject(new TallyError(`Tally at ${hostname}:${port} returned an empty response.`));
            return;
          }
          const failure = tallyFailure(text);
          if (failure) {
            reject(new TallyError(failure));
            return;
          }
          resolve(text);
        });
        response.on("error", (error) => reject(describeSocketError(error, hostname, port)));
      },
    );

    request.on("timeout", () => {
      request.destroy(new TallyError(`Tally at ${hostname}:${port} did not answer within ${timeout} ms.`));
    });
    request.on("error", (error: NodeJS.ErrnoException) => {
      reject(describeSocketError(error, hostname, port));
    });
    request.write(body);
    request.end();
  });
}

function isRetryable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const message = error.message;
  return (
    message.includes("closed the connection") ||
    message.includes("did not answer within") ||
    message.includes("Empty response") ||
    (error as NodeJS.ErrnoException).code === "ECONNRESET"
  );
}

function describeSocketError(error: NodeJS.ErrnoException, hostname: string, port: number): Error {
  if (error instanceof TallyError) return error;
  if (error.code === "ECONNRESET") {
    return new TallyError(
      `Tally at ${hostname}:${port} closed the connection before the response finished. Leave the company open at the Gateway of Tally, close any dialog, and try again. If this was a Trial Balance, use a toDate on or before the company period end.`,
    );
  }
  if (error.code === "ECONNREFUSED" || error.code === "ENOTFOUND" || error.code === "EHOSTUNREACH") {
    return new TallyError(
      `Cannot reach Tally at ${hostname}:${port}. Open the company in TallyPrime, then press F1, open Settings, open Connectivity, and set TallyPrime to act as Server (or Client/Server) on this port.`,
    );
  }
  return error;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
