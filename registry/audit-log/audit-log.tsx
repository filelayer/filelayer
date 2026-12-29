"use client"

// The workspace's audit trail, newest first: who did what to which file, and
// what was refused. For admins and owners; anyone else gets forbidden from
// the server, and this shows that. Built on filelayer/client.audit.list.
// Reading the trail is itself an event in it (audit.list).
//
// Two at once: "Load more" asks for one page at a time, and a page that comes
// back after the filters changed belongs to the old filters, so it is dropped
// rather than appended to the new list.

import * as React from "react"
import { createClient, FilelayerError, type AuditEvent, type Client } from "filelayer/client"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

export interface AuditLogProps {
  /** Only events about this file. */
  fileId?: string
  /** Default 50. */
  pageSize?: number
  /** Default: createClient() on this page's origin. */
  client?: Client
  /** How to show a user id. Default: the id itself. */
  renderUser?: (userId: string) => React.ReactNode
  /** How to show a file id. Default: the id itself. */
  renderFile?: (fileId: string) => React.ReactNode
}

type Decision = "" | "allow" | "deny"

function message(err: unknown): string {
  if (err instanceof FilelayerError) {
    if (err.code === "forbidden") return "Only admins and owners can read the audit trail."
    return err.message
  }
  return "Something went wrong. Try again."
}

/** Who did it, for an event no signed-in user made (actor null). */
function nobody(action: AuditEvent["action"]): string {
  switch (action) {
    case "link.download":
      return "Someone with a link"
    // Called by the app's own server (trash.empty), not by a user.
    case "trash.empty":
      return "Your app's server, emptying the trash"
    // Written by jobs.run.
    case "file.purge":
    case "upload.expire":
      return "Scheduled cleanup"
    default:
      return "No signed-in user"
  }
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })
}

export function AuditLog({ fileId, pageSize = 50, client, renderUser, renderFile }: AuditLogProps) {
  const fl = React.useMemo(() => client ?? createClient(), [client])
  const [decision, setDecision] = React.useState<Decision>("")
  const [user, setUser] = React.useState("")
  const [query, setQuery] = React.useState<{ decision: Decision; user: string }>({ decision: "", user: "" })
  const [events, setEvents] = React.useState<AuditEvent[]>([])
  const [cursor, setCursor] = React.useState<string | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  // The list's current query; a page asked for under an older one is dropped.
  const generation = React.useRef(0)
  // One "Load more" at a time, read synchronously so a double click asks once.
  const more = React.useRef(false)

  const page = React.useCallback(
    async (after: string | null) => {
      if (after && more.current) return
      if (after) more.current = true
      else {
        // New filters: nothing of the old list or its cursor stays, even if the new first page fails.
        generation.current++
        setEvents([])
        setCursor(null)
      }
      const mine = generation.current
      setLoading(true)
      setError(null)
      try {
        const res = await fl.audit.list({
          limit: pageSize,
          ...(after ? { cursor: after } : {}),
          ...(fileId ? { fileId } : {}),
          ...(query.decision ? { decision: query.decision } : {}),
          ...(query.user.trim() ? { user: query.user.trim() } : {}),
        })
        if (mine !== generation.current) return
        setEvents((prev) => (after ? [...prev, ...res.events] : res.events))
        setCursor(res.nextCursor)
      } catch (err) {
        if (mine === generation.current) setError(message(err))
      } finally {
        if (after) more.current = false
        if (mine === generation.current) setLoading(false)
      }
    },
    [fl, fileId, pageSize, query],
  )

  React.useEffect(() => {
    void page(null)
  }, [page])

  function apply(e: React.FormEvent) {
    e.preventDefault()
    setQuery({ decision, user })
  }

  function who(ev: AuditEvent): React.ReactNode {
    if (ev.external) return <span className="text-muted-foreground">Someone in another workspace</span>
    if (ev.actor === null) return <span className="text-muted-foreground">{nobody(ev.action)}</span>
    return renderUser ? renderUser(ev.actor) : ev.actor
  }

  function what(ev: AuditEvent): React.ReactNode {
    // private is also true for a file purged since, whatever its access was.
    if (ev.private) return <span className="text-muted-foreground">Not shown: a private file, or one purged since</span>
    if (ev.fileId) return renderFile ? renderFile(ev.fileId) : ev.fileId
    return <span className="text-muted-foreground">-</span>
  }

  return (
    <div className="grid gap-4">
      <form onSubmit={apply} className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="fl-audit-decision">Decision</Label>
          <select
            id="fl-audit-decision"
            value={decision}
            onChange={(e) => setDecision(e.target.value as Decision)}
            className="border-input bg-background h-9 rounded-md border px-3 text-sm"
          >
            <option value="">All</option>
            <option value="allow">Allowed</option>
            <option value="deny">Refused</option>
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="fl-audit-user">User id</Label>
          <Input id="fl-audit-user" value={user} onChange={(e) => setUser(e.target.value)} placeholder="Any user" />
        </div>
        <Button type="submit" variant="outline">
          Filter
        </Button>
      </form>

      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>When</TableHead>
            <TableHead>Action</TableHead>
            <TableHead>Result</TableHead>
            <TableHead>Who</TableHead>
            <TableHead>File</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {events.map((ev) => (
            <TableRow key={ev.id}>
              <TableCell className="whitespace-nowrap">{when(ev.at)}</TableCell>
              <TableCell>
                <code>{ev.action}</code>
              </TableCell>
              <TableCell>
                {ev.decision === "allow" ? "Allowed" : "Refused"}
                {ev.reason ? <span className="text-muted-foreground"> ({ev.reason})</span> : null}
              </TableCell>
              <TableCell>{who(ev)}</TableCell>
              <TableCell>{what(ev)}</TableCell>
            </TableRow>
          ))}
          {!loading && events.length === 0 && !error ? (
            <TableRow>
              <TableCell colSpan={5} className="text-muted-foreground">
                No events.
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>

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
