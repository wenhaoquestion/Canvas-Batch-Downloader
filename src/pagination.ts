export function parseLinkHeader(linkHeader: string | null | undefined): Record<string, string> {
  if (!linkHeader) {
    return {};
  }

  const links: Record<string, string> = {};
  const parts = splitLinkHeader(linkHeader);

  for (const part of parts) {
    const section = part.trim();
    if (!section) {
      continue;
    }

    const urlMatch = section.match(/^\s*<([^>]*)>/);
    if (!urlMatch?.[1]) {
      continue;
    }

    const relMatch = section.match(/;\s*rel\s*=\s*(?:"([^"]+)"|([^;,\s]+))/i);
    const relValue = relMatch?.[1] ?? relMatch?.[2];
    if (!relValue) {
      continue;
    }

    for (const rel of relValue.split(/\s+/)) {
      const normalized = rel.trim().toLowerCase();
      if (normalized) {
        links[normalized] = urlMatch[1];
      }
    }
  }

  return links;
}

function splitLinkHeader(header: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  let inAngle = false;

  for (const char of header) {
    if (char === "\"" && !inAngle) {
      inQuotes = !inQuotes;
    }
    if (char === "<" && !inQuotes) {
      inAngle = true;
    }
    if (char === ">" && !inQuotes) {
      inAngle = false;
    }
    if (char === "," && !inQuotes && !inAngle) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }

  if (current) {
    parts.push(current);
  }

  return parts;
}
