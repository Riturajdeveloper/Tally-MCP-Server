import assert from "node:assert/strict";
import test from "node:test";

import { findVoucherMatch, parseVouchers } from "../src/tally/vouchers.ts";
import { voucherDeleteXml } from "../src/tally/write/xml.ts";

const SAMPLE = `
<ENVELOPE><BODY><DATA><COLLECTION>
  <VOUCHER REMOTEID="abc-000000a0" VCHTYPE="Journal">
    <DATE>20251128</DATE>
    <VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>
    <VOUCHERNUMBER>2</VOUCHERNUMBER>
    <NARRATION>Depreciation for Nov</NARRATION>
    <MASTERID>160</MASTERID>
    <GUID>abc-000000a0</GUID>
    <AMOUNT>-5000.00</AMOUNT>
  </VOUCHER>
</COLLECTION></DATA></BODY></ENVELOPE>`;

test("voucher list parsing keeps number, date, guid and narration", () => {
  const [voucher] = parseVouchers(SAMPLE);
  assert.ok(voucher);
  assert.equal(voucher.date, "2025-11-28");
  assert.equal(voucher.voucherNumber, "2");
  assert.equal(voucher.voucherType, "Journal");
  assert.equal(voucher.masterId, "160");
  assert.equal(voucher.remoteId, "abc-000000a0");
  assert.match(voucher.narration ?? "", /Depreciation/);
});

test("voucher match prefers exact date type and number", () => {
  const vouchers = parseVouchers(SAMPLE);
  assert.ok(findVoucherMatch(vouchers, { date: "2025-11-28", voucherType: "Journal", voucherNumber: "2" }));
  assert.equal(
    findVoucherMatch(vouchers, { date: "2025-11-28", voucherType: "Journal", voucherNumber: "12" }),
    undefined,
  );
});

test("delete XML uses voucher number tag matching", () => {
  const xml = voucherDeleteXml([
    {
      date: "2025-11-28",
      voucherType: "Journal",
      voucherNumber: "2",
      remoteId: "abc-000000a0",
      masterId: "160",
    },
  ]);
  assert.match(xml, /DATE="20251128"/);
  assert.match(xml, /VCHTYPE="Journal"/);
  assert.match(xml, /TAGNAME="Voucher Number"/);
  assert.match(xml, /TAGVALUE="2"/);
  assert.match(xml, /ACTION="Delete"/);
});
