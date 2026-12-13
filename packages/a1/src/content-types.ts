// Which content types Filelayer stores and which it shows in the browser (F1). No imports and no
// Node APIs: the content Worker of Managed uses these same functions (filelayer/content-types),
// not a copy, so the core and the Worker decide alike.

// RFC 9110: type "/" subtype, each a token. The one parameter kept is charset; any other, or any
// whitespace before the type, is refused at upload (a browser reads " text/html" as text/html).
const TOKEN = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
const CONTENT_TYPE = new RegExp(`^(${TOKEN})/(${TOKEN})(?:; ?charset=(${TOKEN}))?$`, 'i');

/** The declared type in one spelling (lower case, "; charset=x"), or null when it is not one Filelayer stores. */
export function normalizeContentType(raw: string): string | null {
  const m = CONTENT_TYPE.exec(raw);
  if (!m) return null;
  return `${m[1]!.toLowerCase()}/${m[2]!.toLowerCase()}${m[3] ? `; charset=${m[3].toLowerCase()}` : ''}`;
}

const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'application/pdf']);

/** Shown in the browser only from an allow list; anything else, including a stored type that no longer parses, is a download. */
export function servesInline(stored: string): boolean {
  const t = normalizeContentType(stored);
  if (!t) return false;
  const base = t.split(';')[0]!;
  if (base === 'text/plain') return t === 'text/plain; charset=utf-8';
  return INLINE_TYPES.has(base) || base.startsWith('video/') || base.startsWith('audio/');
}
