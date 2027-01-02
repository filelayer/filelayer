import { filelayer, s3 } from "filelayer";
import { Pool } from "pg";
import { auth } from "@clerk/nextjs/server";

// Clerk's default organization roles, mapped to Filelayer's. No default Clerk role means
// viewer or owner (owner allows the same as admin on files); map a custom role to give one,
// as "org:viewer": "viewer". A Clerk role not in ROLES gets no access (role null).
const ROLES: Record<string, "viewer" | "member" | "admin" | "owner"> = { "org:admin": "admin", "org:member": "member" };

export const fl = filelayer({
  database: new Pool({ connectionString: process.env.DATABASE_URL }),
  storage: s3({
    endpoint: process.env.S3_ENDPOINT!,
    bucket: process.env.S3_BUCKET!,
    region: process.env.S3_REGION ?? "auto",
    accessKeyId: process.env.S3_ACCESS_KEY_ID!,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
  }),
  publicUrl: process.env.FILELAYER_PUBLIC_URL,
  // Migrated in the deploy step (npm run migrate), never on a request.
  migrations: "deploy",
  resolveActor: async () => {
    const { userId, orgId, orgRole } = await auth();
    if (!userId || !orgId) return null;
    return { user: userId, workspace: orgId, role: orgRole && Object.hasOwn(ROLES, orgRole) ? ROLES[orgRole] : null };
  },
});
