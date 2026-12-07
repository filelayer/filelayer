import { clerkMiddleware } from "@clerk/nextjs/server";

// Clerk reads the session on every page and API route, except the cleanup route: the scheduler
// calls it with no session, and the route checks Authorization: Bearer <CRON_SECRET> itself.
export default clerkMiddleware();

export const config = {
  matcher: [
    // Pages, without Next.js internals, static files and the cleanup route.
    "/((?!_next|api/cron/filelayer-jobs(?:$|[?#])|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // API routes, except /api/cron/filelayer-jobs.
    "/(api(?!/cron/filelayer-jobs(?:$|[?#]))|trpc)(.*)",
  ],
};
