import { XMLParser } from "fast-xml-parser";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  parseTagValue: false,
  trimValues: true,
  removeNSPrefix: true,
});

export function parseTallyXml(xml: string): unknown {
  return parser.parse(xml);
}

export function tallyFailure(xml: string): string | undefined {
  const lineError = xml.match(/<LINEERROR>([\s\S]*?)<\/LINEERROR>/i);
  const message = lineError?.[1]?.trim();
  if (message) return decodeBasicEntities(message);
  if (/<STATUS>\s*0\s*<\/STATUS>/i.test(xml)) return "Tally rejected the request.";
  return undefined;
}

export function scalarText(value: unknown): string | undefined {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = scalarText(item);
      if (text?.trim()) return text;
    }
    return undefined;
  }
  if (value && typeof value === "object" && "#text" in value) {
    return scalarText((value as { "#text": unknown })["#text"]);
  }
  return undefined;
}

/** First non-empty text for a tag, searching attributes and descendants. */
export function findTaggedText(node: unknown, tag: string): string | undefined {
  let found: string | undefined;
  const wanted = tag.toUpperCase();
  visit(node);
  return found;

  function visit(current: unknown): void {
    if (found !== undefined || !current || typeof current !== "object") return;
    if (Array.isArray(current)) {
      for (const item of current) visit(item);
      return;
    }
    for (const [key, value] of Object.entries(current as Record<string, unknown>)) {
      if (found !== undefined) return;
      if (key.replace(/^@_/, "").toUpperCase() === wanted) {
        const text = scalarText(value)?.trim();
        if (text) {
          found = text;
          return;
        }
      }
      visit(value);
    }
  }
}

export function readField(node: Record<string, unknown>, tag: string): string | undefined {
  return findTaggedText(node, tag);
}

/** True when the tag is present, including a present tag whose text is blank. */
export function hasTag(node: unknown, tag: string): boolean {
  const wanted = tag.toUpperCase();
  let found = false;
  visit(node);
  return found;

  function visit(current: unknown): void {
    if (found || !current || typeof current !== "object") return;
    if (Array.isArray(current)) {
      for (const item of current) visit(item);
      return;
    }
    for (const [key, value] of Object.entries(current as Record<string, unknown>)) {
      if (key.replace(/^@_/, "").toUpperCase() === wanted) {
        found = true;
        return;
      }
      visit(value);
    }
  }
}

/** Collect every non-empty text value for a tag (for example multiple ADDRESS lines). */
export function collectTexts(node: unknown, tag: string): string[] {
  const found: string[] = [];
  const wanted = tag.toUpperCase();
  visit(node);
  return found;

  function visit(current: unknown): void {
    if (Array.isArray(current)) {
      for (const item of current) visit(item);
      return;
    }
    if (!current || typeof current !== "object") return;
    for (const [key, value] of Object.entries(current as Record<string, unknown>)) {
      if (key.replace(/^@_/, "").toUpperCase() === wanted) {
        if (Array.isArray(value)) {
          for (const item of value) {
            const text = scalarText(item)?.trim();
            if (text) found.push(text);
          }
        } else {
          const text = scalarText(value)?.trim();
          if (text) found.push(text);
        }
      } else {
        visit(value);
      }
    }
  }
}

export function collectElements(node: unknown, tag: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const wanted = tag.toUpperCase();
  visit(node);
  return found;

  function visit(current: unknown): void {
    if (Array.isArray(current)) {
      for (const item of current) visit(item);
      return;
    }
    if (!current || typeof current !== "object") return;
    for (const [key, value] of Object.entries(current as Record<string, unknown>)) {
      if (key.toUpperCase() === wanted) {
        const items = Array.isArray(value) ? value : [value];
        for (const item of items) {
          if (item && typeof item === "object" && !Array.isArray(item)) found.push(item as Record<string, unknown>);
        }
      }
      visit(value);
    }
  }
}

function decodeBasicEntities(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}
