import { escapeXml, toTallyDate } from "./values.js";

/** Generic Tally Data export request. */
export function dataExportXml(
  reportId: string,
  options: {
    company?: string;
    fromDate?: string;
    toDate?: string;
    extra?: string;
  } = {},
): string {
  const lines = [
    "<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>",
    options.company ? `<SVCURRENTCOMPANY>${escapeXml(options.company)}</SVCURRENTCOMPANY>` : "",
    options.fromDate ? `<SVFROMDATE>${escapeXml(toTallyDate(options.fromDate))}</SVFROMDATE>` : "",
    options.toDate ? `<SVTODATE>${escapeXml(toTallyDate(options.toDate))}</SVTODATE>` : "",
    "<EXPLODEFLAG>Yes</EXPLODEFLAG>",
    options.extra ?? "",
  ]
    .filter(Boolean)
    .join("");

  return `<?xml version="1.0" encoding="utf-16"?>
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Data</TYPE>
    <ID>${escapeXml(reportId)}</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>${lines}</STATICVARIABLES>
    </DESC>
  </BODY>
</ENVELOPE>`;
}
