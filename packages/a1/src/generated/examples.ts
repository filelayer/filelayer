// Generated from spec/filelayer.yaml (sha256 6018d31f78d591dd). Do not edit: change the spec and run npm run generate.

export const PACKAGE = "filelayer";

/** What to type after npm i: name@next while this version is a pre-release. */
export const INSTALL = "filelayer@next";

export const EXAMPLES: Record<string, Record<string, Record<string, Array<{ path: string; code: string }>>>> = {
  "setup": {
    "next": {
      "clerk": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next pg\nnpm i -D @types/pg\nnpx filelayer init --apply\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer, s3 } from \"filelayer\";\nimport { Pool } from \"pg\";\nimport { auth } from \"@clerk/nextjs/server\";\n\n// Clerk's default organization roles, mapped to Filelayer's. No default Clerk role means\n// viewer or owner (owner allows the same as admin on files); map a custom role to give one,\n// as \"org:viewer\": \"viewer\". A Clerk role not in ROLES gets no access (role null).\nconst ROLES: Record<string, \"viewer\" | \"member\" | \"admin\" | \"owner\"> = { \"org:admin\": \"admin\", \"org:member\": \"member\" };\n\nexport const fl = filelayer({\n  database: new Pool({ connectionString: process.env.DATABASE_URL }),\n  storage: s3({\n    endpoint: process.env.S3_ENDPOINT!,\n    bucket: process.env.S3_BUCKET!,\n    region: process.env.S3_REGION ?? \"auto\",\n    accessKeyId: process.env.S3_ACCESS_KEY_ID!,\n    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,\n  }),\n  publicUrl: process.env.FILELAYER_PUBLIC_URL,\n  // Migrated in the deploy step (npm run migrate), never on a request.\n  migrations: \"deploy\",\n  resolveActor: async () => {\n    const { userId, orgId, orgRole } = await auth();\n    if (!userId || !orgId) return null;\n    return { user: userId, workspace: orgId, role: orgRole && Object.hasOwn(ROLES, orgRole) ? ROLES[orgRole] : null };\n  },\n});\n"
        },
        {
          "path": "app/api/filelayer/[...path]/route.ts",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport const { GET, POST, PUT, DELETE } = fl.handlers.next;\n"
        }
      ],
      "authjs": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next pg\nnpm i -D @types/pg\nnpx filelayer init --apply\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer, s3 } from \"filelayer\";\nimport { Pool } from \"pg\";\nimport { auth } from \"@/auth\";\nimport { currentWorkspace } from \"@/lib/workspaces\";\n\nexport const fl = filelayer({\n  database: new Pool({ connectionString: process.env.DATABASE_URL }),\n  storage: s3({\n    endpoint: process.env.S3_ENDPOINT!,\n    bucket: process.env.S3_BUCKET!,\n    region: process.env.S3_REGION ?? \"auto\",\n    accessKeyId: process.env.S3_ACCESS_KEY_ID!,\n    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,\n  }),\n  publicUrl: process.env.FILELAYER_PUBLIC_URL,\n  // Migrated in the deploy step (npm run migrate), never on a request.\n  migrations: \"deploy\",\n  resolveActor: async () => {\n    const session = await auth();\n    const userId = session?.user?.id;\n    if (!userId) return null;\n    // Your app's own record of the workspace this user is working in, and their role in it.\n    // If the workspace comes from the request (URL, cookie, header), check the user is a\n    // member and take the role from that membership.\n    const workspace = await currentWorkspace(userId);\n    return workspace && { user: userId, workspace: workspace.id, role: workspace.role };\n  },\n});\n"
        },
        {
          "path": "app/api/filelayer/[...path]/route.ts",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport const { GET, POST, PUT, DELETE } = fl.handlers.next;\n"
        }
      ],
      "better-auth": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next pg\nnpm i -D @types/pg\nnpx filelayer init --apply\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer, s3 } from \"filelayer\";\nimport { Pool } from \"pg\";\nimport { headers } from \"next/headers\";\nimport { auth } from \"@/auth\";\n\n// Better Auth's default organization roles, mapped to Filelayer's. A member may hold several,\n// comma-separated (\"admin,member\"): the strongest mapped one counts. No default role means viewer;\n// map a custom role to give it, as viewer: \"viewer\". A role not in ROLES gets no access (role null).\nconst ROLES: Record<string, \"viewer\" | \"member\" | \"admin\" | \"owner\"> = { owner: \"owner\", admin: \"admin\", member: \"member\" };\nconst RANK = [\"viewer\", \"member\", \"admin\", \"owner\"];\nconst strongest = (role: string | undefined) =>\n  (role ?? \"\").split(\",\").map((r) => r.trim()).filter((r) => Object.hasOwn(ROLES, r)).map((r) => ROLES[r])\n    .sort((a, b) => RANK.indexOf(b) - RANK.indexOf(a))[0] ?? null;\n\nexport const fl = filelayer({\n  database: new Pool({ connectionString: process.env.DATABASE_URL }),\n  storage: s3({\n    endpoint: process.env.S3_ENDPOINT!,\n    bucket: process.env.S3_BUCKET!,\n    region: process.env.S3_REGION ?? \"auto\",\n    accessKeyId: process.env.S3_ACCESS_KEY_ID!,\n    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,\n  }),\n  publicUrl: process.env.FILELAYER_PUBLIC_URL,\n  // Migrated in the deploy step (npm run migrate), never on a request.\n  migrations: \"deploy\",\n  resolveActor: async () => {\n    // The session is read on the server by Better Auth, from the request's cookies, never from an id\n    // the browser sends. The workspace is the session's active organization.\n    const requestHeaders = await headers();\n    const session = await auth.api.getSession({ headers: requestHeaders });\n    const workspace = session?.session.activeOrganizationId;\n    if (!session || !workspace) return null;\n    // Not a member of that organization (Better Auth throws MEMBER_NOT_FOUND): no role, no access.\n    const member = await auth.api.getActiveMember({ headers: requestHeaders }).catch(() => null);\n    return { user: session.user.id, workspace, role: strongest(member?.role) };\n  },\n});\n"
        },
        {
          "path": "app/api/filelayer/[...path]/route.ts",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport const { GET, POST, PUT, DELETE } = fl.handlers.next;\n"
        }
      ],
      "supabase": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next pg\nnpm i -D @types/pg\nnpx filelayer init --apply\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer, s3 } from \"filelayer\";\nimport { Pool } from \"pg\";\nimport { createClient } from \"@/lib/supabase/server\";\nimport { currentWorkspace } from \"@/lib/workspaces\";\n\nexport const fl = filelayer({\n  database: new Pool({ connectionString: process.env.DATABASE_URL }),\n  storage: s3({\n    endpoint: process.env.S3_ENDPOINT!,\n    bucket: process.env.S3_BUCKET!,\n    region: process.env.S3_REGION ?? \"auto\",\n    accessKeyId: process.env.S3_ACCESS_KEY_ID!,\n    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,\n  }),\n  publicUrl: process.env.FILELAYER_PUBLIC_URL,\n  // Migrated in the deploy step (npm run migrate), never on a request.\n  migrations: \"deploy\",\n  resolveActor: async () => {\n    const supabase = await createClient();\n    // getUser() asks Supabase Auth to check the session on every call. Never getSession() here: it\n    // reads the cookie without checking it.\n    const { data: { user } } = await supabase.auth.getUser();\n    if (!user) return null;\n    // Supabase Auth has no organizations: the workspace and the role come from your app's own\n    // records. If the workspace comes from the request (URL, cookie, header), check the user is a\n    // member and take the role from that membership.\n    const workspace = await currentWorkspace(user.id);\n    return workspace && { user: user.id, workspace: workspace.id, role: workspace.role };\n  },\n});\n"
        },
        {
          "path": "app/api/filelayer/[...path]/route.ts",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport const { GET, POST, PUT, DELETE } = fl.handlers.next;\n"
        }
      ],
      "custom": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next pg\nnpm i -D @types/pg\nnpx filelayer init --apply\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer, s3 } from \"filelayer\";\nimport { Pool } from \"pg\";\nimport { getSession } from \"@/lib/session\";\n\nexport const fl = filelayer({\n  database: new Pool({ connectionString: process.env.DATABASE_URL }),\n  storage: s3({\n    endpoint: process.env.S3_ENDPOINT!,\n    bucket: process.env.S3_BUCKET!,\n    region: process.env.S3_REGION ?? \"auto\",\n    accessKeyId: process.env.S3_ACCESS_KEY_ID!,\n    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,\n  }),\n  publicUrl: process.env.FILELAYER_PUBLIC_URL,\n  // Migrated in the deploy step (npm run migrate), never on a request.\n  migrations: \"deploy\",\n  resolveActor: async (request: Request) => {\n    const session = await getSession(request);\n    // The session's workspace and the user's role in it. If the workspace comes from the\n    // request (URL, cookie, header), check the user is a member and take the role from\n    // that membership.\n    return session && { user: session.userId, workspace: session.workspaceId, role: session.role };\n  },\n});\n"
        },
        {
          "path": "app/api/filelayer/[...path]/route.ts",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport const { GET, POST, PUT, DELETE } = fl.handlers.next;\n"
        }
      ]
    },
    "express": {
      "clerk": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next pg\nnpm i -D @types/pg\nnpx filelayer init --apply\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer, s3 } from \"filelayer\";\nimport { Pool } from \"pg\";\nimport { getAuth } from \"@clerk/express\";\nimport type { Request } from \"express\";\n\n// Clerk's default organization roles, mapped to Filelayer's. No default Clerk role means\n// viewer or owner (owner allows the same as admin on files); map a custom role to give one,\n// as \"org:viewer\": \"viewer\". A Clerk role not in ROLES gets no access (role null).\nconst ROLES: Record<string, \"viewer\" | \"member\" | \"admin\" | \"owner\"> = { \"org:admin\": \"admin\", \"org:member\": \"member\" };\n\nexport const fl = filelayer({\n  database: new Pool({ connectionString: process.env.DATABASE_URL }),\n  storage: s3({\n    endpoint: process.env.S3_ENDPOINT!,\n    bucket: process.env.S3_BUCKET!,\n    region: process.env.S3_REGION ?? \"auto\",\n    accessKeyId: process.env.S3_ACCESS_KEY_ID!,\n    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,\n  }),\n  publicUrl: process.env.FILELAYER_PUBLIC_URL,\n  resolveActor: (req: Request) => {\n    const { userId, orgId, orgRole } = getAuth(req);\n    if (!userId || !orgId) return null;\n    return { user: userId, workspace: orgId, role: orgRole && Object.hasOwn(ROLES, orgRole) ? ROLES[orgRole] : null };\n  },\n});\n"
        }
      ],
      "authjs": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next pg\nnpm i -D @types/pg\nnpx filelayer init --apply\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer, s3 } from \"filelayer\";\nimport { Pool } from \"pg\";\nimport { getSession } from \"@auth/express\";\nimport type { Request } from \"express\";\nimport { authConfig } from \"./auth\";\nimport { currentWorkspace } from \"./workspaces\";\n\nexport const fl = filelayer({\n  database: new Pool({ connectionString: process.env.DATABASE_URL }),\n  storage: s3({\n    endpoint: process.env.S3_ENDPOINT!,\n    bucket: process.env.S3_BUCKET!,\n    region: process.env.S3_REGION ?? \"auto\",\n    accessKeyId: process.env.S3_ACCESS_KEY_ID!,\n    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,\n  }),\n  publicUrl: process.env.FILELAYER_PUBLIC_URL,\n  resolveActor: async (req: Request) => {\n    const session = await getSession(req, authConfig);\n    const userId = session?.user?.id;\n    if (!userId) return null;\n    // Your app's own record of the workspace this user is working in, and their role in it.\n    // If the workspace comes from the request (URL, cookie, header), check the user is a\n    // member and take the role from that membership.\n    const workspace = await currentWorkspace(userId);\n    return workspace && { user: userId, workspace: workspace.id, role: workspace.role };\n  },\n});\n"
        }
      ],
      "better-auth": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next pg\nnpm i -D @types/pg\nnpx filelayer init --apply\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer, s3 } from \"filelayer\";\nimport { Pool } from \"pg\";\nimport { fromNodeHeaders } from \"better-auth/node\";\nimport type { Request } from \"express\";\nimport { auth } from \"./auth\";\n\n// Better Auth's default organization roles, mapped to Filelayer's. A member may hold several,\n// comma-separated (\"admin,member\"): the strongest mapped one counts. No default role means viewer;\n// map a custom role to give it, as viewer: \"viewer\". A role not in ROLES gets no access (role null).\nconst ROLES: Record<string, \"viewer\" | \"member\" | \"admin\" | \"owner\"> = { owner: \"owner\", admin: \"admin\", member: \"member\" };\nconst RANK = [\"viewer\", \"member\", \"admin\", \"owner\"];\nconst strongest = (role: string | undefined) =>\n  (role ?? \"\").split(\",\").map((r) => r.trim()).filter((r) => Object.hasOwn(ROLES, r)).map((r) => ROLES[r])\n    .sort((a, b) => RANK.indexOf(b) - RANK.indexOf(a))[0] ?? null;\n\nexport const fl = filelayer({\n  database: new Pool({ connectionString: process.env.DATABASE_URL }),\n  storage: s3({\n    endpoint: process.env.S3_ENDPOINT!,\n    bucket: process.env.S3_BUCKET!,\n    region: process.env.S3_REGION ?? \"auto\",\n    accessKeyId: process.env.S3_ACCESS_KEY_ID!,\n    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,\n  }),\n  publicUrl: process.env.FILELAYER_PUBLIC_URL,\n  resolveActor: async (req: Request) => {\n    // The session is read on the server by Better Auth, from the request's cookies, never from an id\n    // the browser sends. The workspace is the session's active organization.\n    const requestHeaders = fromNodeHeaders(req.headers);\n    const session = await auth.api.getSession({ headers: requestHeaders });\n    const workspace = session?.session.activeOrganizationId;\n    if (!session || !workspace) return null;\n    // Not a member of that organization (Better Auth throws MEMBER_NOT_FOUND): no role, no access.\n    const member = await auth.api.getActiveMember({ headers: requestHeaders }).catch(() => null);\n    return { user: session.user.id, workspace, role: strongest(member?.role) };\n  },\n});\n"
        }
      ],
      "supabase": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next pg\nnpm i -D @types/pg\nnpx filelayer init --apply\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer, s3 } from \"filelayer\";\nimport { Pool } from \"pg\";\nimport { createServerClient, parseCookieHeader } from \"@supabase/ssr\";\nimport type { Request } from \"express\";\nimport { currentWorkspace } from \"./workspaces\";\n\nexport const fl = filelayer({\n  database: new Pool({ connectionString: process.env.DATABASE_URL }),\n  storage: s3({\n    endpoint: process.env.S3_ENDPOINT!,\n    bucket: process.env.S3_BUCKET!,\n    region: process.env.S3_REGION ?? \"auto\",\n    accessKeyId: process.env.S3_ACCESS_KEY_ID!,\n    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,\n  }),\n  publicUrl: process.env.FILELAYER_PUBLIC_URL,\n  resolveActor: async (req: Request) => {\n    const supabase = createServerClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {\n      cookies: {\n        getAll: () => parseCookieHeader(req.headers.cookie ?? \"\").map(({ name, value }) => ({ name, value: value ?? \"\" })),\n        // Read only: the client your app creates per request, with its response, refreshes the cookie.\n        setAll: () => {},\n      },\n    });\n    // getUser() asks Supabase Auth to check the session on every call. Never getSession() here: it\n    // reads the cookie without checking it.\n    const { data: { user } } = await supabase.auth.getUser();\n    if (!user) return null;\n    // Supabase Auth has no organizations: the workspace and the role come from your app's own\n    // records. If the workspace comes from the request (URL, cookie, header), check the user is a\n    // member and take the role from that membership.\n    const workspace = await currentWorkspace(user.id);\n    return workspace && { user: user.id, workspace: workspace.id, role: workspace.role };\n  },\n});\n"
        }
      ],
      "custom": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next pg\nnpm i -D @types/pg\nnpx filelayer init --apply\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer, s3 } from \"filelayer\";\nimport { Pool } from \"pg\";\nimport type { Request } from \"express\";\nimport { getSession } from \"./session\";\n\nexport const fl = filelayer({\n  database: new Pool({ connectionString: process.env.DATABASE_URL }),\n  storage: s3({\n    endpoint: process.env.S3_ENDPOINT!,\n    bucket: process.env.S3_BUCKET!,\n    region: process.env.S3_REGION ?? \"auto\",\n    accessKeyId: process.env.S3_ACCESS_KEY_ID!,\n    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,\n  }),\n  publicUrl: process.env.FILELAYER_PUBLIC_URL,\n  resolveActor: async (req: Request) => {\n    const session = await getSession(req);\n    // The session's workspace and the user's role in it. If the workspace comes from the\n    // request (URL, cookie, header), check the user is a member and take the role from\n    // that membership.\n    return session && { user: session.userId, workspace: session.workspaceId, role: session.role };\n  },\n});\n"
        }
      ]
    }
  },
  "setupManaged": {
    "next": {
      "clerk": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next\nnpx filelayer init --managed --apply --region eu   # or us: ask the user\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { auth } from \"@clerk/nextjs/server\";\n\n// Clerk's default organization roles, mapped to Filelayer's. No default Clerk role means\n// viewer or owner (owner allows the same as admin on files); map a custom role to give one,\n// as \"org:viewer\": \"viewer\". A Clerk role not in ROLES gets no access (role null).\nconst ROLES: Record<string, \"viewer\" | \"member\" | \"admin\" | \"owner\"> = { \"org:admin\": \"admin\", \"org:member\": \"member\" };\n\nexport const fl = filelayer({\n  resolveActor: async () => {\n    const { userId, orgId, orgRole } = await auth();\n    if (!userId || !orgId) return null;\n    return { user: userId, workspace: orgId, role: orgRole && Object.hasOwn(ROLES, orgRole) ? ROLES[orgRole] : null };\n  },\n});\n"
        },
        {
          "path": "app/api/filelayer/[...path]/route.ts",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport const { GET, POST, PUT, DELETE } = fl.handlers.next;\n"
        }
      ],
      "authjs": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next\nnpx filelayer init --managed --apply --region eu   # or us: ask the user\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { auth } from \"@/auth\";\nimport { currentWorkspace } from \"@/lib/workspaces\";\n\nexport const fl = filelayer({\n  resolveActor: async () => {\n    const session = await auth();\n    const userId = session?.user?.id;\n    if (!userId) return null;\n    // Your app's own record of the workspace this user is working in, and their role in it.\n    // If the workspace comes from the request (URL, cookie, header), check the user is a\n    // member and take the role from that membership.\n    const workspace = await currentWorkspace(userId);\n    return workspace && { user: userId, workspace: workspace.id, role: workspace.role };\n  },\n});\n"
        },
        {
          "path": "app/api/filelayer/[...path]/route.ts",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport const { GET, POST, PUT, DELETE } = fl.handlers.next;\n"
        }
      ],
      "better-auth": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next\nnpx filelayer init --managed --apply --region eu   # or us: ask the user\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { headers } from \"next/headers\";\nimport { auth } from \"@/auth\";\n\n// Better Auth's default organization roles, mapped to Filelayer's. A member may hold several,\n// comma-separated (\"admin,member\"): the strongest mapped one counts. No default role means viewer;\n// map a custom role to give it, as viewer: \"viewer\". A role not in ROLES gets no access (role null).\nconst ROLES: Record<string, \"viewer\" | \"member\" | \"admin\" | \"owner\"> = { owner: \"owner\", admin: \"admin\", member: \"member\" };\nconst RANK = [\"viewer\", \"member\", \"admin\", \"owner\"];\nconst strongest = (role: string | undefined) =>\n  (role ?? \"\").split(\",\").map((r) => r.trim()).filter((r) => Object.hasOwn(ROLES, r)).map((r) => ROLES[r])\n    .sort((a, b) => RANK.indexOf(b) - RANK.indexOf(a))[0] ?? null;\n\nexport const fl = filelayer({\n  resolveActor: async () => {\n    // The session is read on the server by Better Auth, from the request's cookies, never from an id\n    // the browser sends. The workspace is the session's active organization.\n    const requestHeaders = await headers();\n    const session = await auth.api.getSession({ headers: requestHeaders });\n    const workspace = session?.session.activeOrganizationId;\n    if (!session || !workspace) return null;\n    // Not a member of that organization (Better Auth throws MEMBER_NOT_FOUND): no role, no access.\n    const member = await auth.api.getActiveMember({ headers: requestHeaders }).catch(() => null);\n    return { user: session.user.id, workspace, role: strongest(member?.role) };\n  },\n});\n"
        },
        {
          "path": "app/api/filelayer/[...path]/route.ts",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport const { GET, POST, PUT, DELETE } = fl.handlers.next;\n"
        }
      ],
      "supabase": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next\nnpx filelayer init --managed --apply --region eu   # or us: ask the user\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { createClient } from \"@/lib/supabase/server\";\nimport { currentWorkspace } from \"@/lib/workspaces\";\n\nexport const fl = filelayer({\n  resolveActor: async () => {\n    const supabase = await createClient();\n    // getUser() asks Supabase Auth to check the session on every call. Never getSession() here: it\n    // reads the cookie without checking it.\n    const { data: { user } } = await supabase.auth.getUser();\n    if (!user) return null;\n    // Supabase Auth has no organizations: the workspace and the role come from your app's own\n    // records. If the workspace comes from the request (URL, cookie, header), check the user is a\n    // member and take the role from that membership.\n    const workspace = await currentWorkspace(user.id);\n    return workspace && { user: user.id, workspace: workspace.id, role: workspace.role };\n  },\n});\n"
        },
        {
          "path": "app/api/filelayer/[...path]/route.ts",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport const { GET, POST, PUT, DELETE } = fl.handlers.next;\n"
        }
      ],
      "custom": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next\nnpx filelayer init --managed --apply --region eu   # or us: ask the user\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { getSession } from \"@/lib/session\";\n\nexport const fl = filelayer({\n  resolveActor: async (request: Request) => {\n    const session = await getSession(request);\n    // The session's workspace and the user's role in it. If the workspace comes from the\n    // request (URL, cookie, header), check the user is a member and take the role from\n    // that membership.\n    return session && { user: session.userId, workspace: session.workspaceId, role: session.role };\n  },\n});\n"
        },
        {
          "path": "app/api/filelayer/[...path]/route.ts",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport const { GET, POST, PUT, DELETE } = fl.handlers.next;\n"
        }
      ]
    },
    "express": {
      "clerk": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next\nnpx filelayer init --managed --apply --region eu   # or us: ask the user\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { getAuth } from \"@clerk/express\";\nimport type { Request } from \"express\";\n\n// Clerk's default organization roles, mapped to Filelayer's. No default Clerk role means\n// viewer or owner (owner allows the same as admin on files); map a custom role to give one,\n// as \"org:viewer\": \"viewer\". A Clerk role not in ROLES gets no access (role null).\nconst ROLES: Record<string, \"viewer\" | \"member\" | \"admin\" | \"owner\"> = { \"org:admin\": \"admin\", \"org:member\": \"member\" };\n\nexport const fl = filelayer({\n  resolveActor: (req: Request) => {\n    const { userId, orgId, orgRole } = getAuth(req);\n    if (!userId || !orgId) return null;\n    return { user: userId, workspace: orgId, role: orgRole && Object.hasOwn(ROLES, orgRole) ? ROLES[orgRole] : null };\n  },\n});\n"
        }
      ],
      "authjs": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next\nnpx filelayer init --managed --apply --region eu   # or us: ask the user\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { getSession } from \"@auth/express\";\nimport type { Request } from \"express\";\nimport { authConfig } from \"./auth\";\nimport { currentWorkspace } from \"./workspaces\";\n\nexport const fl = filelayer({\n  resolveActor: async (req: Request) => {\n    const session = await getSession(req, authConfig);\n    const userId = session?.user?.id;\n    if (!userId) return null;\n    // Your app's own record of the workspace this user is working in, and their role in it.\n    // If the workspace comes from the request (URL, cookie, header), check the user is a\n    // member and take the role from that membership.\n    const workspace = await currentWorkspace(userId);\n    return workspace && { user: userId, workspace: workspace.id, role: workspace.role };\n  },\n});\n"
        }
      ],
      "better-auth": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next\nnpx filelayer init --managed --apply --region eu   # or us: ask the user\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { fromNodeHeaders } from \"better-auth/node\";\nimport type { Request } from \"express\";\nimport { auth } from \"./auth\";\n\n// Better Auth's default organization roles, mapped to Filelayer's. A member may hold several,\n// comma-separated (\"admin,member\"): the strongest mapped one counts. No default role means viewer;\n// map a custom role to give it, as viewer: \"viewer\". A role not in ROLES gets no access (role null).\nconst ROLES: Record<string, \"viewer\" | \"member\" | \"admin\" | \"owner\"> = { owner: \"owner\", admin: \"admin\", member: \"member\" };\nconst RANK = [\"viewer\", \"member\", \"admin\", \"owner\"];\nconst strongest = (role: string | undefined) =>\n  (role ?? \"\").split(\",\").map((r) => r.trim()).filter((r) => Object.hasOwn(ROLES, r)).map((r) => ROLES[r])\n    .sort((a, b) => RANK.indexOf(b) - RANK.indexOf(a))[0] ?? null;\n\nexport const fl = filelayer({\n  resolveActor: async (req: Request) => {\n    // The session is read on the server by Better Auth, from the request's cookies, never from an id\n    // the browser sends. The workspace is the session's active organization.\n    const requestHeaders = fromNodeHeaders(req.headers);\n    const session = await auth.api.getSession({ headers: requestHeaders });\n    const workspace = session?.session.activeOrganizationId;\n    if (!session || !workspace) return null;\n    // Not a member of that organization (Better Auth throws MEMBER_NOT_FOUND): no role, no access.\n    const member = await auth.api.getActiveMember({ headers: requestHeaders }).catch(() => null);\n    return { user: session.user.id, workspace, role: strongest(member?.role) };\n  },\n});\n"
        }
      ],
      "supabase": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next\nnpx filelayer init --managed --apply --region eu   # or us: ask the user\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { createServerClient, parseCookieHeader } from \"@supabase/ssr\";\nimport type { Request } from \"express\";\nimport { currentWorkspace } from \"./workspaces\";\n\nexport const fl = filelayer({\n  resolveActor: async (req: Request) => {\n    const supabase = createServerClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {\n      cookies: {\n        getAll: () => parseCookieHeader(req.headers.cookie ?? \"\").map(({ name, value }) => ({ name, value: value ?? \"\" })),\n        // Read only: the client your app creates per request, with its response, refreshes the cookie.\n        setAll: () => {},\n      },\n    });\n    // getUser() asks Supabase Auth to check the session on every call. Never getSession() here: it\n    // reads the cookie without checking it.\n    const { data: { user } } = await supabase.auth.getUser();\n    if (!user) return null;\n    // Supabase Auth has no organizations: the workspace and the role come from your app's own\n    // records. If the workspace comes from the request (URL, cookie, header), check the user is a\n    // member and take the role from that membership.\n    const workspace = await currentWorkspace(user.id);\n    return workspace && { user: user.id, workspace: workspace.id, role: workspace.role };\n  },\n});\n"
        }
      ],
      "custom": [
        {
          "path": "(shell)",
          "code": "npm i filelayer@next\nnpx filelayer init --managed --apply --region eu   # or us: ask the user\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport type { Request } from \"express\";\nimport { getSession } from \"./session\";\n\nexport const fl = filelayer({\n  resolveActor: async (req: Request) => {\n    const session = await getSession(req);\n    // The session's workspace and the user's role in it. If the workspace comes from the\n    // request (URL, cookie, header), check the user is a member and take the role from\n    // that membership.\n    return session && { user: session.userId, workspace: session.workspaceId, role: session.role };\n  },\n});\n"
        }
      ]
    }
  },
  "upload": {
    "next": {
      "clerk": [
        {
          "path": "components/upload-button.tsx",
          "code": "\"use client\";\nimport { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport function UploadButton({ onUploaded }: { onUploaded?: (id: string) => void }) {\n  return (\n    <input\n      type=\"file\"\n      onChange={async (event) => {\n        const file = event.target.files?.[0];\n        if (!file) return;\n        // \"workspace\": every member of the workspace sees it. Without access, a file is\n        // \"private\" (the defaultAccess setting): only its uploader sees it.\n        const uploaded = await files.upload(file, { access: \"workspace\" });\n        onUploaded?.(uploaded.id);\n      }}\n    />\n  );\n}\n"
        }
      ],
      "authjs": [
        {
          "path": "components/upload-button.tsx",
          "code": "\"use client\";\nimport { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport function UploadButton({ onUploaded }: { onUploaded?: (id: string) => void }) {\n  return (\n    <input\n      type=\"file\"\n      onChange={async (event) => {\n        const file = event.target.files?.[0];\n        if (!file) return;\n        // \"workspace\": every member of the workspace sees it. Without access, a file is\n        // \"private\" (the defaultAccess setting): only its uploader sees it.\n        const uploaded = await files.upload(file, { access: \"workspace\" });\n        onUploaded?.(uploaded.id);\n      }}\n    />\n  );\n}\n"
        }
      ],
      "better-auth": [
        {
          "path": "components/upload-button.tsx",
          "code": "\"use client\";\nimport { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport function UploadButton({ onUploaded }: { onUploaded?: (id: string) => void }) {\n  return (\n    <input\n      type=\"file\"\n      onChange={async (event) => {\n        const file = event.target.files?.[0];\n        if (!file) return;\n        // \"workspace\": every member of the workspace sees it. Without access, a file is\n        // \"private\" (the defaultAccess setting): only its uploader sees it.\n        const uploaded = await files.upload(file, { access: \"workspace\" });\n        onUploaded?.(uploaded.id);\n      }}\n    />\n  );\n}\n"
        }
      ],
      "supabase": [
        {
          "path": "components/upload-button.tsx",
          "code": "\"use client\";\nimport { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport function UploadButton({ onUploaded }: { onUploaded?: (id: string) => void }) {\n  return (\n    <input\n      type=\"file\"\n      onChange={async (event) => {\n        const file = event.target.files?.[0];\n        if (!file) return;\n        // \"workspace\": every member of the workspace sees it. Without access, a file is\n        // \"private\" (the defaultAccess setting): only its uploader sees it.\n        const uploaded = await files.upload(file, { access: \"workspace\" });\n        onUploaded?.(uploaded.id);\n      }}\n    />\n  );\n}\n"
        }
      ],
      "custom": [
        {
          "path": "components/upload-button.tsx",
          "code": "\"use client\";\nimport { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport function UploadButton({ onUploaded }: { onUploaded?: (id: string) => void }) {\n  return (\n    <input\n      type=\"file\"\n      onChange={async (event) => {\n        const file = event.target.files?.[0];\n        if (!file) return;\n        // \"workspace\": every member of the workspace sees it. Without access, a file is\n        // \"private\" (the defaultAccess setting): only its uploader sees it.\n        const uploaded = await files.upload(file, { access: \"workspace\" });\n        onUploaded?.(uploaded.id);\n      }}\n    />\n  );\n}\n"
        }
      ]
    },
    "express": {
      "clerk": [
        {
          "path": "public/upload.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\nconst input = document.querySelector<HTMLInputElement>(\"#file\")!;\n\ninput.addEventListener(\"change\", async () => {\n  const file = input.files?.[0];\n  if (!file) return;\n  // \"workspace\": every member of the workspace sees it. Without access, a file is\n  // \"private\" (the defaultAccess setting): only its uploader sees it.\n  const uploaded = await files.upload(file, { access: \"workspace\" });\n  console.log(\"uploaded\", uploaded.id);\n});\n"
        }
      ],
      "authjs": [
        {
          "path": "public/upload.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\nconst input = document.querySelector<HTMLInputElement>(\"#file\")!;\n\ninput.addEventListener(\"change\", async () => {\n  const file = input.files?.[0];\n  if (!file) return;\n  // \"workspace\": every member of the workspace sees it. Without access, a file is\n  // \"private\" (the defaultAccess setting): only its uploader sees it.\n  const uploaded = await files.upload(file, { access: \"workspace\" });\n  console.log(\"uploaded\", uploaded.id);\n});\n"
        }
      ],
      "better-auth": [
        {
          "path": "public/upload.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\nconst input = document.querySelector<HTMLInputElement>(\"#file\")!;\n\ninput.addEventListener(\"change\", async () => {\n  const file = input.files?.[0];\n  if (!file) return;\n  // \"workspace\": every member of the workspace sees it. Without access, a file is\n  // \"private\" (the defaultAccess setting): only its uploader sees it.\n  const uploaded = await files.upload(file, { access: \"workspace\" });\n  console.log(\"uploaded\", uploaded.id);\n});\n"
        }
      ],
      "supabase": [
        {
          "path": "public/upload.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\nconst input = document.querySelector<HTMLInputElement>(\"#file\")!;\n\ninput.addEventListener(\"change\", async () => {\n  const file = input.files?.[0];\n  if (!file) return;\n  // \"workspace\": every member of the workspace sees it. Without access, a file is\n  // \"private\" (the defaultAccess setting): only its uploader sees it.\n  const uploaded = await files.upload(file, { access: \"workspace\" });\n  console.log(\"uploaded\", uploaded.id);\n});\n"
        }
      ],
      "custom": [
        {
          "path": "public/upload.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\nconst input = document.querySelector<HTMLInputElement>(\"#file\")!;\n\ninput.addEventListener(\"change\", async () => {\n  const file = input.files?.[0];\n  if (!file) return;\n  // \"workspace\": every member of the workspace sees it. Without access, a file is\n  // \"private\" (the defaultAccess setting): only its uploader sees it.\n  const uploaded = await files.upload(file, { access: \"workspace\" });\n  console.log(\"uploaded\", uploaded.id);\n});\n"
        }
      ]
    }
  },
  "list": {
    "next": {
      "clerk": [
        {
          "path": "app/files/page.tsx",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport default async function FilesPage() {\n  // resolveActor reads the session with auth(), so no Request is needed here.\n  const actor = await fl.actor();\n  const { files } = await fl.files.list({ actor });\n  return (\n    <ul>\n      {files.map((file) => <li key={file.id}>{file.name}</li>)}\n    </ul>\n  );\n}\n"
        }
      ],
      "authjs": [
        {
          "path": "app/files/page.tsx",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport default async function FilesPage() {\n  // resolveActor reads the session with auth(), so no Request is needed here.\n  const actor = await fl.actor();\n  const { files } = await fl.files.list({ actor });\n  return (\n    <ul>\n      {files.map((file) => <li key={file.id}>{file.name}</li>)}\n    </ul>\n  );\n}\n"
        }
      ],
      "better-auth": [
        {
          "path": "app/files/page.tsx",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport default async function FilesPage() {\n  // resolveActor reads the session with auth(), so no Request is needed here.\n  const actor = await fl.actor();\n  const { files } = await fl.files.list({ actor });\n  return (\n    <ul>\n      {files.map((file) => <li key={file.id}>{file.name}</li>)}\n    </ul>\n  );\n}\n"
        }
      ],
      "supabase": [
        {
          "path": "app/files/page.tsx",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport default async function FilesPage() {\n  // resolveActor reads the session with auth(), so no Request is needed here.\n  const actor = await fl.actor();\n  const { files } = await fl.files.list({ actor });\n  return (\n    <ul>\n      {files.map((file) => <li key={file.id}>{file.name}</li>)}\n    </ul>\n  );\n}\n"
        }
      ],
      "custom": [
        {
          "path": "app/files/page.tsx",
          "code": "import { headers } from \"next/headers\";\nimport { fl } from \"@/lib/filelayer\";\n\nexport default async function FilesPage() {\n  // resolveActor reads the session from the request: give it the incoming headers.\n  const actor = await fl.actor(new Request(\"http://localhost/\", { headers: await headers() }));\n  const { files } = await fl.files.list({ actor });\n  return (\n    <ul>\n      {files.map((file) => <li key={file.id}>{file.name}</li>)}\n    </ul>\n  );\n}\n"
        }
      ]
    },
    "express": {
      "clerk": [
        {
          "path": "src/routes/files.ts",
          "code": "import type { Request, Response } from \"express\";\nimport { fl } from \"../filelayer\";\n\nexport async function listFiles(req: Request, res: Response) {\n  const actor = await fl.actor(req);\n  const { files } = await fl.files.list({ actor });\n  res.json(files.map((file) => ({ id: file.id, name: file.name })));\n}\n"
        }
      ],
      "authjs": [
        {
          "path": "src/routes/files.ts",
          "code": "import type { Request, Response } from \"express\";\nimport { fl } from \"../filelayer\";\n\nexport async function listFiles(req: Request, res: Response) {\n  const actor = await fl.actor(req);\n  const { files } = await fl.files.list({ actor });\n  res.json(files.map((file) => ({ id: file.id, name: file.name })));\n}\n"
        }
      ],
      "better-auth": [
        {
          "path": "src/routes/files.ts",
          "code": "import type { Request, Response } from \"express\";\nimport { fl } from \"../filelayer\";\n\nexport async function listFiles(req: Request, res: Response) {\n  const actor = await fl.actor(req);\n  const { files } = await fl.files.list({ actor });\n  res.json(files.map((file) => ({ id: file.id, name: file.name })));\n}\n"
        }
      ],
      "supabase": [
        {
          "path": "src/routes/files.ts",
          "code": "import type { Request, Response } from \"express\";\nimport { fl } from \"../filelayer\";\n\nexport async function listFiles(req: Request, res: Response) {\n  const actor = await fl.actor(req);\n  const { files } = await fl.files.list({ actor });\n  res.json(files.map((file) => ({ id: file.id, name: file.name })));\n}\n"
        }
      ],
      "custom": [
        {
          "path": "src/routes/files.ts",
          "code": "import type { Request, Response } from \"express\";\nimport { fl } from \"../filelayer\";\n\nexport async function listFiles(req: Request, res: Response) {\n  const actor = await fl.actor(req);\n  const { files } = await fl.files.list({ actor });\n  res.json(files.map((file) => ({ id: file.id, name: file.name })));\n}\n"
        }
      ]
    }
  },
  "share": {
    "next": {
      "clerk": [
        {
          "path": "lib/share.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport async function shareForAWeek(fileId: string): Promise<string> {\n  const link = await files.share(fileId, { expiresIn: \"7d\", maxDownloads: 3 });\n  return link.url!;\n}\n"
        }
      ],
      "authjs": [
        {
          "path": "lib/share.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport async function shareForAWeek(fileId: string): Promise<string> {\n  const link = await files.share(fileId, { expiresIn: \"7d\", maxDownloads: 3 });\n  return link.url!;\n}\n"
        }
      ],
      "better-auth": [
        {
          "path": "lib/share.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport async function shareForAWeek(fileId: string): Promise<string> {\n  const link = await files.share(fileId, { expiresIn: \"7d\", maxDownloads: 3 });\n  return link.url!;\n}\n"
        }
      ],
      "supabase": [
        {
          "path": "lib/share.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport async function shareForAWeek(fileId: string): Promise<string> {\n  const link = await files.share(fileId, { expiresIn: \"7d\", maxDownloads: 3 });\n  return link.url!;\n}\n"
        }
      ],
      "custom": [
        {
          "path": "lib/share.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport async function shareForAWeek(fileId: string): Promise<string> {\n  const link = await files.share(fileId, { expiresIn: \"7d\", maxDownloads: 3 });\n  return link.url!;\n}\n"
        }
      ]
    },
    "express": {
      "clerk": [
        {
          "path": "lib/share.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport async function shareForAWeek(fileId: string): Promise<string> {\n  const link = await files.share(fileId, { expiresIn: \"7d\", maxDownloads: 3 });\n  return link.url!;\n}\n"
        }
      ],
      "authjs": [
        {
          "path": "lib/share.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport async function shareForAWeek(fileId: string): Promise<string> {\n  const link = await files.share(fileId, { expiresIn: \"7d\", maxDownloads: 3 });\n  return link.url!;\n}\n"
        }
      ],
      "better-auth": [
        {
          "path": "lib/share.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport async function shareForAWeek(fileId: string): Promise<string> {\n  const link = await files.share(fileId, { expiresIn: \"7d\", maxDownloads: 3 });\n  return link.url!;\n}\n"
        }
      ],
      "supabase": [
        {
          "path": "lib/share.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport async function shareForAWeek(fileId: string): Promise<string> {\n  const link = await files.share(fileId, { expiresIn: \"7d\", maxDownloads: 3 });\n  return link.url!;\n}\n"
        }
      ],
      "custom": [
        {
          "path": "lib/share.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport async function shareForAWeek(fileId: string): Promise<string> {\n  const link = await files.share(fileId, { expiresIn: \"7d\", maxDownloads: 3 });\n  return link.url!;\n}\n"
        }
      ]
    }
  },
  "publicAsset": {
    "next": {
      "clerk": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call:\nsettings: { allowPublic: true }\n"
        },
        {
          "path": "lib/avatar.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\n// Returns the URL to store as the user's avatar.\nexport async function uploadAvatar(image: File): Promise<string> {\n  const uploaded = await files.upload(image, { access: \"public\" });\n  return uploaded.publicUrl!;\n}\n"
        }
      ],
      "authjs": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call:\nsettings: { allowPublic: true }\n"
        },
        {
          "path": "lib/avatar.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\n// Returns the URL to store as the user's avatar.\nexport async function uploadAvatar(image: File): Promise<string> {\n  const uploaded = await files.upload(image, { access: \"public\" });\n  return uploaded.publicUrl!;\n}\n"
        }
      ],
      "better-auth": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call:\nsettings: { allowPublic: true }\n"
        },
        {
          "path": "lib/avatar.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\n// Returns the URL to store as the user's avatar.\nexport async function uploadAvatar(image: File): Promise<string> {\n  const uploaded = await files.upload(image, { access: \"public\" });\n  return uploaded.publicUrl!;\n}\n"
        }
      ],
      "supabase": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call:\nsettings: { allowPublic: true }\n"
        },
        {
          "path": "lib/avatar.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\n// Returns the URL to store as the user's avatar.\nexport async function uploadAvatar(image: File): Promise<string> {\n  const uploaded = await files.upload(image, { access: \"public\" });\n  return uploaded.publicUrl!;\n}\n"
        }
      ],
      "custom": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call:\nsettings: { allowPublic: true }\n"
        },
        {
          "path": "lib/avatar.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\n// Returns the URL to store as the user's avatar.\nexport async function uploadAvatar(image: File): Promise<string> {\n  const uploaded = await files.upload(image, { access: \"public\" });\n  return uploaded.publicUrl!;\n}\n"
        }
      ]
    },
    "express": {
      "clerk": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call:\nsettings: { allowPublic: true }\n"
        },
        {
          "path": "lib/avatar.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\n// Returns the URL to store as the user's avatar.\nexport async function uploadAvatar(image: File): Promise<string> {\n  const uploaded = await files.upload(image, { access: \"public\" });\n  return uploaded.publicUrl!;\n}\n"
        }
      ],
      "authjs": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call:\nsettings: { allowPublic: true }\n"
        },
        {
          "path": "lib/avatar.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\n// Returns the URL to store as the user's avatar.\nexport async function uploadAvatar(image: File): Promise<string> {\n  const uploaded = await files.upload(image, { access: \"public\" });\n  return uploaded.publicUrl!;\n}\n"
        }
      ],
      "better-auth": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call:\nsettings: { allowPublic: true }\n"
        },
        {
          "path": "lib/avatar.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\n// Returns the URL to store as the user's avatar.\nexport async function uploadAvatar(image: File): Promise<string> {\n  const uploaded = await files.upload(image, { access: \"public\" });\n  return uploaded.publicUrl!;\n}\n"
        }
      ],
      "supabase": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call:\nsettings: { allowPublic: true }\n"
        },
        {
          "path": "lib/avatar.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\n// Returns the URL to store as the user's avatar.\nexport async function uploadAvatar(image: File): Promise<string> {\n  const uploaded = await files.upload(image, { access: \"public\" });\n  return uploaded.publicUrl!;\n}\n"
        }
      ],
      "custom": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call:\nsettings: { allowPublic: true }\n"
        },
        {
          "path": "lib/avatar.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\n// Returns the URL to store as the user's avatar.\nexport async function uploadAvatar(image: File): Promise<string> {\n  const uploaded = await files.upload(image, { access: \"public\" });\n  return uploaded.publicUrl!;\n}\n"
        }
      ]
    }
  },
  "deploy": {
    "next": {
      "clerk": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call: migrate in the deploy step, never on a request.\nmigrations: \"deploy\"\n"
        },
        {
          "path": "scripts/filelayer-migrate.mts",
          "code": "// Run in the deploy step, before the app starts: npm run migrate (node scripts/filelayer-migrate.mts).\n// .mts: Node runs it as a module, with no warning, whatever package.json's \"type\" is.\nimport { migrate } from \"filelayer\";\nimport { Pool } from \"pg\";\n\n// A Vercel preview build shares the production database unless you give previews\n// their own: it migrates only in production, or with FILELAYER_MIGRATE_PREVIEW=1\n// once DATABASE_URL points at a database of the previews' own.\nconst env = process.env.VERCEL_ENV;\nif (env && env !== \"production\" && process.env.FILELAYER_MIGRATE_PREVIEW !== \"1\") {\n  console.log(`filelayer: not migrating a ${env} build`);\n} else {\n  const database = new Pool({ connectionString: process.env.DATABASE_URL });\n  await migrate(database);\n  await database.end();\n}\n"
        },
        {
          "path": "app/api/cron/filelayer-jobs/route.ts",
          "code": "import { createHash, timingSafeEqual } from \"node:crypto\";\nimport { fl } from \"@/lib/filelayer\";\n\n// Called on a schedule (vercel.json crons) with Authorization: Bearer <CRON_SECRET>.\n// Outside the handler's mount, with no resolveActor: the secret is the only way in.\n// Nothing from the request reaches jobs.run, and the answer is the counts alone.\nexport async function GET(request: Request) {\n  const secret = process.env.CRON_SECRET;\n  // Compared as hashes of equal length, in constant time.\n  const digest = (value: string) => createHash(\"sha256\").update(value).digest();\n  const given = digest(request.headers.get(\"authorization\") ?? \"\");\n  if (!secret || !timingSafeEqual(given, digest(`Bearer ${secret}`))) {\n    // The header tells npx filelayer check this 401 is the route's, not a middleware's.\n    return new Response(null, { status: 401, headers: { \"x-filelayer-cron\": \"refused\" } });\n  }\n  const { purged, expired, orphans } = await fl.jobs.run();\n  return Response.json({ purged, expired, orphans });\n}\n"
        },
        {
          "path": "(vercel.json)",
          "code": "// vercel.json: once a day at 03:00 UTC. Run it more often if your Vercel plan allows;\n// set CRON_SECRET in the project's environment variables for the Bearer token.\n// { \"crons\": [{ \"path\": \"/api/cron/filelayer-jobs\", \"schedule\": \"0 3 * * *\" }] }\n"
        }
      ],
      "authjs": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call: migrate in the deploy step, never on a request.\nmigrations: \"deploy\"\n"
        },
        {
          "path": "scripts/filelayer-migrate.mts",
          "code": "// Run in the deploy step, before the app starts: npm run migrate (node scripts/filelayer-migrate.mts).\n// .mts: Node runs it as a module, with no warning, whatever package.json's \"type\" is.\nimport { migrate } from \"filelayer\";\nimport { Pool } from \"pg\";\n\n// A Vercel preview build shares the production database unless you give previews\n// their own: it migrates only in production, or with FILELAYER_MIGRATE_PREVIEW=1\n// once DATABASE_URL points at a database of the previews' own.\nconst env = process.env.VERCEL_ENV;\nif (env && env !== \"production\" && process.env.FILELAYER_MIGRATE_PREVIEW !== \"1\") {\n  console.log(`filelayer: not migrating a ${env} build`);\n} else {\n  const database = new Pool({ connectionString: process.env.DATABASE_URL });\n  await migrate(database);\n  await database.end();\n}\n"
        },
        {
          "path": "app/api/cron/filelayer-jobs/route.ts",
          "code": "import { createHash, timingSafeEqual } from \"node:crypto\";\nimport { fl } from \"@/lib/filelayer\";\n\n// Called on a schedule (vercel.json crons) with Authorization: Bearer <CRON_SECRET>.\n// Outside the handler's mount, with no resolveActor: the secret is the only way in.\n// Nothing from the request reaches jobs.run, and the answer is the counts alone.\nexport async function GET(request: Request) {\n  const secret = process.env.CRON_SECRET;\n  // Compared as hashes of equal length, in constant time.\n  const digest = (value: string) => createHash(\"sha256\").update(value).digest();\n  const given = digest(request.headers.get(\"authorization\") ?? \"\");\n  if (!secret || !timingSafeEqual(given, digest(`Bearer ${secret}`))) {\n    // The header tells npx filelayer check this 401 is the route's, not a middleware's.\n    return new Response(null, { status: 401, headers: { \"x-filelayer-cron\": \"refused\" } });\n  }\n  const { purged, expired, orphans } = await fl.jobs.run();\n  return Response.json({ purged, expired, orphans });\n}\n"
        },
        {
          "path": "(vercel.json)",
          "code": "// vercel.json: once a day at 03:00 UTC. Run it more often if your Vercel plan allows;\n// set CRON_SECRET in the project's environment variables for the Bearer token.\n// { \"crons\": [{ \"path\": \"/api/cron/filelayer-jobs\", \"schedule\": \"0 3 * * *\" }] }\n"
        }
      ],
      "better-auth": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call: migrate in the deploy step, never on a request.\nmigrations: \"deploy\"\n"
        },
        {
          "path": "scripts/filelayer-migrate.mts",
          "code": "// Run in the deploy step, before the app starts: npm run migrate (node scripts/filelayer-migrate.mts).\n// .mts: Node runs it as a module, with no warning, whatever package.json's \"type\" is.\nimport { migrate } from \"filelayer\";\nimport { Pool } from \"pg\";\n\n// A Vercel preview build shares the production database unless you give previews\n// their own: it migrates only in production, or with FILELAYER_MIGRATE_PREVIEW=1\n// once DATABASE_URL points at a database of the previews' own.\nconst env = process.env.VERCEL_ENV;\nif (env && env !== \"production\" && process.env.FILELAYER_MIGRATE_PREVIEW !== \"1\") {\n  console.log(`filelayer: not migrating a ${env} build`);\n} else {\n  const database = new Pool({ connectionString: process.env.DATABASE_URL });\n  await migrate(database);\n  await database.end();\n}\n"
        },
        {
          "path": "app/api/cron/filelayer-jobs/route.ts",
          "code": "import { createHash, timingSafeEqual } from \"node:crypto\";\nimport { fl } from \"@/lib/filelayer\";\n\n// Called on a schedule (vercel.json crons) with Authorization: Bearer <CRON_SECRET>.\n// Outside the handler's mount, with no resolveActor: the secret is the only way in.\n// Nothing from the request reaches jobs.run, and the answer is the counts alone.\nexport async function GET(request: Request) {\n  const secret = process.env.CRON_SECRET;\n  // Compared as hashes of equal length, in constant time.\n  const digest = (value: string) => createHash(\"sha256\").update(value).digest();\n  const given = digest(request.headers.get(\"authorization\") ?? \"\");\n  if (!secret || !timingSafeEqual(given, digest(`Bearer ${secret}`))) {\n    // The header tells npx filelayer check this 401 is the route's, not a middleware's.\n    return new Response(null, { status: 401, headers: { \"x-filelayer-cron\": \"refused\" } });\n  }\n  const { purged, expired, orphans } = await fl.jobs.run();\n  return Response.json({ purged, expired, orphans });\n}\n"
        },
        {
          "path": "(vercel.json)",
          "code": "// vercel.json: once a day at 03:00 UTC. Run it more often if your Vercel plan allows;\n// set CRON_SECRET in the project's environment variables for the Bearer token.\n// { \"crons\": [{ \"path\": \"/api/cron/filelayer-jobs\", \"schedule\": \"0 3 * * *\" }] }\n"
        }
      ],
      "supabase": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call: migrate in the deploy step, never on a request.\nmigrations: \"deploy\"\n"
        },
        {
          "path": "scripts/filelayer-migrate.mts",
          "code": "// Run in the deploy step, before the app starts: npm run migrate (node scripts/filelayer-migrate.mts).\n// .mts: Node runs it as a module, with no warning, whatever package.json's \"type\" is.\nimport { migrate } from \"filelayer\";\nimport { Pool } from \"pg\";\n\n// A Vercel preview build shares the production database unless you give previews\n// their own: it migrates only in production, or with FILELAYER_MIGRATE_PREVIEW=1\n// once DATABASE_URL points at a database of the previews' own.\nconst env = process.env.VERCEL_ENV;\nif (env && env !== \"production\" && process.env.FILELAYER_MIGRATE_PREVIEW !== \"1\") {\n  console.log(`filelayer: not migrating a ${env} build`);\n} else {\n  const database = new Pool({ connectionString: process.env.DATABASE_URL });\n  await migrate(database);\n  await database.end();\n}\n"
        },
        {
          "path": "app/api/cron/filelayer-jobs/route.ts",
          "code": "import { createHash, timingSafeEqual } from \"node:crypto\";\nimport { fl } from \"@/lib/filelayer\";\n\n// Called on a schedule (vercel.json crons) with Authorization: Bearer <CRON_SECRET>.\n// Outside the handler's mount, with no resolveActor: the secret is the only way in.\n// Nothing from the request reaches jobs.run, and the answer is the counts alone.\nexport async function GET(request: Request) {\n  const secret = process.env.CRON_SECRET;\n  // Compared as hashes of equal length, in constant time.\n  const digest = (value: string) => createHash(\"sha256\").update(value).digest();\n  const given = digest(request.headers.get(\"authorization\") ?? \"\");\n  if (!secret || !timingSafeEqual(given, digest(`Bearer ${secret}`))) {\n    // The header tells npx filelayer check this 401 is the route's, not a middleware's.\n    return new Response(null, { status: 401, headers: { \"x-filelayer-cron\": \"refused\" } });\n  }\n  const { purged, expired, orphans } = await fl.jobs.run();\n  return Response.json({ purged, expired, orphans });\n}\n"
        },
        {
          "path": "(vercel.json)",
          "code": "// vercel.json: once a day at 03:00 UTC. Run it more often if your Vercel plan allows;\n// set CRON_SECRET in the project's environment variables for the Bearer token.\n// { \"crons\": [{ \"path\": \"/api/cron/filelayer-jobs\", \"schedule\": \"0 3 * * *\" }] }\n"
        }
      ],
      "custom": [
        {
          "path": "(settings)",
          "code": "// In the filelayer({ ... }) call: migrate in the deploy step, never on a request.\nmigrations: \"deploy\"\n"
        },
        {
          "path": "scripts/filelayer-migrate.mts",
          "code": "// Run in the deploy step, before the app starts: npm run migrate (node scripts/filelayer-migrate.mts).\n// .mts: Node runs it as a module, with no warning, whatever package.json's \"type\" is.\nimport { migrate } from \"filelayer\";\nimport { Pool } from \"pg\";\n\n// A Vercel preview build shares the production database unless you give previews\n// their own: it migrates only in production, or with FILELAYER_MIGRATE_PREVIEW=1\n// once DATABASE_URL points at a database of the previews' own.\nconst env = process.env.VERCEL_ENV;\nif (env && env !== \"production\" && process.env.FILELAYER_MIGRATE_PREVIEW !== \"1\") {\n  console.log(`filelayer: not migrating a ${env} build`);\n} else {\n  const database = new Pool({ connectionString: process.env.DATABASE_URL });\n  await migrate(database);\n  await database.end();\n}\n"
        },
        {
          "path": "app/api/cron/filelayer-jobs/route.ts",
          "code": "import { createHash, timingSafeEqual } from \"node:crypto\";\nimport { fl } from \"@/lib/filelayer\";\n\n// Called on a schedule (vercel.json crons) with Authorization: Bearer <CRON_SECRET>.\n// Outside the handler's mount, with no resolveActor: the secret is the only way in.\n// Nothing from the request reaches jobs.run, and the answer is the counts alone.\nexport async function GET(request: Request) {\n  const secret = process.env.CRON_SECRET;\n  // Compared as hashes of equal length, in constant time.\n  const digest = (value: string) => createHash(\"sha256\").update(value).digest();\n  const given = digest(request.headers.get(\"authorization\") ?? \"\");\n  if (!secret || !timingSafeEqual(given, digest(`Bearer ${secret}`))) {\n    // The header tells npx filelayer check this 401 is the route's, not a middleware's.\n    return new Response(null, { status: 401, headers: { \"x-filelayer-cron\": \"refused\" } });\n  }\n  const { purged, expired, orphans } = await fl.jobs.run();\n  return Response.json({ purged, expired, orphans });\n}\n"
        },
        {
          "path": "(vercel.json)",
          "code": "// vercel.json: once a day at 03:00 UTC. Run it more often if your Vercel plan allows;\n// set CRON_SECRET in the project's environment variables for the Bearer token.\n// { \"crons\": [{ \"path\": \"/api/cron/filelayer-jobs\", \"schedule\": \"0 3 * * *\" }] }\n"
        }
      ]
    },
    "express": {
      "clerk": [
        {
          "path": "(settings)",
          "code": "// Only with several instances. In the filelayer({ ... }) call:\nmigrations: \"deploy\"\n"
        },
        {
          "path": "scripts/filelayer-migrate.mts",
          "code": "// Run in the deploy step, before the app starts: npm run migrate (node scripts/filelayer-migrate.mts).\n// .mts: Node runs it as a module, with no warning, whatever package.json's \"type\" is.\nimport { migrate } from \"filelayer\";\nimport { Pool } from \"pg\";\n\n// A Vercel preview build shares the production database unless you give previews\n// their own: it migrates only in production, or with FILELAYER_MIGRATE_PREVIEW=1\n// once DATABASE_URL points at a database of the previews' own.\nconst env = process.env.VERCEL_ENV;\nif (env && env !== \"production\" && process.env.FILELAYER_MIGRATE_PREVIEW !== \"1\") {\n  console.log(`filelayer: not migrating a ${env} build`);\n} else {\n  const database = new Pool({ connectionString: process.env.DATABASE_URL });\n  await migrate(database);\n  await database.end();\n}\n"
        },
        {
          "path": "scripts/filelayer-jobs.ts",
          "code": "// Run on a schedule (a cron job), once an hour: node scripts/filelayer-jobs.ts\nimport { fl } from \"../src/filelayer\";\n\nconst { purged, expired, orphans } = await fl.jobs.run();\nconsole.log(JSON.stringify({ purged, expired, orphans }));\n"
        }
      ],
      "authjs": [
        {
          "path": "(settings)",
          "code": "// Only with several instances. In the filelayer({ ... }) call:\nmigrations: \"deploy\"\n"
        },
        {
          "path": "scripts/filelayer-migrate.mts",
          "code": "// Run in the deploy step, before the app starts: npm run migrate (node scripts/filelayer-migrate.mts).\n// .mts: Node runs it as a module, with no warning, whatever package.json's \"type\" is.\nimport { migrate } from \"filelayer\";\nimport { Pool } from \"pg\";\n\n// A Vercel preview build shares the production database unless you give previews\n// their own: it migrates only in production, or with FILELAYER_MIGRATE_PREVIEW=1\n// once DATABASE_URL points at a database of the previews' own.\nconst env = process.env.VERCEL_ENV;\nif (env && env !== \"production\" && process.env.FILELAYER_MIGRATE_PREVIEW !== \"1\") {\n  console.log(`filelayer: not migrating a ${env} build`);\n} else {\n  const database = new Pool({ connectionString: process.env.DATABASE_URL });\n  await migrate(database);\n  await database.end();\n}\n"
        },
        {
          "path": "scripts/filelayer-jobs.ts",
          "code": "// Run on a schedule (a cron job), once an hour: node scripts/filelayer-jobs.ts\nimport { fl } from \"../src/filelayer\";\n\nconst { purged, expired, orphans } = await fl.jobs.run();\nconsole.log(JSON.stringify({ purged, expired, orphans }));\n"
        }
      ],
      "better-auth": [
        {
          "path": "(settings)",
          "code": "// Only with several instances. In the filelayer({ ... }) call:\nmigrations: \"deploy\"\n"
        },
        {
          "path": "scripts/filelayer-migrate.mts",
          "code": "// Run in the deploy step, before the app starts: npm run migrate (node scripts/filelayer-migrate.mts).\n// .mts: Node runs it as a module, with no warning, whatever package.json's \"type\" is.\nimport { migrate } from \"filelayer\";\nimport { Pool } from \"pg\";\n\n// A Vercel preview build shares the production database unless you give previews\n// their own: it migrates only in production, or with FILELAYER_MIGRATE_PREVIEW=1\n// once DATABASE_URL points at a database of the previews' own.\nconst env = process.env.VERCEL_ENV;\nif (env && env !== \"production\" && process.env.FILELAYER_MIGRATE_PREVIEW !== \"1\") {\n  console.log(`filelayer: not migrating a ${env} build`);\n} else {\n  const database = new Pool({ connectionString: process.env.DATABASE_URL });\n  await migrate(database);\n  await database.end();\n}\n"
        },
        {
          "path": "scripts/filelayer-jobs.ts",
          "code": "// Run on a schedule (a cron job), once an hour: node scripts/filelayer-jobs.ts\nimport { fl } from \"../src/filelayer\";\n\nconst { purged, expired, orphans } = await fl.jobs.run();\nconsole.log(JSON.stringify({ purged, expired, orphans }));\n"
        }
      ],
      "supabase": [
        {
          "path": "(settings)",
          "code": "// Only with several instances. In the filelayer({ ... }) call:\nmigrations: \"deploy\"\n"
        },
        {
          "path": "scripts/filelayer-migrate.mts",
          "code": "// Run in the deploy step, before the app starts: npm run migrate (node scripts/filelayer-migrate.mts).\n// .mts: Node runs it as a module, with no warning, whatever package.json's \"type\" is.\nimport { migrate } from \"filelayer\";\nimport { Pool } from \"pg\";\n\n// A Vercel preview build shares the production database unless you give previews\n// their own: it migrates only in production, or with FILELAYER_MIGRATE_PREVIEW=1\n// once DATABASE_URL points at a database of the previews' own.\nconst env = process.env.VERCEL_ENV;\nif (env && env !== \"production\" && process.env.FILELAYER_MIGRATE_PREVIEW !== \"1\") {\n  console.log(`filelayer: not migrating a ${env} build`);\n} else {\n  const database = new Pool({ connectionString: process.env.DATABASE_URL });\n  await migrate(database);\n  await database.end();\n}\n"
        },
        {
          "path": "scripts/filelayer-jobs.ts",
          "code": "// Run on a schedule (a cron job), once an hour: node scripts/filelayer-jobs.ts\nimport { fl } from \"../src/filelayer\";\n\nconst { purged, expired, orphans } = await fl.jobs.run();\nconsole.log(JSON.stringify({ purged, expired, orphans }));\n"
        }
      ],
      "custom": [
        {
          "path": "(settings)",
          "code": "// Only with several instances. In the filelayer({ ... }) call:\nmigrations: \"deploy\"\n"
        },
        {
          "path": "scripts/filelayer-migrate.mts",
          "code": "// Run in the deploy step, before the app starts: npm run migrate (node scripts/filelayer-migrate.mts).\n// .mts: Node runs it as a module, with no warning, whatever package.json's \"type\" is.\nimport { migrate } from \"filelayer\";\nimport { Pool } from \"pg\";\n\n// A Vercel preview build shares the production database unless you give previews\n// their own: it migrates only in production, or with FILELAYER_MIGRATE_PREVIEW=1\n// once DATABASE_URL points at a database of the previews' own.\nconst env = process.env.VERCEL_ENV;\nif (env && env !== \"production\" && process.env.FILELAYER_MIGRATE_PREVIEW !== \"1\") {\n  console.log(`filelayer: not migrating a ${env} build`);\n} else {\n  const database = new Pool({ connectionString: process.env.DATABASE_URL });\n  await migrate(database);\n  await database.end();\n}\n"
        },
        {
          "path": "scripts/filelayer-jobs.ts",
          "code": "// Run on a schedule (a cron job), once an hour: node scripts/filelayer-jobs.ts\nimport { fl } from \"../src/filelayer\";\n\nconst { purged, expired, orphans } = await fl.jobs.run();\nconsole.log(JSON.stringify({ purged, expired, orphans }));\n"
        }
      ]
    }
  }
};
