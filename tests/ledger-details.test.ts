import assert from "node:assert/strict";
import test from "node:test";

import { parseLedgerDetails } from "../src/tally/masters.js";

test("parseLedgerDetails reads mailing, GST and contact fields", () => {
  const xml = `
    <ENVELOPE><BODY><DATA><COLLECTION>
      <LEDGER NAME="Abc Party">
        <ADDRESS.LIST>
          <ADDRESS>Addr01</ADDRESS>
          <ADDRESS>Addr02</ADDRESS>
        </ADDRESS.LIST>
        <EMAIL>a@gmail.com</EMAIL>
        <PINCODE>4560009</PINCODE>
        <PARENT>Sundry Debtors</PARENT>
        <MAILINGNAME>Abc Party</MAILINGNAME>
        <LEDGERPHONE>764387326845</LEDGERPHONE>
        <LEDGERCONTACT>Mr. A</LEDGERCONTACT>
        <LEDGERMOBILE>763872138328</LEDGERMOBILE>
        <LEDGERFAX>9898459435</LEDGERFAX>
        <INCOMETAXNUMBER>IMN432143</INCOMETAXNUMBER>
        <ISBILLWISEON>Yes</ISBILLWISEON>
        <CLOSINGBALANCE>-170100.00</CLOSINGBALANCE>
        <OPENINGBALANCE>0.00</OPENINGBALANCE>
        <LANGUAGENAME.LIST>
          <NAME.LIST>
            <NAME>Abc Party</NAME>
            <NAME>(ABC Party Pvt Ltd)</NAME>
          </NAME.LIST>
        </LANGUAGENAME.LIST>
        <LEDGSTREGDETAILS.LIST>
          <APPLICABLEFROM>20250401</APPLICABLEFROM>
          <GSTREGISTRATIONTYPE>Regular</GSTREGISTRATIONTYPE>
          <PLACEOFSUPPLY>Karnataka</PLACEOFSUPPLY>
          <GSTIN>874132483748344</GSTIN>
        </LEDGSTREGDETAILS.LIST>
        <LEDMAILINGDETAILS.LIST>
          <ADDRESS.LIST>
            <ADDRESS>Addr01</ADDRESS>
            <ADDRESS>Addr02</ADDRESS>
            <ADDRESS>Addr03</ADDRESS>
          </ADDRESS.LIST>
          <APPLICABLEFROM>20250401</APPLICABLEFROM>
          <PINCODE>4560009</PINCODE>
          <MAILINGNAME>Abc Party</MAILINGNAME>
          <STATE>Karnataka</STATE>
          <COUNTRY>India</COUNTRY>
        </LEDMAILINGDETAILS.LIST>
      </LEDGER>
    </COLLECTION></DATA></BODY></ENVELOPE>
  `;
  const [ledger] = parseLedgerDetails(xml);
  assert.ok(ledger);
  assert.equal(ledger.name, "Abc Party");
  assert.deepEqual(ledger.aliases, ["(ABC Party Pvt Ltd)"]);
  assert.equal(ledger.mailingName, "Abc Party");
  assert.deepEqual(ledger.address, ["Addr01", "Addr02", "Addr03"]);
  assert.equal(ledger.country, "India");
  assert.equal(ledger.state, "Karnataka");
  assert.equal(ledger.pincode, "4560009");
  assert.equal(ledger.email, "a@gmail.com");
  assert.equal(ledger.contact, "Mr. A");
  assert.equal(ledger.gst?.gstin, "874132483748344");
  assert.equal(ledger.gst?.gstRegistrationType, "Regular");
  assert.equal(ledger.gst?.placeOfSupply, "Karnataka");
  assert.equal(ledger.incomeTaxNumber, "IMN432143");
  assert.equal(ledger.closingBalance, -170100);
});
