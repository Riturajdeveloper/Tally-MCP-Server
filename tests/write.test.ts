import assert from "node:assert/strict";
import test from "node:test";

import { requireConfirm, assertWritesAllowed, WriteBlockedError } from "../src/tally/write/confirm.ts";
import { parseImportResponse } from "../src/tally/write/response.ts";
import { assertBalanced, normalizeVoucher } from "../src/tally/write/operations.ts";
import { deleteMastersXml, isoToTallyCompact, ledgerImportXml, voucherImportXml } from "../src/tally/write/xml.ts";

test("confirm gate previews until confirm is true", () => {
  const deferred = requireConfirm(false, { action: "create_ledgers", ledgers: [{ name: "Test" }] });
  assert.ok(deferred);
  assert.equal(deferred.preview.status, "confirmation_required");
  assert.equal(requireConfirm(true, { action: "x" }), null);
});

test("BLOCK_WRITE blocks mutations", () => {
  const previous = process.env.BLOCK_WRITE;
  process.env.BLOCK_WRITE = "1";
  try {
    assert.throws(() => assertWritesAllowed(), WriteBlockedError);
  } finally {
    if (previous === undefined) delete process.env.BLOCK_WRITE;
    else process.env.BLOCK_WRITE = previous;
  }
});

test("ledger and delete XML carry Create Alter and Delete actions", () => {
  const create = ledgerImportXml(
    "Create",
    [{ name: "Amazon", parent: "Sundry Debtors", openingBalance: -100, isBillWise: true }],
    "Demo Co",
  );
  assert.match(create, /ACTION="Create"/);
  assert.match(create, /<PARENT>Sundry Debtors<\/PARENT>/);
  assert.match(create, /<OPENINGBALANCE>-100<\/OPENINGBALANCE>/);
  assert.match(create, /<SVCURRENTCOMPANY>Demo Co<\/SVCURRENTCOMPANY>/);

  const alter = ledgerImportXml("Alter", [{ name: "Amazon India", currentName: "Amazon", parent: "Sundry Debtors" }]);
  assert.match(alter, /NAME="Amazon"/);
  assert.match(alter, /ACTION="Alter"/);
  assert.match(alter, /<NAME>Amazon India<\/NAME>/);

  const del = deleteMastersXml("ledger", ["Amazon"]);
  assert.match(del, /ACTION="Delete"/);
  assert.match(del, /<LEDGER NAME="Amazon"/);
});

test("voucher XML balances and bank allocations", () => {
  assert.equal(isoToTallyCompact("2025-11-15"), "20251115");
  const xml = voucherImportXml("Create", [
    {
      date: "2025-11-15",
      voucherType: "Receipt",
      narration: "Receipt from Amazon",
      accountingEntry: [
        {
          ledgerName: "HDFC Bank",
          amount: -15000,
          bankAllocations: [{ amount: -15000, transactionType: "Cheque/DD", instrumentNumber: "156207" }],
        },
        { ledgerName: "Amazon", amount: 15000 },
      ],
    },
  ]);
  assert.match(xml, /VCHTYPE="Receipt"/);
  assert.match(xml, /<DATE>20251115<\/DATE>/);
  assert.match(xml, /ISDEEMEDPOSITIVE>Yes/);
  assert.match(xml, /<TRANSACTIONTYPE>Cheque\/DD<\/TRANSACTIONTYPE>/);
  assert.match(xml, /<INSTRUMENTNUMBER>156207<\/INSTRUMENTNUMBER>/);
});

test("unbalanced vouchers are rejected before Tally", () => {
  assert.throws(() => assertBalanced([{ amount: -10 }, { amount: 5 }]), /balance/);
  assert.throws(
    () =>
      normalizeVoucher({
        date: "2025-04-01",
        voucherType: "Journal",
        accountingEntry: [{ ledgerName: "A", amount: -10 }],
      }),
    /accountingEntry lines|accounting lines|two accounting/,
  );
});

