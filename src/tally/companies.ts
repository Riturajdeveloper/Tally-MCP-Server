import { postTallyXml } from "./client.js";
import { collectElements, parseTallyXml, readField } from "./parse.js";
import { fromTallyDate } from "./values.js";
import { collectionXml } from "./xml.js";

export interface CompanyInfo {
  name: string;
  startingFrom: string | null;
  booksFrom: string | null;
  endingAt: string | null;
  mailingName?: string | null;
  state?: string | null;
  country?: string | null;
  pincode?: string | null;
  phone?: string | null;
  email?: string | null;
  gstin?: string | null;
  formalName?: string | null;
  address?: string[];
}

export function parseCompanies(xml: string): CompanyInfo[] {
  const nodes = collectElements(parseTallyXml(xml), "COMPANY");
  const companies: CompanyInfo[] = [];
  for (const node of nodes) {
    const name = readField(node, "NAME");
    if (!name) continue;
    companies.push({
      name,
      startingFrom: fromTallyDate(readField(node, "STARTINGFROM")),
      booksFrom: fromTallyDate(readField(node, "BOOKSFROM")),
      endingAt: fromTallyDate(readField(node, "ENDINGAT")),
      mailingName: readField(node, "MAILINGNAME") ?? null,
      state: readField(node, "STATENAME") ?? readField(node, "STATE") ?? null,
      country: readField(node, "COUNTRYNAME") ?? readField(node, "COUNTRY") ?? null,
      pincode: readField(node, "PINCODE") ?? null,
      phone: readField(node, "PHONE") ?? readField(node, "COMPANYPHONE") ?? null,
      email: readField(node, "EMAIL") ?? null,
      gstin: readField(node, "GSTIN") ?? readField(node, "PARTYGSTIN") ?? null,
      formalName: readField(node, "FORMALNAME") ?? null,
    });
  }
  companies.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
  return companies;
}

/** Companies loaded in the running TallyPrime instance. Closed company files are not included. */
export async function listCompanies(): Promise<CompanyInfo[]> {
  const xml = await postTallyXml(
    collectionXml({
      id: "MCP Companies",
      type: "Company",
      fetch: ["Name", "StartingFrom", "BooksFrom", "EndingAt"],
    }),
  );
  return parseCompanies(xml);
}

/** Richer company master details for one open company (best-effort extra fields). */
export async function getCompanyDetails(name?: string): Promise<CompanyInfo> {
  const xml = await postTallyXml(
    collectionXml({
      id: "MCP Company Details",
      type: "Company",
      fetch: [
        "Name",
        "StartingFrom",
        "BooksFrom",
        "EndingAt",
        "MailingName",
        "FormalName",
        "StateName",
        "CountryName",
        "Pincode",
        "Phone",
        "Email",
        "GSTIN",
        "Address",
      ],
    }),
  );
  const companies = parseCompanies(xml);
  if (!companies.length) throw new Error("No company is open in Tally.");
  if (!name?.trim()) return companies[0]!;
  const match = companies.find((company) => company.name.toLowerCase() === name.trim().toLowerCase());
  if (!match) {
    throw new Error(
      `Company "${name}" is not open. Open companies: ${companies.map((company) => company.name).join(", ")}`,
    );
  }
  return match;
}
