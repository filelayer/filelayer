// Clerk's middleware in front of the handler. clerkMiddleware with auth.protect() answers a request
// without a session before any route runs: a 404 rewrite for API routes, a redirect to sign-in for
// pages. The handler never sees it, check reads a 404 as "not mounted", and share links (/l/) and
// public files (/p/), which must work signed out, break. The handler checks the session itself
// (resolveActor, 401 without one), so its routes belong with the routes Clerk leaves public.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FILES = ['middleware.ts', 'middleware.js', 'src/middleware.ts', 'src/middleware.js', 'proxy.ts', 'proxy.js', 'src/proxy.ts', 'src/proxy.js'];
const STRING = /(["'`])((?:\\.|(?!\1).)*)\1/g;

export interface MiddlewareReading {
  /** The middleware file, relative to the project. */
  path: string;
  /** open: the routes reach the handler. blocks: Clerk refuses them first. unclear: protect() is called in a way not read here. */
  state: 'open' | 'blocks' | 'unclear';
  /** The file with the missing routes added to its public routes, when that is the whole change. */
  edited?: string;
  /** The lines added, for the diff. */
  added?: string[];
  /** What to change, in words, when state is not open. */
  advice: string;
}

/** A path a Clerk route pattern (path-to-regexp: "(.*)" and ":name") would match. */
export function patternMatches(pattern: string, path: string): boolean {
  let re = '';
  for (let i = 0; i < pattern.length;) {
    if (pattern.startsWith('(.*)', i)) { re += '.*'; i += 4; continue; }
    const param = /^:\w+/.exec(pattern.slice(i));
    if (param) { re += '[^/]+'; i += param[0].length; continue; }
    re += pattern[i]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    i++;
  }
  return new RegExp(`^${re}$`).test(path);
}

/** A path inside a route given as a pattern: "/api/filelayer/(.*)" -> "/api/filelayer/l/x". */
function sample(route: string): string {
  return route.replace('/(.*)', '/l/x').replace('(.*)', '/l/x');
}

/**
 * The broader spelling of a route under a mount: "/api/filelayer(.*)" for "/api/filelayer/(.*)". In
 * Clerk's patterns it also matches /api/filelayer-admin and every route that starts the same way,
 * so in a list of public routes it opens more than the handler.
 */
function broader(route: string): string | null {
  return route.endsWith('/(.*)') ? `${route.slice(0, -5)}(.*)` : null;
}

/**
 * The project's Clerk middleware, read for whether the given routes reach their handlers. Null when
 * there is no middleware file, or it is not Clerk's, or it never calls protect(): nothing to change.
 */
export function readAuthMiddleware(cwd: string, routes: string[]): MiddlewareReading | null {
  const path = FILES.find((f) => existsSync(join(cwd, f)));
  if (!path) return null;
  const content = readFileSync(join(cwd, path), 'utf8');
  if (!/\bclerkMiddleware\s*\(/.test(content) || !/\.protect\s*\(/.test(content)) return null;

  const matchers = new Map<string, { inner: string; at: number; items: string[] }>();
  for (const m of content.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*createRouteMatcher\(\s*\[([\s\S]*?)\]\s*\)/g)) {
    const at = m.index! + m[0].indexOf('[') + 1;
    matchers.set(m[1]!, { inner: m[2]!, at, items: [...m[2]!.matchAll(STRING)].map((s) => s[2]!) });
  }
  const list = (routes: string[]) => routes.map((r) => `"${r}"`).join(', ');
  const handBy = `In ${path}, leave ${list(routes)} out of auth.protect(): the Filelayer handler checks the session itself (resolveActor, 401 without one), and share links (/l/) and public files (/p/) must work signed out. For example:\n  const isFilelayer = createRouteMatcher([${list(routes)}]);\n  and call auth.protect() only when !isFilelayer(req).`;

  // if (!isPublic(req)) await auth.protect(): a list of public routes.
  const publicGuard = /if\s*\(\s*!\s*(\w+)\s*\(\s*\w+\s*\)\s*\)\s*\{?\s*(?:await\s+)?auth(?:\(\))?\.protect\s*\(/.exec(content);
  if (publicGuard && matchers.has(publicGuard[1]!)) {
    const name = publicGuard[1]!;
    const m = matchers.get(name)!;
    // "/api/filelayer(.*)" in the list: replaced by "/api/filelayer/(.*)", which opens the handler only.
    const tooBroad = routes.map((r) => [broader(r), r] as const).filter(([b]) => b && m.items.includes(b)) as Array<readonly [string, string]>;
    const narrowed = tooBroad.length ? narrow(content, m, tooBroad) : null;
    const items = narrowed ? m.items.map((i) => tooBroad.find(([b]) => b === i)?.[1] ?? i) : m.items;
    const missing = routes.filter((r) => !items.some((item) => item === r || (!broader(r) || item !== broader(r)) && patternMatches(item, sample(r))));
    const why = 'the Filelayer handler checks the session itself (resolveActor, 401 without one), and share links (/l/) and public files (/p/) must work signed out';
    if (!missing.length && !narrowed) return { path, state: 'open', advice: '' };
    if (!missing.length && narrowed) {
      return { path, state: 'open', edited: narrowed.content, added: narrowed.added, advice: `In ${path}, replace ${tooBroad.map(([b]) => `"${b}"`).join(', ')} in ${name} with ${list(tooBroad.map(([, r]) => r))}: the first also makes routes such as /api/filelayer-admin public.` };
    }
    const inserted = insert(narrowed?.content ?? content, narrowed ? { ...m, inner: narrowed.inner } : m, missing);
    return { path, state: 'blocks', edited: inserted.edited, added: [...(narrowed?.added ?? []), ...inserted.added], advice: `In ${path}, add ${list(missing)} to ${name}, the routes Clerk leaves public: ${why}.` };
  }

  // if (isProtected(req)) await auth.protect(): a list of protected routes.
  const protectGuard = /if\s*\(\s*(\w+)\s*\(\s*\w+\s*\)\s*\)\s*\{?\s*(?:await\s+)?auth(?:\(\))?\.protect\s*\(/.exec(content);
  if (protectGuard && matchers.has(protectGuard[1]!)) {
    const name = protectGuard[1]!;
    const covering = matchers.get(name)!.items.filter((item) => routes.some((r) => patternMatches(item, sample(r))));
    if (!covering.length) return { path, state: 'open', advice: '' };
    return { path, state: 'blocks', advice: `In ${path}, ${name} protects ${covering.map((c) => `"${c}"`).join(', ')}, which covers ${list(routes)}. ${handBy}` };
  }

  return { path, state: 'unclear', advice: handBy };
}

/** The file with each broader spelling in the matcher's array replaced by the route itself, in the same quotes. */
function narrow(content: string, m: { inner: string; at: number }, pairs: ReadonlyArray<readonly [string, string]>): { content: string; inner: string; added: string[] } {
  let inner = m.inner;
  const added: string[] = [];
  for (const [from, to] of pairs) {
    inner = inner.replace(new RegExp(`(["'\`])${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1`), (_q, q: string) => { added.push(`${q}${to}${q}`); return `${q}${to}${q}`; });
  }
  return { content: content.slice(0, m.at) + inner + content.slice(m.at + m.inner.length), inner, added };
}

/** The matcher's array with the missing routes added after its last string, in its own quotes and layout. */
function insert(content: string, m: { inner: string; at: number }, missing: string[]): { edited: string; added: string[] } {
  const strings = [...m.inner.matchAll(STRING)];
  const quote = strings[0]?.[1] === "'" ? "'" : '"';
  const added = missing.map((r) => `${quote}${r}${quote}`);
  const last = strings.at(-1);
  if (!last) {
    const edited = content.slice(0, m.at) + added.join(', ') + content.slice(m.at + m.inner.length);
    return { edited, added };
  }
  let end = last.index! + last[0].length;
  const comma = /^\s*,/.exec(m.inner.slice(end));
  if (comma) end += comma[0].length;
  const lineStart = m.inner.lastIndexOf('\n', last.index!) + 1;
  const multiline = m.inner.slice(lineStart, last.index!).trim() === '' && m.inner.includes('\n');
  const piece = multiline
    ? `${comma ? '' : ','}${added.map((a) => `\n${m.inner.slice(lineStart, last.index!)}${a},`).join('')}`
    : `${comma ? ' ' : ', '}${added.join(', ')}`;
  const edited = content.slice(0, m.at + end) + piece + content.slice(m.at + end);
  return { edited, added };
}
