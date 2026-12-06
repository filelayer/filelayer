import { ClerkProvider } from "@clerk/nextjs";
import type { ReactNode } from "react";

export const metadata = { title: "Customer portal" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <ClerkProvider>
      <html lang="en">
        <body style={{ fontFamily: "system-ui, sans-serif", display: "flex", justifyContent: "center" }}>
          <div style={{ width: "min(760px, 100% - 32px)", paddingBlock: 40 }}>{children}</div>
        </body>
      </html>
    </ClerkProvider>
  );
}
