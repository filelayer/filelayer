import type { NextConfig } from "next";

// pg is a Node package: keep it out of the bundle and load it at run time.
const config: NextConfig = { serverExternalPackages: ["pg"] };

export default config;
