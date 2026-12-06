import { filelayer, s3 } from "filelayer";
import { Pool } from "pg";
import { auth } from "@clerk/nextjs/server";

// Clerk's organization roles, mapped to Filelayer's four. A Clerk role not in ROLES gets
// no access (role null: not a member); add it here to give it one.
const ROLES: Record<string, "member" | "admin"> = { "org:admin": "admin", "org:member": "member" };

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
  // Migrated in the deploy step (scripts/filelayer-migrate.ts), never on a request.
  migrations: "deploy",
  resolveActor: async () => {
    const { userId, orgId, orgRole } = await auth();
    if (!userId || !orgId) return null;
    return { user: userId, workspace: orgId, role: orgRole && Object.hasOwn(ROLES, orgRole) ? ROLES[orgRole] : null };
  },
});
