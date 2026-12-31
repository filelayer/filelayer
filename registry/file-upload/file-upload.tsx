"use client"

// Upload several files as the signed-in user, into their workspace, through
// the handler your app mounts (the bytes go straight to the bucket when your
// store signs URLs, and through the handler otherwise): pick or drop files, see each
// one's progress, cancel one, and retry one that failed from where it stopped
// (files.resume sends only what the storage does not hold yet). Built on
// filelayer/client; the server decides who is uploading and where.
//
// Two of anything at once:
// - the same file added again while it is still in the list is not added twice,
//   and one added again after a cancel is a new upload that the old one's late
//   answers do not reach;
// - at most `concurrency` uploads start at a time, the rest wait their turn (a
//   cancelled one frees its place at once, while its abort may still be on the wire);
// - a retry clicked twice resumes once;
// - a cancel that arrives after the upload finished changes nothing, and an
//   upload that finishes after its cancel was clicked stays cancelled;
// - unmounting (going to another page of the app) aborts what is still sending,
//   and starts nothing more of the queue. Closing or reloading the tab runs no
//   cleanup: those uploads stay open until they expire.
//
// Cancel on a file that already failed marks it cancelled and does not abort
// its upload on the server: that upload is removed when it expires, by the next
// run of Filelayer's background jobs.

import * as React from "react"
import { createClient, FilelayerError, type Client, type FileObject, type UploadTask } from "filelayer/client"

import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"

type State = "waiting" | "sending" | "done" | "failed" | "cancelled"

interface Item {
  /** This attempt at this file: a file cancelled and added again is a new item, and the old upload's answers do not reach it. */
  id: number
  /** The file, to find it added twice. */
  key: string
  file: File
  state: State
  sent: number
  error?: string
  uploadId?: string
}

export interface FileUploadProps {
  /** Default: the project's defaultAccess setting, private unless changed. "public" needs allowPublic. */
  access?: "private" | "workspace" | "public"
  /** Default: createClient() on this page's origin. */
  client?: Client
  /** Files sending at the same time. Default 3. */
  concurrency?: number
  /** The accept attribute of the file input, such as "image/*". The server's own limits still apply. */
  accept?: string
  onUploaded?: (file: FileObject) => void
}

function message(err: unknown): string {
  if (err instanceof FilelayerError) return err.message
  return "The upload failed. Retry to continue from where it stopped."
}

const keyOf = (f: File) => `${f.name}\u0000${f.size}\u0000${f.lastModified}`

