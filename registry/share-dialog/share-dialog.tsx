"use client"

// Share a file by link: create one with an expiry and a download limit, copy
// its URL (shown once, the server keeps only a hash), see the links that
// exist and revoke any of them. Built on filelayer/client: the calls go to
// the handler your app mounts (default /api/filelayer), which checks the
// signed-in user's role on every one.
//
// Two of anything at once: one action runs at a time (a second click while
// one is in flight does nothing, even in the same tick, before React has
// re-rendered the disabled button), and a list that comes back after a newer
// one was asked for, or after the dialog moved to another file or closed, is
// dropped rather than shown.

import * as React from "react"
import { createClient, FilelayerError, type Client, type Share } from "filelayer/client"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

const EXPIRY = [
  { value: "1h", label: "1 hour" },
  { value: "1d", label: "1 day" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
] as const

export interface ShareDialogProps {
  fileId: string
  /** Shown in the title. */
  fileName?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Default: createClient() on this page's origin. */
  client?: Client
  /** Default "7d". The project's linkLifetimeMax still applies. */
  defaultExpiry?: (typeof EXPIRY)[number]["value"]
}

function message(err: unknown): string {
  if (err instanceof FilelayerError) return err.message
  return "Something went wrong. Try again."
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
}

function state(s: Share): string {
  if (s.revokedAt) return "Revoked"
  if (!s.active) {
    if (s.maxDownloads !== null && s.downloadCount >= s.maxDownloads) return "Used up"
    if (new Date(s.expiresAt).getTime() <= Date.now()) return "Expired"
    return "Inactive"
  }
  return "Active"
}

export function ShareDialog({
  fileId,
  fileName,
  open,
  onOpenChange,
  client,
  defaultExpiry = "7d",
}: ShareDialogProps) {
  const fl = React.useMemo(() => client ?? createClient(), [client])
  const [shares, setShares] = React.useState<Share[] | null>(null)
  const [expiry, setExpiry] = React.useState<string>(defaultExpiry)
  const [limit, setLimit] = React.useState("")
  const [created, setCreated] = React.useState<Share | null>(null)
  const [copied, setCopied] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  // Read synchronously, so a second click in the same tick sees the first.
  const inFlight = React.useRef(false)
  // Bumped on every list request and whenever the file or open state changes:
  // an answer to an older request is not shown.
  const generation = React.useRef(0)
  // The file the dialog shows now, and whether it is open: an action started
  // for another file, or before it closed, does not show its result here.
  const current = React.useRef({ fileId, open })
  current.current = { fileId, open }
  const stillHere = (forFile: string) => current.current.open && current.current.fileId === forFile

  const load = React.useCallback(async () => {
    const mine = ++generation.current
    try {
      const list = await fl.shares(fileId)
      if (mine === generation.current) setShares(list)
    } catch (err) {
      if (mine === generation.current) setError(message(err))
    }
  }, [fl, fileId])

  React.useEffect(() => {
    if (!open) {
      // Closed: nothing of this file stays to be painted on the next open, and a list still on its way is dropped.
      generation.current++
      setCreated(null)
      setCopied(false)
      setError(null)
      setShares(null)
      return
    }
    setCreated(null)
    setCopied(false)
    setError(null)
    setShares(null)
    void load()
  }, [open, load])

  /** Runs one action at a time; returns false, doing nothing, if one is already running. */
  async function exclusive(action: () => Promise<void>): Promise<boolean> {
    if (inFlight.current) return false
    inFlight.current = true
    setBusy(true)
    setError(null)
    const forFile = fileId
    try {
      await action()
    } catch (err) {
      if (stillHere(forFile)) setError(message(err))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
    return true
  }

  async function create(e: React.FormEvent) {
    e.preventDefault()
    const max = limit.trim() === "" ? null : Number(limit)
    if (max !== null && (!Number.isInteger(max) || max < 1)) {
      setError("The download limit is a whole number of at least 1, or empty for no limit.")
      return
    }
    const forFile = fileId
    await exclusive(async () => {
      const share = await fl.share(forFile, { expiresIn: expiry, maxDownloads: max })
      // The link exists either way; its URL is shown only in the dialog it was made from.
      if (!stillHere(forFile)) return
      setCreated(share)
      setCopied(false)
      await load()
    })
  }

  async function revoke(shareId: string) {
    const forFile = fileId
    await exclusive(async () => {
      await fl.unshare(shareId)
      if (!stillHere(forFile)) return
      setCreated((c) => (c?.id === shareId ? null : c))
      await load()
    })
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      setError("Could not copy. Select the link and copy it by hand.")
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{fileName ? `Share ${fileName}` : "Share file"}</DialogTitle>
          <DialogDescription>
            Anyone with the link can download the file without signing in, until it expires,
            reaches its download limit or is revoked.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={create} className="grid gap-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="fl-share-expiry">Expires after</Label>
              <select
                id="fl-share-expiry"
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
                className="border-input bg-background h-9 rounded-md border px-3 text-sm"
              >
                {EXPIRY.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="fl-share-limit">Download limit</Label>
              <Input
                id="fl-share-limit"
                inputMode="numeric"
                placeholder="No limit"
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </div>
          </div>
          <Button type="submit" disabled={busy}>
            Create link
          </Button>
        </form>

        {created?.url ? (
          <div className="grid gap-1.5" role="status">
            <Label htmlFor="fl-share-url">New link. Copy it now: it is not shown again.</Label>
            <div className="flex gap-2">
              <Input id="fl-share-url" readOnly value={created.url} onFocus={(e) => e.currentTarget.select()} />
              <Button type="button" variant="outline" onClick={() => copy(created.url!)}>
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}

        <div className="grid gap-2">
          <h3 className="text-sm font-medium">Links</h3>
          {shares === null ? (
            <p className="text-muted-foreground text-sm">Loading...</p>
          ) : shares.length === 0 ? (
            <p className="text-muted-foreground text-sm">No links yet.</p>
          ) : (
            <ul className="divide-y rounded-md border text-sm">
              {shares.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="grid">
                    <span>
                      {state(s)}, {s.downloadCount}
                      {s.maxDownloads === null ? "" : ` of ${s.maxDownloads}`} downloads
                    </span>
                    <span className="text-muted-foreground">
                      {s.revokedAt ? `Revoked ${when(s.revokedAt)}` : `Expires ${when(s.expiresAt)}`}
                    </span>
                  </div>
                  {s.active ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => revoke(s.id)}
                    >
                      Revoke
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
