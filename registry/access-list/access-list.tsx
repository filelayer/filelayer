"use client"

// The workspace's files, with who can read each one, and the control to change
// it. It says who CAN read a file, not who opened it: that is the audit log
// (audit-log in this registry). Built on filelayer/client: files.list,
// files.setAccess and files.get, as the signed-in user; the server decides
// which files they see and which changes they may make (the uploader, and
// admins and owners for files they can see), and this shows its refusals.
//
// It does not know the project's settings (adminPrivateAccess, allowPublic),
// so its texts hold for any of them, and a change to public that the project
// does not allow is refused by the server and shown, not prevented here.
//
// Two at once:
// - one request per file at a time: while a change (or the read that follows
//   a failed one) is out, that file's control is disabled and a second change
//   is not sent, so two changes never race on the server;
// - a change refused with a clear answer (a 4xx with its code) goes back to
//   the value before; one that failed otherwise (network, timeout, 5xx,
//   abort) may have been applied, so the file is read again with files.get,
//   and if that fails too the row says Unknown, never the old value;
// - each file keeps the newest version it has seen, by updatedAt, from
//   whichever answer brought it, not the answer that arrived last; on a tie,
//   a change's answer or a files.get wins over a list page;
// - new filters start a new list: nothing of the old list or its cursor
//   stays, a page asked for under the old filters is dropped, and a change
//   whose file is not in the new list is kept for it, not shown elsewhere;
// - after unmounting, nothing more is set or reported.
//
// Not handled: two tabs, or two people, changing the same file. Each row
// shows what the server answered to its own last request, and updatedAt
// comes from the start of the server's transaction, so between two clients
// it does not order changes reliably. Reload, or coming back to the tab,
// reads the list again.

import * as React from "react"
import { createClient, FilelayerError, type Access, type Client, type FileObject } from "filelayer/client"

import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

export interface AccessListProps {
  /** Default 50, at most 200. */
  pageSize?: number
  /** The signed-in user's id: shows an "Only mine" filter (files.list uploadedBy). */
  me?: string
  /** Default: createClient() on this page's origin. */
  client?: Client
  /** How to show a user id. Default: the id itself. */
  renderUser?: (userId: string) => React.ReactNode
  /** Called with the file as the server answered, after a change it applied. */
  onChange?: (file: FileObject) => void
}

const ACCESS: { value: Access; label: string }[] = [
  { value: "private", label: "Private" },
  { value: "workspace", label: "Workspace" },
  { value: "public", label: "Public" },
]

interface RowState {
  /** A request for this file is out. */
  busy?: boolean
  /** Asking before a change to private, which closes the file's share links. */
  confirming?: boolean
  /** The last change failed and the read after it failed too. */
  unknown?: boolean
  error?: string
  note?: string
}

/** A refusal: the server answered with a code, and did nothing. */
function refused(err: unknown): err is FilelayerError {
  return err instanceof FilelayerError && err.status !== null && err.status >= 400 && err.status < 500
}

function message(err: FilelayerError): string {
  switch (err.code) {
    case "forbidden":
      return "You can't change who can read this file."
    case "public_access_disabled":
      return "This project does not allow public files."
    case "not_found":
      return "This file is gone, or you can no longer see it."
    default:
      return err.message
  }
}

function size(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ["KiB", "MiB", "GiB", "TiB"]
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
}

/** Whether `next` replaces `have`: newer by updatedAt, or as new and from a change or a read of the file. */
function newer(have: FileObject | undefined, next: FileObject, authoritative: boolean): boolean {
  if (!have) return true
  const a = Date.parse(have.updatedAt)
  const b = Date.parse(next.updatedAt)
  return b > a || (b === a && authoritative)
}

