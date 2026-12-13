import { OrganizationSwitcher, SignInButton, SignedIn, SignedOut, UserButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { Files } from "./files";

export default async function Home() {
  const { orgId } = await auth();
  return (
    <main>
      <header style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
        <h1 style={{ fontSize: 22 }}>Customer portal</h1>
        <SignedIn>
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <OrganizationSwitcher hidePersonal />
            <UserButton />
          </div>
        </SignedIn>
      </header>
      <SignedOut>
        <p>Sign in to see your organization's files.</p>
        <SignInButton />
      </SignedOut>
      <SignedIn>
        {orgId ? <Files key={orgId} /> : <p>Choose or create an organization: its members share its files.</p>}
      </SignedIn>
    </main>
  );
}
