export function parseT3ThreadHref(
  href: string,
): { ok: true; environmentId: string; threadId: string } | { ok: false; error: string };
