import assert from "node:assert/strict";
import test from "node:test";

import { decodeTallyBody, resolveTallyAddress } from "../src/tally/client.ts";
import { balanceSide, fromTallyDate, parseTallyAmount, signedBalance, toTallyDate } from "../src/tally/values.ts";

test("amounts follow Tally debit and credit marks", () => {
  assert.equal(parseTallyAmount("1,00,000.00"), 100000);
  assert.equal(parseTallyAmount("(-)250.50"), -250.5);
  assert.equal(parseTallyAmount("80 Dr"), -80);
  assert.equal(parseTallyAmount("80 Cr"), 80);
  assert.equal(parseTallyAmount("-42.13"), -42.13);
  assert.equal(parseTallyAmount(""), 0);
});

test("signed balance prefers the single Tally amount", () => {
  assert.equal(signedBalance("-15", "15", ""), -15);
  assert.equal(signedBalance(undefined, "20", "5"), -15);
  assert.equal(balanceSide(-15), "Dr");
  assert.equal(balanceSide(15), "Cr");
  assert.equal(balanceSide(0), "");
});

test("dates convert to and from Tally's form", () => {
  assert.equal(toTallyDate("2025-04-01"), "1-Apr-2025");
  assert.equal(fromTallyDate("20250401"), "2025-04-01");
  assert.equal(fromTallyDate("1-Apr-2025"), "2025-04-01");
  assert.throws(() => toTallyDate("2025-02-31"), /real calendar date/);
});

test("Tally address comes from the environment", () => {
  const previousHost = process.env.TALLY_HOST;
  const previousPort = process.env.TALLY_PORT;
  delete process.env.TALLY_PORT;
  process.env.TALLY_HOST = "http://127.0.0.1:9001/";
  try {
    assert.deepEqual(resolveTallyAddress(), { hostname: "192.168.1.20", port: 9001 });
    process.env.TALLY_HOST = "localhost";
    delete process.env.TALLY_PORT;
    assert.deepEqual(resolveTallyAddress(), { hostname: "127.0.0.1", port: 9000 });
  } finally {
    restore("TALLY_HOST", previousHost);
    restore("TALLY_PORT", previousPort);
  }
});

test("UTF-16 Tally responses decode from a BOM or zero bytes", () => {
  assert.equal(decodeTallyBody(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<ENVELOPE>", "utf16le")])), "<ENVELOPE>");
  assert.equal(decodeTallyBody(Buffer.from("<ENVELOPE>", "utf8")), "<ENVELOPE>");
});

function restore(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