test("sales order, delivery note, stock journal and physical stock XML shapes", () => {
  const so = normalizeVoucher({
    date: "2025-11-29",
    voucherType: "Sales Order",
    partyLedgerName: "Abc Party",
    voucherNumber: "SO-100",
    inventoryEntries: [{ stockItemName: "Coffee Powder", quantity: 2, rate: 100 }],
  });
  const soXml = voucherImportXml("Create", [so]);
  assert.match(soXml, /VCHTYPE="Sales Order"/);
  assert.match(soXml, /<BASICORDERDATE>20251129<\/BASICORDERDATE>/);
  assert.match(soXml, /<ORDERDUEDATE>20251129<\/ORDERDUEDATE>/);
  assert.doesNotMatch(soXml, /ACCOUNTINGALLOCATIONS/);

  const dn = normalizeVoucher({
    date: "2025-11-29",
    voucherType: "Delivery Note",
    partyLedgerName: "Abc Party",
    inventoryEntries: [{ stockItemName: "Coffee Powder", quantity: 1, rate: 100 }],
  });
  const dnXml = voucherImportXml("Create", [dn]);
  assert.match(dnXml, /VCHTYPE="Delivery Note"/);
  assert.match(dnXml, /<STOCKITEMNAME>Coffee Powder<\/STOCKITEMNAME>/);

  const sj = normalizeVoucher({
    date: "2025-11-29",
    voucherType: "Stock Journal",
    stockTransfers: [{ stockItemName: "Coffee Powder", quantity: 1, rate: 50, fromGodown: "Main Location", toGodown: "Warehouse 01" }],
  });
  const sjXml = voucherImportXml("Create", [sj]);
  assert.match(sjXml, /INVENTORYENTRIESOUT\.LIST/);
  assert.match(sjXml, /<DESTINATIONGODOWNNAME>Warehouse 01<\/DESTINATIONGODOWNNAME>/);

  const ps = normalizeVoucher({
    date: "2025-11-29",
    voucherType: "Physical Stock",
    inventoryEntries: [{ stockItemName: "Coffee Powder", quantity: 5, rate: 50 }],
  });
  const psXml = voucherImportXml("Create", [ps]);
  assert.match(psXml, /INVENTORYENTRIES\.LIST/);
  assert.match(psXml, /ISDEEMEDPOSITIVE>Yes/);
});

test("item-wise sales voucher builds party, tax, and inventory XML", () => {
  const normalized = normalizeVoucher({
    date: "2025-11-29",
    voucherType: "Sales",
    partyLedgerName: "Abc Party",
    narration: "Sale of 2 laptops to Abc Party.",
    inventoryEntries: [
      {
        stockItemName: "Hp Pavilion 14 Laptop",
        quantity: 2,
        rate: 45000,
        unit: "nos",
        accountingLedgerName: "Sales",
      },
    ],
    gst: { ratePercent: 18, taxType: "cgst_sgst", cgstLedger: "CGST", sgstLedger: "SGST" },
  });
  assert.equal(normalized.accountingEntry?.length, 3);
  const party = normalized.accountingEntry?.find((line) => line.ledgerName === "Abc Party");
  assert.equal(party?.amount, -106200);
  assert.equal(normalized.accountingEntry?.find((line) => line.ledgerName === "CGST")?.amount, 8100);
  assert.equal(normalized.accountingEntry?.find((line) => line.ledgerName === "SGST")?.amount, 8100);

  const xml = voucherImportXml("Create", [normalized]);
  assert.match(xml, /OBJVIEW="Invoice Voucher View"/);
  assert.match(xml, /<ISINVOICE>Yes<\/ISINVOICE>/);
  assert.match(xml, /<STOCKITEMNAME>Hp Pavilion 14 Laptop<\/STOCKITEMNAME>/);
  assert.match(xml, /<ACTUALQTY> 2\.000 nos<\/ACTUALQTY>/);
  assert.match(xml, /<RATE>45000\.00\/nos<\/RATE>/);
  assert.match(xml, /<GODOWNNAME>Main Location<\/GODOWNNAME>/);
  assert.match(xml, /<LEDGERNAME>Sales<\/LEDGERNAME>/);
  assert.match(xml, /<PARTYLEDGERNAME>Abc Party<\/PARTYLEDGERNAME>/);
  assert.match(xml, /<BASICBASEPARTYNAME>Abc Party<\/BASICBASEPARTYNAME>/);
  assert.match(xml, /<PERSISTEDVIEW>Invoice Voucher View<\/PERSISTEDVIEW>/);
  assert.match(xml, /LEDGERENTRIES\.LIST/);
  assert.doesNotMatch(xml, /ALLLEDGERENTRIES\.LIST/);
});

test("import response counts and line errors parse", () => {
  const status = parseImportResponse(`
    <RESPONSE>
      <CREATED>1</CREATED>
      <ALTERED>0</ALTERED>
      <DELETED>0</DELETED>
      <ERRORS>1</ERRORS>
      <EXCEPTIONS>0</EXCEPTIONS>
      <LINEERROR>Ledger already exists</LINEERROR>
    </RESPONSE>
  `);
  assert.equal(status.created, 1);
  assert.equal(status.errors, 1);
  assert.equal(status.ok, false);
  assert.match(status.lineErrors[0] ?? "", /already exists/);
});
