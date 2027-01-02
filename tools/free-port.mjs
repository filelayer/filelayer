/**
 * A TCP port on 127.0.0.1 that nothing is listening on, asked of the system.
 *
 * Until 2 January 2027 check:mcp-npx and check:migrations started their
 * embedded PostgreSQL on 55000 or 57000 plus a random number below 2000,
 * without asking whether anything already listened there. On a machine where
 * other processes held seven ports in that range, check:mcp-npx failed with
 * pg's "Connection terminated unexpectedly": PostgreSQL can start with only
 * its ::1 socket when 127.0.0.1 is taken, and the client, connecting to
 * 127.0.0.1, reached the other process, which closed the connection.
 * Connecting pg to one of those ports gave exactly that message.
 *
 * The system gives a free port when asked for port 0; this closes the
 * listener and returns the number. Something else can take the port in the
 * moment between, which is far rarer than a random pick landing on a busy
 * port; the callers put the port in their errors so that it can be told apart.
 */
import { createServer } from 'node:net';

export function freePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, host, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}
