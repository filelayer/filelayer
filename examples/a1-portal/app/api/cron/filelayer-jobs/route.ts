import { createHash, timingSafeEqual } from "node:crypto";
import { fl } from "@/lib/filelayer";

// Called on a schedule (vercel.json crons) with Authorization: Bearer <CRON_SECRET>.
// Outside the handler's mount, with no resolveActor: the secret is the only way in.
// Nothing from the request reaches jobs.run, and the answer is the counts alone.
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  // Compared as hashes of equal length, in constant time.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const given = digest(request.headers.get("authorization") ?? "");
  if (!secret || !timingSafeEqual(given, digest(`Bearer ${secret}`))) {
    // The header tells npx filelayer check this 401 is the route's, not a middleware's.
    return new Response(null, { status: 401, headers: { "x-filelayer-cron": "refused" } });
  }
  const { purged, expired, orphans } = await fl.jobs.run();
  return Response.json({ purged, expired, orphans });
}
