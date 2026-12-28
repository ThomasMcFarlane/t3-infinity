export type Part = { text: string; href?: string };

// Only parse link syntax. Question identity, routing and status come from the API.
export function questionParts(source: string): Part[] {
  const parts: Part[] = [];
  let start = 0;
  const url = /(?:https?|t3-thread):\/\//gi;
  for (;;) {
    const match = url.exec(source);
    if (!match) break;
    const offset = match.index;
    const markdown = source.slice(offset - 2, offset) === "](";
    const bracket = markdown ? source.lastIndexOf("[", offset - 2) : -1;
    if (offset > 0 && /[\w@]/.test(source.charAt(offset - 1))) continue;
    let end = url.lastIndex;
    let depth = 0;
    let square = 0;
    for (; end < source.length; end++) {
      const c = source.charAt(end);
      if (/\s|[<>"`]/.test(c)) break;
      if (c === "(") depth++;
      if (c === ")" && --depth < 0) break;
      if (c === "[") square++;
      if (c === "]" && --square < 0) break;
    }
    url.lastIndex = end;
    const labelStart = bracket >= start ? bracket : -1;
    const labelled = labelStart >= start && source.charAt(end) === ")";
    if (!labelled) while (end > offset && ".,;:!?".includes(source.charAt(end - 1))) end--;
    const href = source.slice(offset, end);
    try {
      const parsed = new URL(href);
      if (!parsed.hostname || parsed.username || parsed.password) continue;
    } catch {
      continue;
    }
    const before = labelled ? labelStart : offset;
    if (before > start) parts.push({ text: source.slice(start, before) });
    parts.push({ text: labelled ? source.slice(labelStart + 1, offset - 2) || href : href, href });
    start = labelled ? end + 1 : end;
  }
  if (start < source.length) parts.push({ text: source.slice(start) });
  return parts;
}
