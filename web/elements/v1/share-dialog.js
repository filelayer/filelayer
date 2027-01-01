// @ts-check
// <filelayer-share-dialog>: share a file by link: create one with an expiry
// and a download limit, copy its URL (shown once, the server keeps only a
// hash), see the links that exist and revoke any of them. Built on
// filelayer/client: the calls go to the handler your app mounts (default
// /api/filelayer), which checks the signed-in user's role on every one. The
// same component as the registry's React share-dialog, with the same guards
// and the same texts.
//
// Attributes: file-id, file-name (shown in the title), open (present: the
// dialog is open), default-expiry ("1h" | "1d" | "7d" | "30d", default "7d";
// the project's linkLifetimeMax still applies). Property: client. Event:
// filelayer-open-change, detail { open: false }, when the user closes it (the
// element removes its own open attribute).
//
// Two of anything at once: one action runs at a time (a second click while
// one is in flight does nothing, even in the same tick), and a list that comes
// back after a newer one was asked for, or after the dialog moved to another
// file or closed, is dropped rather than shown.
import { FilelayerElement, h, message } from "./base.js"

/** @typedef {import("filelayer/client").Share} Share */

const EXPIRY = [
  { value: "1h", label: "1 hour" },
  { value: "1d", label: "1 day" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
]
const WRONG = "Something went wrong. Try again."

/** @param {string} iso */
function when(iso) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
}

/** @param {Share} s */
function state(s) {
  if (s.revokedAt) return "Revoked"
  if (!s.active) {
    if (s.maxDownloads !== null && s.downloadCount >= s.maxDownloads) return "Used up"
    if (new Date(s.expiresAt).getTime() <= Date.now()) return "Expired"
    return "Inactive"
  }
  return "Active"
}

export class FilelayerShareDialog extends FilelayerElement {
  static observedAttributes = ["open", "file-id", "file-name"]

  /** @type {Share[] | null} */
  shares = null
  /** @type {Share | null} */
  created = null
  copied = false
  busy = false
  /** @type {string | null} */
  error = null
  /** Read synchronously, so a second click in the same tick sees the first. */
  inFlight = false
  /** Bumped on every list request and whenever the file or open state changes: an answer to an older request is not shown. */
  generation = 0
  /** @type {Record<string, HTMLElement>} */
  parts = {}

  get fileId() {
    return this.getAttribute("file-id") ?? ""
  }
  get isOpen() {
    return this.hasAttribute("open")
  }
  /** The file the dialog shows now, and whether it is open: an action started for another file, or before it closed, does not show its result here. @param {string} forFile */
  stillHere(forFile) {
    return this.isOpen && this.fileId === forFile
  }

  start() {
    const expiry = /** @type {HTMLSelectElement} */ (h(
      "select",
      { id: "fl-share-expiry", part: "select" },
      EXPIRY.map((o) => h("option", { value: o.value }, o.label)),
    ))
    expiry.value = this.getAttribute("default-expiry") ?? "7d"
    const limit = /** @type {HTMLInputElement} */ (h("input", { id: "fl-share-limit", part: "input", inputmode: "numeric", placeholder: "No limit" }))
    const submit = /** @type {HTMLButtonElement} */ (h("button", { type: "submit", part: "button" }, "Create link"))
    const form = h(
      "form",
      { onsubmit: (/** @type {Event} */ e) => { e.preventDefault(); void this.create(expiry.value, limit.value) } },
      h("label", { for: "fl-share-expiry" }, "Expires after"),
      expiry,
      h("label", { for: "fl-share-limit" }, "Download limit"),
      limit,
      submit,
    )
    const title = h("h2", { part: "title" })
    const dialog = /** @type {HTMLDialogElement} */ (h(
      "dialog",
      { part: "dialog", "aria-labelledby": "fl-share-title", onclose: () => this.closedByUser() },
      h("button", { type: "button", part: "close", "aria-label": "Close", onclick: () => dialog.close() }, "\u00d7"),
      title,
      h(
        "p",
        { part: "description" },
        "Anyone with the link can download the file without signing in, until it expires, reaches its download limit or is revoked.",
      ),
      form,
      (this.parts.created = h("div")),
      (this.parts.error = h("div")),
      h("div", {}, h("h3", {}, "Links"), (this.parts.list = h("div"))),
    ))
    title.id = "fl-share-title"
    this.parts = { ...this.parts, dialog, title, submit }
    this.root.replaceChildren(dialog)
    this.sync()
  }

  leave() {
    this.generation++
  }

  /** @param {string} name @param {string | null} before @param {string | null} now */
  attributeChangedCallback(name, before, now) {
    if (!this.parts.dialog || before === now) return
    if (name === "file-name") this.render()
    else this.sync()
  }

