import { escapeXml, toTallyDate } from "./values.js";

export interface CollectionRequest {
  id: string;
  type: string;
  fetch: string[];
  company?: string;
  fromDate?: string;
  toDate?: string;
}

function staticVariables(options: { company?: string; fromDate?: string; toDate?: string }): string {
  const lines = ["<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>"];
  if (options.company) lines.push(`<SVCURRENTCOMPANY>${escapeXml(options.company)}</SVCURRENTCOMPANY>`);
  if (options.fromDate) lines.push(`<SVFROMDATE>${escapeXml(toTallyDate(options.fromDate))}</SVFROMDATE>`);
  if (options.toDate) lines.push(`<SVTODATE>${escapeXml(toTallyDate(options.toDate))}</SVTODATE>`);
  return lines.join("");
}

/** Export one Tally collection. Dates, when present, are `YYYY-MM-DD`. */
export function collectionXml(request: CollectionRequest): string {
  const fetch = request.fetch.map((field) => escapeXml(field)).join(", ");
  return `<?xml version="1.0" encoding="utf-16"?>
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>${escapeXml(request.id)}</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        ${staticVariables(request)}
      </STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="${escapeXml(request.id)}" ISMODIFY="No">
            <TYPE>${escapeXml(request.type)}</TYPE>
            <FETCH>${fetch}</FETCH>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>`;
}

export interface TrialBalanceRequest {
  company?: string;
  fromDate: string;
  toDate: string;
}

/** Ask Tally for its Trial Balance report, exploded to ledger rows. */
export function trialBalanceXml(request: TrialBalanceRequest): string {
  return `<?xml version="1.0" encoding="utf-16"?>
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Data</TYPE>
    <ID>Trial Balance</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        ${staticVariables(request)}
        <EXPLODEFLAG>Yes</EXPLODEFLAG>
        <EXPLODEALLLEVELS>Yes</EXPLODEALLLEVELS>
        <DSPSHOWOPENING>Yes</DSPSHOWOPENING>
        <DSPSHOWTRANS>Yes</DSPSHOWTRANS>
        <DSPSHOWCLOSING>Yes</DSPSHOWCLOSING>
      </STATICVARIABLES>
    </DESC>
  </BODY>
</ENVELOPE>`;
}
