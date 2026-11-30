import assert from "node:assert/strict";
import test from "node:test";

import {
  parseBillsDetailed,
  parseMovementAnalysis,
  summariseOutstandingAgeing,
} from "../src/tally/analytics.js";

test("parseBillsDetailed groups bill header and voucher lines", () => {
  const xml = `
    <ENVELOPE>
      <BILLFIXED><BILLDATE>1-Apr-25</BILLDATE><BILLREF>1</BILLREF><BILLPARTY>Abc Party</BILLPARTY></BILLFIXED>
      <BILLCL>-63900.00</BILLCL>
      <BILLDUE>1-Apr-25</BILLDUE>
      <BILLOVERDUE>334</BILLOVERDUE>
      <BILLVCHDATE>1-Jun-25</BILLVCHDATE>
      <BILLVCHTYPE>Sales</BILLVCHTYPE>
      <BILLVCHNUMBER>8</BILLVCHNUMBER>
      <BILLVCHAMOUNT>-21300.00</BILLVCHAMOUNT>
      <BILLINVITEM>Item1</BILLINVITEM>
      <BILLINVQTY>100 nos</BILLINVQTY>
      <BILLINVRATE>213.00/nos</BILLINVRATE>
    </ENVELOPE>`;
  const bills = parseBillsDetailed(xml);
  assert.equal(bills.length, 1);
  assert.equal(bills[0]?.party, "Abc Party");
  assert.equal(bills[0]?.closingAmount, -63900);
  assert.equal(bills[0]?.overdueDays, 334);
  assert.equal(bills[0]?.transactions.length, 1);
  assert.equal(bills[0]?.transactions[0]?.voucherNumber, "8");
});

test("summariseOutstandingAgeing buckets overdue days", () => {
  const ageing = summariseOutstandingAgeing([
    {
      date: null,
      dueDate: null,
      reference: "1",
      party: "A",
      closingAmount: -100,
      overdueDays: 10,
      transactions: [],
    },
    {
      date: null,
      dueDate: null,
      reference: "2",
      party: "B",
      closingAmount: -200,
      overdueDays: 120,
      transactions: [],
    },
  ]);
  assert.equal(ageing.buckets[0]?.billCount, 1);
  assert.equal(ageing.buckets[3]?.billCount, 1);
});

test("parseMovementAnalysis skips batch duplicate blocks", () => {
  const xml = `
    <DSPACCNAME><DSPDISPNAME>Coffee Powder</DSPDISPNAME></DSPACCNAME>
    <STKANALINFO><STKMIN><STKINQTY>200 nos</STKINQTY><STKINVALUE>-3000.00</STKINVALUE></STKMIN>
      <STKMOUT><STKOUTQTY>100 nos</STKOUTQTY><STKOUTVALUE>200.00</STKOUTVALUE></STKMOUT></STKANALINFO>
    <SSBATCHNAME><SSGODOWN>Main Location</SSGODOWN></SSBATCHNAME>
    <STKANALINFO><STKMIN><STKINVALUE>-3000.00</STKINVALUE></STKMIN><STKMOUT><STKOUTVALUE>200.00</STKOUTVALUE></STKMOUT></STKANALINFO>
  `;
  const rows = parseMovementAnalysis(xml);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.name, "Coffee Powder");
  assert.equal(rows[0]?.inValue, -3000);
  assert.equal(rows[0]?.outValue, 200);
});