export function AccessList({ pageSize = 50, me, client, renderUser, onChange }: AccessListProps) {
  const fl = React.useMemo(() => client ?? createClient(), [client])
  const [mineOnly, setMineOnly] = React.useState(false)
  const [order, setOrder] = React.useState<string[]>([])
  const [files, setFiles] = React.useState<Record<string, FileObject>>({})
  const [rows, setRows] = React.useState<Record<string, RowState>>({})
  const [cursor, setCursor] = React.useState<string | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  // The newest version of each file seen from any answer, read synchronously when a page arrives.
  const known = React.useRef(new Map<string, FileObject>())
  // Files with a request out, read synchronously so a second change is not sent.
  const busy = React.useRef(new Set<string>())
  // The list's current filters; a page asked for under older ones is dropped.
  const generation = React.useRef(0)
  // One "Load more" at a time.
  const more = React.useRef(false)
  const mounted = React.useRef(true)

  React.useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const row = React.useCallback((id: string, patch: RowState | null) => {
    if (!mounted.current) return
    setRows((prev) => ({ ...prev, [id]: patch === null ? {} : { ...prev[id], ...patch } }))
  }, [])

  /** Keep `file` if it is newer than what this list has seen of it. */
  const keep = React.useCallback((file: FileObject, authoritative: boolean): FileObject => {
    const have = known.current.get(file.id)
    if (!newer(have, file, authoritative)) return have!
    known.current.set(file.id, file)
    if (mounted.current) setFiles((prev) => (prev[file.id] ? { ...prev, [file.id]: file } : prev))
    return file
  }, [])

  const page = React.useCallback(
    async (after: string | null) => {
      if (after && more.current) return
      if (after) more.current = true
      else {
        // New filters: nothing of the old list or its cursor stays, even if the new first page fails.
        generation.current++
        setOrder([])
        setFiles({})
        setCursor(null)
      }
      const mine = generation.current
      setLoading(true)
      setError(null)
      try {
        const res = await fl.list({
          limit: Math.min(pageSize, 200),
          ...(after ? { cursor: after } : {}),
          ...(mineOnly && me ? { uploadedBy: me } : {}),
        })
        if (!mounted.current || mine !== generation.current) return
        const got = res.files.map((f) => keep(f, false))
        setFiles((prev) => {
          const next = { ...prev }
          for (const f of got) next[f.id] = f
          return next
        })
        setOrder((prev) => {
          const ids = got.map((f) => f.id).filter((id) => !prev.includes(id))
          return after ? [...prev, ...ids] : ids
        })
        // A short page is not the end: with fileAccess a page can be short or empty. The end is a null cursor.
        setCursor(res.nextCursor)
      } catch (err) {
        if (mounted.current && mine === generation.current) setError(err instanceof FilelayerError ? err.message : "Something went wrong. Try again.")
      } finally {
        if (after) more.current = false
        if (mounted.current && mine === generation.current) setLoading(false)
      }
    },
    [fl, pageSize, mineOnly, me, keep],
  )

  React.useEffect(() => {
    void page(null)
  }, [page])

  // Coming back to the tab reads the list again: what another tab or person changed shows up.
  React.useEffect(() => {
    const back = () => {
      if (document.visibilityState === "visible") void page(null)
    }
    document.addEventListener("visibilitychange", back)
    return () => document.removeEventListener("visibilitychange", back)
  }, [page])

  async function read(id: string) {
    if (busy.current.has(id)) return
    busy.current.add(id)
    row(id, { busy: true, error: undefined })
    try {
      await reread(id)
    } finally {
      busy.current.delete(id)
      row(id, { busy: false })
    }
  }

  /** Read the file again after a change that may or may not have been applied. Holds the file's place in `busy`. */
  async function reread(id: string) {
    try {
      const file = await fl.get(id)
      keep(file, true)
      row(id, { unknown: false, note: "The change could not be confirmed. This is what the server says now." })
    } catch {
      row(id, { unknown: true, note: undefined })
    }
  }

  async function change(file: FileObject, to: Access) {
    const id = file.id
    if (busy.current.has(id)) return
    if (to === file.access) return
    busy.current.add(id)
    row(id, { busy: true, confirming: false, error: undefined, note: undefined })
    try {
      const done = await fl.setAccess(id, to)
      const kept = keep(done, true)
      if (!mounted.current) return
      row(id, typeof done.openLinks === "number" && to === "private" ? { note: `Share links still open: ${done.openLinks}.` } : {})
      onChange?.(kept)
    } catch (err) {
      if (refused(err)) row(id, { error: message(err) })
      else await reread(id)
    } finally {
      busy.current.delete(id)
      row(id, { busy: false })
    }
  }

  function pick(file: FileObject, to: Access) {
    if (to === file.access) return
    // Making a file private closes its share links: ask first.
    if (to === "private") row(file.id, { confirming: true, error: undefined, note: undefined })
    else void change(file, to)
  }

  return (
    <div className="grid gap-4">
      <p className="text-muted-foreground text-sm">
        Who can read each file. To see who opened a file, use the audit log.
      </p>

      <div className="flex flex-wrap items-center gap-3">
        {me ? (
          <div className="flex items-center gap-2">
            <input id="fl-access-mine" type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} />
            <Label htmlFor="fl-access-mine">Only mine</Label>
          </div>
        ) : null}
        <Button type="button" variant="outline" disabled={loading} onClick={() => page(null)}>
          Reload
        </Button>
      </div>

      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>File</TableHead>
            <TableHead>Size</TableHead>
            <TableHead>Uploaded by</TableHead>
            <TableHead>Uploaded</TableHead>
            <TableHead>Who can read it</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {order.map((id) => {
            const file = files[id]
            if (!file) return null
            const r = rows[id] ?? {}
            return (
              <TableRow key={id} data-file={id}>
                <TableCell>{file.name}</TableCell>
                <TableCell className="whitespace-nowrap">{size(file.size)}</TableCell>
                <TableCell>{file.uploadedBy === null ? <span className="text-muted-foreground">-</span> : renderUser ? renderUser(file.uploadedBy) : file.uploadedBy}</TableCell>
                <TableCell className="whitespace-nowrap">{when(file.createdAt)}</TableCell>
                <TableCell>
                  <div className="grid gap-1.5">
                    {r.unknown ? (
                      <div className="flex items-center gap-2">
                        <span>Unknown</span>
                        <Button type="button" variant="outline" size="sm" disabled={r.busy} onClick={() => read(id)}>
                          Read again
                        </Button>
                      </div>
                    ) : (
                      <select
                        aria-label={`Who can read ${file.name}`}
                        value={file.access}
                        disabled={r.busy || r.confirming}
                        onChange={(e) => pick(file, e.target.value as Access)}
                        className="border-input bg-background h-9 rounded-md border px-3 text-sm"
                      >
                        {ACCESS.map((a) => (
                          <option key={a.value} value={a.value}>
                            {a.label}
                          </option>
                        ))}
                      </select>
                    )}
                    {r.confirming ? (
                      <div className="grid gap-2 text-sm">
                        <p>
                          Making it private closes the file's share links. A link created after this will open. A
                          download URL already issued keeps working until it expires.
                        </p>
                        <div className="flex gap-2">
                          <Button type="button" size="sm" onClick={() => change(file, "private")}>
                            Make private
                          </Button>
                          <Button type="button" variant="outline" size="sm" onClick={() => row(id, { confirming: false })}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : null}
                    {r.error ? (
                      <p role="alert" className="text-destructive text-sm">
                        {r.error}
                      </p>
                    ) : null}
                    {r.note ? <p className="text-muted-foreground text-sm">{r.note}</p> : null}
                  </div>
                </TableCell>
              </TableRow>
            )
          })}
          {!loading && order.length === 0 && !error ? (
            <TableRow>
              <TableCell colSpan={5} className="text-muted-foreground">
                No files.
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>

      <p className="text-muted-foreground text-sm">
        Private: the uploader, and admins and owners if the project lets them read private files. Workspace: everyone
        in the workspace. Public: anyone with the file's public URL, which is not a share link and does not expire while the file is public.
      </p>

      {cursor ? (
        <Button type="button" variant="outline" disabled={loading} onClick={() => page(cursor)}>
          {loading ? "Loading..." : "Load more"}
        </Button>
      ) : loading ? (
        <p className="text-muted-foreground text-sm">Loading...</p>
      ) : null}
    </div>
  )
}
