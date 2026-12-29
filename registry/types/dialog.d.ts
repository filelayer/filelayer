// The shape of shadcn's own Dialog, which `npx shadcn add` installs in the user's project
// (registryDependencies: dialog). Here only so the registry's sources typecheck; never served.
import type * as React from "react";
type Div = React.HTMLAttributes<HTMLDivElement>;
export declare function Dialog(props: { open?: boolean; onOpenChange?: (open: boolean) => void; children?: React.ReactNode }): React.JSX.Element;
export declare function DialogContent(props: Div): React.JSX.Element;
export declare function DialogHeader(props: Div): React.JSX.Element;
export declare function DialogTitle(props: React.HTMLAttributes<HTMLHeadingElement>): React.JSX.Element;
export declare function DialogDescription(props: React.HTMLAttributes<HTMLParagraphElement>): React.JSX.Element;
