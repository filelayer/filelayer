"use client";

// Uploads with Filelayer's mounted handler, which starts and completes each upload: the bytes go
// straight to the bucket when your store signs URLs, and through the handler otherwise. The server
// decides who is uploading and into which workspace (resolveActor); nothing in
// this component names a user or a workspace.
import * as React from "react";
import { createClient } from "@filelayer/core/client";
import { Button } from "@/components/ui/button";

type Uploaded = { id: string; name: string };

export function FilelayerUploader({
  access,
  baseUrl,
  label = "Upload a file",
  onUploaded,
}: {
  /**
   * Default: the project's defaultAccess setting, which is private unless
   * changed. "public" needs allowPublic in the project's settings; without it
   * the upload is refused with public_access_disabled.
   */
  access?: "private" | "workspace" | "public";
  /** Where the handler is mounted. Default /api/filelayer. */
  baseUrl?: string;
  label?: string;
  onUploaded?: (file: Uploaded) => void;
}) {
  const files = React.useMemo(() => createClient(baseUrl ? { baseUrl } : {}), [baseUrl]);
  const input = React.useRef<HTMLInputElement>(null);
  const [status, setStatus] = React.useState<{ state: "idle" | "uploading" | "done" | "error"; text?: string }>({ state: "idle" });

  async function upload(file: File) {
    setStatus({ state: "uploading", text: `Uploading ${file.name}` });
    try {
      const uploaded: Uploaded = await files.upload(file, access ? { access } : {});
      setStatus({ state: "done", text: `Uploaded ${uploaded.name}` });
      onUploaded?.(uploaded);
    } catch (error) {
      // Filelayer errors carry a stable code; explain_error and the error
      // reference say what each one means and how to fix it.
      const code = (error as { code?: string }).code ?? "internal";
      setStatus({ state: "error", text: `Upload failed: ${code}` });
    } finally {
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div>
      <input
        ref={input}
        type="file"
        className="sr-only"
        aria-label={label}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void upload(file);
        }}
      />
      <Button type="button" disabled={status.state === "uploading"} onClick={() => input.current?.click()}>
        {label}
      </Button>
      <p role="status" aria-live="polite">{status.text}</p>
    </div>
  );
}
