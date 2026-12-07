// fl.handlers.express: the same handler as Express middleware. Mount it with
// app.use(fl.options.mount, fl.handlers.express), before any body parser. resolveActor receives
// Express's req, so a session library for Express (getAuth(req), req.session) works as it is.
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';

/** What Express adds to Node's request that this adapter reads. */
export interface ExpressRequestLike extends IncomingMessage {
  originalUrl?: string;
  body?: unknown;
}
export type ExpressMiddleware = (req: ExpressRequestLike, res: ServerResponse, next: (error?: unknown) => void) => void;

export function expressAdapter(handle: (request: Request, asker: unknown) => Promise<Response>): ExpressMiddleware {
  return (req, res, next) => {
    void (async () => {
      const method = (req.method ?? 'GET').toUpperCase();
      // The path as the browser sent it: under app.use(mount, ...), req.url has the mount removed.
      // The origin is not read from Host: the handler routes on the path alone, and the URLs it hands
      // out come from publicUrl.
      const url = new URL(req.originalUrl ?? req.url ?? '/', 'http://express.invalid');
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
      }
      let body: BodyInit | undefined;
      let duplex: 'half' | undefined;
      if (method !== 'GET' && method !== 'HEAD') {
        if (!req.readableEnded && req.readable) {
          body = Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>;
          duplex = 'half';
        } else if (req.body !== undefined && req.body !== null && typeof req.body === 'object' && !Buffer.isBuffer(req.body) && /^application\/json\b/i.test(headers.get('content-type') ?? '')) {
          // A JSON body parser ran first: its result, as JSON again. The handler parses it the same way.
          body = JSON.stringify(req.body);
          headers.delete('content-length');
        } else if (Buffer.isBuffer(req.body)) {
          body = new Uint8Array(req.body);
          headers.delete('content-length');
        } else if (Number(headers.get('content-length') ?? '0') > 0 || headers.has('transfer-encoding')) {
          throw new Error('fl.handlers.express: a body parser read this request first and left nothing Filelayer can use. Mount fl.handlers.express before express.json(), express.raw() or any other body parser.');
        }
      }
      const request = new Request(url, { method, headers, ...(body !== undefined ? { body, duplex } : {}) } as RequestInit);
      const response = await handle(request, req);
      res.statusCode = response.status;
      const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
      response.headers.forEach((value, name) => { if (name !== 'set-cookie') res.setHeader(name, value); });
      if (cookies.length) res.setHeader('set-cookie', cookies);
      if (method === 'HEAD' || !response.body) {
        res.end();
        return;
      }
      const out = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>);
      out.on('error', (e) => res.destroy(e));
      out.pipe(res);
    })().catch(next);
  };
}
