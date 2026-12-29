"use client";

import { useEffect, useRef, useState } from "react";
import { createClient, FilelayerError, type FileObject } from "filelayer/client";

// The browser talks to the handler at /api/filelayer with the Clerk session; it holds no key, and
// the bytes go straight to the bucket, with the signed URLs of the s3() store in lib/filelayer.ts.
const files = createClient();

export function Files() {
  const [list, setList] = useState<FileObject[]>([]);
  const [progress, setProgress] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const refresh = async () => setList((await files.list()).files);
  useEffect(() => { void refresh(); }, []);

  const say = (e: unknown) => setMessage(e instanceof FilelayerError ? `${e.message} ${e.fix}` : String(e));

  async function upload(file: File) {
    setMessage(null);
    try {
      await files.upload(file, {
        access: "workspace",
        onProgress: (sent, total) => setProgress(`${file.name}: ${Math.round((sent / total) * 100)}%`),
      });
      await refresh();
    } catch (e) {
      say(e);
    } finally {
      setProgress(null);
      if (input.current) input.current.value = "";
    }
  }

  async function share(file: FileObject) {
    try {
      const link = await files.share(file.id, { expiresIn: "7d" });
      await navigator.clipboard.writeText(link.url!);
      setMessage(`A link to ${file.name}, valid for 7 days, is on the clipboard.`);
    } catch (e) {
      say(e);
    }
  }

  async function remove(file: FileObject) {
    try {
      await files.delete(file.id);
      await refresh();
    } catch (e) {
      say(e);
    }
  }

  return (
    <section>
      <p>Files here are seen by the members of this organization, and by no one else.</p>
      <input ref={input} type="file" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
      {progress && <p>{progress}</p>}
      {message && <p role="status">{message}</p>}
      <ul style={{ padding: 0, listStyle: "none" }}>
        {list.map((f) => (
          <li key={f.id} style={{ display: "flex", gap: 12, padding: "8px 0", borderBottom: "1px solid #eee" }}>
            <a href={files.contentUrl(f.id)} style={{ flex: 1 }}>{f.name}</a>
            <span>{Math.ceil(f.size / 1024)} KB</span>
            <button onClick={() => share(f)}>Share</button>
            <button onClick={() => remove(f)}>Delete</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
