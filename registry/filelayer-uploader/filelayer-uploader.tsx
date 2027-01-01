"use client";

// Uploads with Filelayer's mounted handler, which starts and completes each upload: the bytes go
// straight to the bucket when your store signs URLs, and through the handler otherwise. The server
// decides who is uploading and into which workspace (resolveActor); nothing in
// this component names a user or a workspace.
//
// One upload at a time: while one is out, a second file is not sent, even
// from the file input, which stays reachable by keyboard while the button is
// disabled. Unmounting (going to another page of the app) aborts the upload
// in flight, and a late answer reports nothing (onUploaded). It is aborted on
// the server too once the server has answered the request that starts it;
// before that it is stopped only in the browser and may stay open until it
// expires. Closing or reloading the tab runs no cleanup: that upload stays
// open until it expires and Filelayer's background jobs remove it.
// There is no Cancel button: a failed upload is not resumed, it starts again.
import * as React from "react";
import { createClient, type Client, type UploadTask } from "filelayer/client";
import { Button } from "@/components/ui/button";

type Uploaded = { id: string; name: string };

export function FilelayerUploader({
  access,
  baseUrl,
  client,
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
  /** A client from createClient(). Default: one on baseUrl. */
  client?: Client;
  label?: string;
  onUploaded?: (file: Uploaded) => void;
}) {
  const files = React.useMemo(() => client ?? createClient(baseUrl ? { baseUrl } : {}), [client, baseUrl]);
  const input = React.useRef<HTMLInputElement>(null);
  const [status, setStatus] = React.useState<{ state: "idle" | "uploading" | "done" | "error"; text?: string }>({ state: "idle" });
  // Read synchronously, so a second file picked before the button disables is not sent.
  const busy = React.useRef(false);
  const mounted = React.useRef(true);
  // The upload in flight, aborted if the uploader goes away before it finishes.
  const task = React.useRef<UploadTask | null>(null);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void task.current?.abort().catch(() => {});
    };
  }, []);

  async function upload(file: File) {
    if (busy.current) return;
    busy.current = true;
    setStatus({ state: "uploading", text: `Uploading ${file.name}` });
    try {
      task.current = files.upload(file, access ? { access } : {});
      const uploaded: Uploaded = await task.current;
      if (!mounted.current) return;
      setStatus({ state: "done", text: `Uploaded ${uploaded.name}` });
      onUploaded?.(uploaded);
    } catch (error) {
      // Filelayer errors carry a stable code; explain_error and the error
      // reference say what each one means and how to fix it.
      const code = (error as { code?: string }).code ?? "internal";
      setStatus({ state: "error", text: `Upload failed: ${code}` });
    } finally {
      busy.current = false;
      task.current = null;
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
