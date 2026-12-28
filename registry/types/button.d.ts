// The shape of shadcn's own Button, which `npx shadcn add` installs in the user's project
// (registryDependencies: button). Here only so the registry's sources typecheck; never served.
import type * as React from "react";
export declare function Button(props: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string; asChild?: boolean }): React.JSX.Element;
