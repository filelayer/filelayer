// Generated from spec/filelayer.yaml (sha256 1f98be704a5b2db8). Do not edit: change the spec and run npm run generate.

export const PACKAGE = "filelayer";

export const EXAMPLES: Record<string, Record<string, Record<string, Array<{ path: string; code: string }>>>> = {
  "setup": {
    "next": {
      "clerk": [
        {
          "path": "(shell)",
          "code": "npm i filelayer\nnpx filelayer init --apply\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { auth } from \"@clerk/nextjs/server\";\n\n// Clerk's organization roles, mapped to Filelayer's four.\nconst ROLES: Record<string, \"member\" | \"admin\"> = { \"org:admin\": \"admin\", \"org:member\": \"member\" };\n\nexport const fl = filelayer({\n  resolveActor: async () => {\n    const { userId, orgId, orgRole } = await auth();\n    if (!userId || !orgId) return null;\n    return { user: userId, workspace: orgId, role: (orgRole && ROLES[orgRole]) || \"viewer\" };\n  },\n});\n"
        },
        {
          "path": "app/api/filelayer/[...path]/route.ts",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport const { GET, POST, PUT, DELETE } = fl.handlers.next;\n"
        }
      ],
      "authjs": [
        {
          "path": "(shell)",
          "code": "npm i filelayer\nnpx filelayer init --apply\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { auth } from \"@/auth\";\nimport { currentWorkspace } from \"@/lib/workspaces\";\n\nexport const fl = filelayer({\n  resolveActor: async () => {\n    const session = await auth();\n    const userId = session?.user?.id;\n    if (!userId) return null;\n    // Your app's own record of the workspace this user is working in, and their role in it.\n    const workspace = await currentWorkspace(userId);\n    return workspace && { user: userId, workspace: workspace.id, role: workspace.role };\n  },\n});\n"
        },
        {
          "path": "app/api/filelayer/[...path]/route.ts",
          "code": "import { fl } from \"@/lib/filelayer\";\n\nexport const { GET, POST, PUT, DELETE } = fl.handlers.next;\n"
        }
      ],
      "custom": [
        {
          "path": "(shell)",
          "code": "npm i filelayer\nnpx filelayer init --apply\n"
        },
        {
          "path": "lib/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { getSession } from \"@/lib/session\";\n\nexport const fl = filelayer({\n  resolveActor: async (request: Request) => {\n    const session = await getSession(request);\n    return session && { user: session.userId, workspace: session.workspaceId, role: session.role };\n  },\n});\n"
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
          "code": "npm i filelayer\nnpx filelayer init --apply\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { getAuth } from \"@clerk/express\";\nimport type { Request } from \"express\";\n\nconst ROLES: Record<string, \"member\" | \"admin\"> = { \"org:admin\": \"admin\", \"org:member\": \"member\" };\n\nexport const fl = filelayer({\n  resolveActor: (req: Request) => {\n    const { userId, orgId, orgRole } = getAuth(req);\n    if (!userId || !orgId) return null;\n    return { user: userId, workspace: orgId, role: (orgRole && ROLES[orgRole]) || \"viewer\" };\n  },\n});\n"
        },
        {
          "path": "src/app.ts",
          "code": "import express from \"express\";\nimport { clerkMiddleware } from \"@clerk/express\";\nimport { fl } from \"./filelayer\";\n\nexport const app = express();\napp.use(clerkMiddleware());\n// Before any body parser: the handler reads its own requests.\napp.use(fl.options.mount, fl.handlers.express);\napp.use(express.json());\n"
        }
      ],
      "authjs": [
        {
          "path": "(shell)",
          "code": "npm i filelayer\nnpx filelayer init --apply\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport { getSession } from \"@auth/express\";\nimport type { Request } from \"express\";\nimport { authConfig } from \"./auth\";\nimport { currentWorkspace } from \"./workspaces\";\n\nexport const fl = filelayer({\n  resolveActor: async (req: Request) => {\n    const session = await getSession(req, authConfig);\n    const userId = session?.user?.id;\n    if (!userId) return null;\n    // Your app's own record of the workspace this user is working in, and their role in it.\n    const workspace = await currentWorkspace(userId);\n    return workspace && { user: userId, workspace: workspace.id, role: workspace.role };\n  },\n});\n"
        },
        {
          "path": "src/app.ts",
          "code": "import express from \"express\";\nimport { fl } from \"./filelayer\";\n\nexport const app = express();\n// Before any body parser: the handler reads its own requests.\napp.use(fl.options.mount, fl.handlers.express);\napp.use(express.json());\n"
        }
      ],
      "custom": [
        {
          "path": "(shell)",
          "code": "npm i filelayer\nnpx filelayer init --apply\n"
        },
        {
          "path": "src/filelayer.ts",
          "code": "import { filelayer } from \"filelayer\";\nimport type { Request } from \"express\";\nimport { getSession } from \"./session\";\n\nexport const fl = filelayer({\n  resolveActor: async (req: Request) => {\n    const session = await getSession(req);\n    return session && { user: session.userId, workspace: session.workspaceId, role: session.role };\n  },\n});\n"
        },
        {
          "path": "src/app.ts",
          "code": "import express from \"express\";\nimport { fl } from \"./filelayer\";\n\nexport const app = express();\n// Before any body parser: the handler reads its own requests.\napp.use(fl.options.mount, fl.handlers.express);\napp.use(express.json());\n"
        }
      ]
    }
  },
  "upload": {
    "next": {
      "clerk": [
        {
          "path": "components/upload-button.tsx",
          "code": "\"use client\";\nimport { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport function UploadButton({ onUploaded }: { onUploaded?: (id: string) => void }) {\n  return (\n    <input\n      type=\"file\"\n      onChange={async (event) => {\n        const file = event.target.files?.[0];\n        if (!file) return;\n        const uploaded = await files.upload(file);\n        onUploaded?.(uploaded.id);\n      }}\n    />\n  );\n}\n"
        }
      ],
      "authjs": [
        {
          "path": "components/upload-button.tsx",
          "code": "\"use client\";\nimport { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport function UploadButton({ onUploaded }: { onUploaded?: (id: string) => void }) {\n  return (\n    <input\n      type=\"file\"\n      onChange={async (event) => {\n        const file = event.target.files?.[0];\n        if (!file) return;\n        const uploaded = await files.upload(file);\n        onUploaded?.(uploaded.id);\n      }}\n    />\n  );\n}\n"
        }
      ],
      "custom": [
        {
          "path": "components/upload-button.tsx",
          "code": "\"use client\";\nimport { createClient } from \"filelayer/client\";\n\nconst files = createClient();\n\nexport function UploadButton({ onUploaded }: { onUploaded?: (id: string) => void }) {\n  return (\n    <input\n      type=\"file\"\n      onChange={async (event) => {\n        const file = event.target.files?.[0];\n        if (!file) return;\n        const uploaded = await files.upload(file);\n        onUploaded?.(uploaded.id);\n      }}\n    />\n  );\n}\n"
        }
      ]
    },
    "express": {
      "clerk": [
        {
          "path": "public/upload.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\nconst input = document.querySelector<HTMLInputElement>(\"#file\")!;\n\ninput.addEventListener(\"change\", async () => {\n  const file = input.files?.[0];\n  if (!file) return;\n  const uploaded = await files.upload(file);\n  console.log(\"uploaded\", uploaded.id);\n});\n"
        }
      ],
      "authjs": [
        {
          "path": "public/upload.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\nconst input = document.querySelector<HTMLInputElement>(\"#file\")!;\n\ninput.addEventListener(\"change\", async () => {\n  const file = input.files?.[0];\n  if (!file) return;\n  const uploaded = await files.upload(file);\n  console.log(\"uploaded\", uploaded.id);\n});\n"
        }
      ],
      "custom": [
        {
          "path": "public/upload.ts",
          "code": "import { createClient } from \"filelayer/client\";\n\nconst files = createClient();\nconst input = document.querySelector<HTMLInputElement>(\"#file\")!;\n\ninput.addEventListener(\"change\", async () => {\n  const file = input.files?.[0];\n  if (!file) return;\n  const uploaded = await files.upload(file);\n  console.log(\"uploaded\", uploaded.id);\n});\n"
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
  }
};
