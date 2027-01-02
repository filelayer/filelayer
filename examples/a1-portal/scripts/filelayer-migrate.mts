// Run in the deploy step, before the app starts: npm run migrate (node scripts/filelayer-migrate.mts).
// .mts: Node runs it as a module, with no warning, whatever package.json's "type" is.
import { migrate } from "filelayer";
import { Pool } from "pg";

// A Vercel preview build shares the production database unless you give previews
// their own: it migrates only in production, or with FILELAYER_MIGRATE_PREVIEW=1
// once DATABASE_URL points at a database of the previews' own.
const env = process.env.VERCEL_ENV;
if (env && env !== "production" && process.env.FILELAYER_MIGRATE_PREVIEW !== "1") {
  console.log(`filelayer: not migrating a ${env} build`);
} else {
  const database = new Pool({ connectionString: process.env.DATABASE_URL });
  await migrate(database);
  await database.end();
}