  /** The open state or the file changed: nothing of the old file stays, and a list still on its way is dropped. */
  sync() {
    const dialog = /** @type {HTMLDialogElement} */ (this.parts.dialog)
    if (!this.isOpen) {
      // Closed: nothing of this file stays to be painted on the next open, and a list still on its way is dropped.
      this.generation++
      this.created = null
      this.copied = false
      this.error = null
      this.shares = null
      if (dialog.open) dialog.close()
      this.render()
      return
    }
    this.created = null
    this.copied = false
    this.error = null
    this.shares = null
    if (!dialog.open && this.isConnected) dialog.showModal()
    this.render()
    void this.load()
  }

  closedByUser() {
    if (!this.isOpen) return
    this.removeAttribute("open")
    this.emit("filelayer-open-change", { open: false })
  }

  async load() {
    const mine = ++this.generation
    const fileId = this.fileId
    try {
      const list = await this.client.shares(fileId)
      if (mine === this.generation) {
        this.shares = list
        this.render()
      }
    } catch (err) {
      if (mine === this.generation) {
        this.error = message(err, WRONG)
        this.render()
      }
    }
  }

  /** Runs one action at a time; returns false, doing nothing, if one is already running. @param {() => Promise<void>} action */
  async exclusive(action) {
    if (this.inFlight) return false
    this.inFlight = true
    this.busy = true
    this.error = null
    this.render()
    const forFile = this.fileId
    try {
      await action()
    } catch (err) {
      if (this.stillHere(forFile)) this.error = message(err, WRONG)
    } finally {
      this.inFlight = false
      this.busy = false
      this.render()
    }
    return true
  }

  /** @param {string} expiry @param {string} limit */
  async create(expiry, limit) {
    const max = limit.trim() === "" ? null : Number(limit)
    if (max !== null && (!Number.isInteger(max) || max < 1)) {
      this.error = "The download limit is a whole number of at least 1, or empty for no limit."
      this.render()
      return
    }
    const forFile = this.fileId
    await this.exclusive(async () => {
      const share = await this.client.share(forFile, { expiresIn: expiry, maxDownloads: max })
      // The link exists either way; its URL is shown only in the dialog it was made from.
      if (!this.stillHere(forFile)) return
      this.created = share
      this.copied = false
      this.render()
      await this.load()
    })
  }

  /** @param {string} shareId */
  async revoke(shareId) {
    const forFile = this.fileId
    await this.exclusive(async () => {
      await this.client.unshare(shareId)
      if (!this.stillHere(forFile)) return
      if (this.created?.id === shareId) this.created = null
      this.render()
      await this.load()
    })
  }

  /** @param {string} url */
  async copy(url) {
    try {
      await navigator.clipboard.writeText(url)
      this.copied = true
    } catch {
      this.error = "Could not copy. Select the link and copy it by hand."
    }
    this.render()
  }

  render() {
    const p = this.parts
    if (!p.dialog) return
    const name = this.getAttribute("file-name")
    p.title.textContent = name ? `Share ${name}` : "Share file"
    const submit = /** @type {HTMLButtonElement} */ (p.submit)
    submit.disabled = this.busy
    const url = this.created?.url
    p.created.replaceChildren(
      ...(url
        ? [
            h(
              "div",
              { role: "status", part: "created" },
              h("label", { for: "fl-share-url" }, "New link. Copy it now: it is not shown again."),
              h("input", { id: "fl-share-url", part: "input", readonly: true, value: url, onfocus: (/** @type {FocusEvent} */ e) => /** @type {HTMLInputElement} */ (e.currentTarget).select() }),
              h("button", { type: "button", part: "button", onclick: () => this.copy(url) }, this.copied ? "Copied" : "Copy"),
            ),
          ]
        : []),
    )
    p.error.replaceChildren(...(this.error ? [h("p", { role: "alert", part: "error" }, this.error)] : []))
    const shares = this.shares
    p.list.replaceChildren(
      shares === null
        ? h("p", {}, "Loading...")
        : shares.length === 0
          ? h("p", {}, "No links yet.")
          : h(
              "ul",
              { part: "links" },
              shares.map((s) =>
                h(
                  "li",
                  { part: "link" },
                  h("span", {}, `${state(s)}, ${s.downloadCount}${s.maxDownloads === null ? "" : ` of ${s.maxDownloads}`} downloads`),
                  h("span", {}, s.revokedAt ? `Revoked ${when(s.revokedAt)}` : `Expires ${when(s.expiresAt)}`),
                  s.active && h("button", { type: "button", part: "button", disabled: this.busy, onclick: () => this.revoke(s.id) }, "Revoke"),
                ),
              ),
            ),
    )
  }
}

if (!customElements.get("filelayer-share-dialog")) customElements.define("filelayer-share-dialog", FilelayerShareDialog)