function size(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export function FileUpload({ access, client, concurrency = 3, accept, onUploaded }: FileUploadProps) {
  const fl = React.useMemo(() => client ?? createClient(), [client])
  const [items, setItems] = React.useState<Item[]>([])
  const [over, setOver] = React.useState(false)
  // The list as of now, read synchronously: a second drop in the same tick, a
  // click racing an answer, and the queue all decide on it, not on a render.
  const list = React.useRef<Item[]>([])
  const tasks = React.useRef(new Map<number, UploadTask>())
  const nextId = React.useRef(1)
  // False once the component is gone: the queue starts nothing for a page the user has left.
  const mounted = React.useRef(true)
  const input = React.useRef<HTMLInputElement>(null)

  const update = React.useCallback((id: number, change: Partial<Item>, onlyIf?: State[]) => {
    const now = list.current.find((i) => i.id === id)
    if (!now || (onlyIf && !onlyIf.includes(now.state))) return false
    list.current = list.current.map((i) => (i.id === id ? { ...i, ...change } : i))
    setItems(list.current)
    return true
  }, [])

  const pump = React.useCallback(() => {
    if (!mounted.current) return
    let sending = list.current.filter((i) => i.state === "sending").length
    for (const item of list.current) {
      if (sending >= concurrency) break
      if (item.state !== "waiting") continue
      sending++
      update(item.id, { state: "sending", error: undefined })
      const onProgress = (sent: number) => update(item.id, { sent })
      const task = item.uploadId
        ? fl.resume(item.uploadId, item.file, { onProgress })
        : fl.upload(item.file, { ...(access ? { access } : {}), onProgress })
      tasks.current.set(item.id, task)
      task.uploadId.then((uploadId) => update(item.id, { uploadId }), () => {})
      task.then(
        (file) => {
          if (update(item.id, { state: "done", sent: item.file.size }, ["sending"])) onUploaded?.(file)
        },
        (err) => update(item.id, { state: "failed", error: message(err) }, ["sending"]),
      ).finally(() => {
        tasks.current.delete(item.id)
        pump()
      })
    }
  }, [fl, access, concurrency, onUploaded, update])

  function add(files: FileList | File[] | null) {
    if (!files) return
    const known = new Set(list.current.filter((i) => i.state !== "done" && i.state !== "cancelled").map((i) => i.key))
    const fresh: Item[] = []
    for (const file of Array.from(files)) {
      const key = keyOf(file)
      if (known.has(key)) continue
      known.add(key)
      fresh.push({ id: nextId.current++, key, file, state: "waiting", sent: 0 })
    }
    if (fresh.length === 0) return
    const keys = new Set(fresh.map((i) => i.key))
    list.current = [...list.current.filter((i) => !keys.has(i.key)), ...fresh]
    setItems(list.current)
    pump()
  }

  function cancel(id: number) {
    const was = list.current.find((i) => i.id === id)?.state
    if (!update(id, { state: "cancelled" }, ["waiting", "sending", "failed"])) return
    if (was === "sending") void tasks.current.get(id)?.abort().catch(() => {})
    pump()
  }

  function retry(id: number) {
    if (update(id, { state: "waiting", error: undefined }, ["failed"])) pump()
  }

  React.useEffect(() => {
    mounted.current = true
    const running = tasks.current
    return () => {
      mounted.current = false
      for (const task of running.values()) void task.abort().catch(() => {})
    }
  }, [])

  return (
    <div className="grid gap-3">
      <div
        className={`grid place-items-center gap-2 rounded-md border border-dashed p-6 text-sm ${over ? "bg-muted" : ""}`}
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          add(e.dataTransfer.files)
        }}
      >
        <p className="text-muted-foreground">Drop files here, or</p>
        <input
          ref={input}
          type="file"
          multiple
          accept={accept}
          className="sr-only"
          aria-label="Choose files to upload"
          onChange={(e) => {
            add(e.target.files)
            e.target.value = ""
          }}
        />
        <Button type="button" variant="outline" onClick={() => input.current?.click()}>
          Choose files
        </Button>
      </div>

      {items.length > 0 ? (
        <ul className="grid gap-2 text-sm">
          {items.map((i) => (
            <li key={i.id} className="grid gap-1 rounded-md border px-3 py-2" data-state={i.state}>
              <div className="flex items-center justify-between gap-3">
                <span className="truncate">{i.file.name}</span>
                <span className="text-muted-foreground whitespace-nowrap">
                  {i.state === "waiting" && "Waiting"}
                  {i.state === "sending" && `${size(i.sent)} of ${size(i.file.size)}`}
                  {i.state === "done" && "Uploaded"}
                  {i.state === "failed" && "Failed"}
                  {i.state === "cancelled" && "Cancelled"}
                </span>
              </div>
              {i.state === "sending" ? <Progress value={i.file.size ? (i.sent / i.file.size) * 100 : 0} /> : null}
              {i.error ? (
                <p role="alert" className="text-destructive">
                  {i.error}
                </p>
              ) : null}
              <div className="flex gap-2">
                {i.state === "failed" ? (
                  <Button type="button" size="sm" variant="outline" onClick={() => retry(i.id)}>
                    Retry
                  </Button>
                ) : null}
                {i.state === "waiting" || i.state === "sending" || i.state === "failed" ? (
                  <Button type="button" size="sm" variant="ghost" onClick={() => cancel(i.id)}>
                    Cancel
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
