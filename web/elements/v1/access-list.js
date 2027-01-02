// @ts-check
// <filelayer-access-list>: the workspace's files, with who can read each one,
// and the control to change it. It says who CAN read a file, not who opened
// it: that is the audit log (<filelayer-audit-log>). Built on
// filelayer/client: files.list, files.setAccess and files.get, as the
// signed-in user; the server decides which files they see and which changes
// they may make (the uploader, and admins and owners for files they can see),
// and this shows its refusals. The same component as the registry's React
// access-list, with the same guards and the same texts.
//
// Attributes: page-size (default 50, at most 200), me (the signed-in user's
// id: shows an "Only mine" filter). Properties: client; renderUser,
// (id) => string | Node. Event: filelayer-access-changed, detail the file.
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
//   stays, and a page asked for under the old filters is dropped;
// - after the element leaves the page (removed, not moved), nothing more is
//   set or reported.
//
// Not handled: two tabs, or two people, changing the same file. Each row
// shows what the server answered to its own last request, and updatedAt
// comes from the start of the server's transaction, so between two clients
// it does not order changes reliably. Reload, or coming back to the tab,
// reads the list again.
import { FilelayerElement, FilelayerError, h } from "./base.js"

/** @typedef {import("filelayer/client").FileObject} FileObject */
/** @typedef {import("filelayer/client").Access} Access */
/** @typedef {{ busy?: boolean, confirming?: boolean, unknown?: boolean, error?: string, note?: string }} RowState */

/** @type {{ value: Access, label: string }[]} */
const ACCESS = [
  { value: "private", label: "Private" },
  { value: "workspace", label: "Workspace" },
  { value: "public", label: "Public" },
]

/** A refusal: the server answered with a code, and did nothing. @param {unknown} err @returns {err is InstanceType<typeof FilelayerError>} */
function refused(err) {
  return err instanceof FilelayerError && err.status !== null && err.status >= 400 && err.status < 500
}

/** @param {InstanceType<typeof FilelayerError>} err */
function message(err) {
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

/** @param {number} n */
function size(n) {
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

/** @param {string} iso */
function when(iso) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
}

/**
 * Whether `next` replaces `have`: newer by updatedAt, or as new and from a change or a read of the file.
 * @param {FileObject | undefined} have
 * @param {FileObject} next
 * @param {boolean} authoritative
 */
function newer(have, next, authoritative) {
  if (!have) return true
  const a = Date.parse(have.updatedAt)
  const b = Date.parse(next.updatedAt)
  return b > a || (b === a && authoritative)
}

export class FilelayerAccessList extends FilelayerElement {
  static observedAttributes = ["me", "page-size"]
  static properties = ["client", "renderUser"]

  /** @type {((id: string) => string | Node) | undefined} */
  #renderUser
  /** How to show a user id. Default: the id itself. */
  get renderUser() {
    return this.#renderUser
  }
  set renderUser(fn) {
    this.#renderUser = fn
    this.render()
  }
  mineOnly = false
  /** @type {string[]} */
  order = []
  /** @type {Record<string, FileObject>} */
  files = {}
  /** @type {Record<string, RowState>} */
  rows = {}
  /** @type {string | null} */
  cursor = null
  loading = true
  /** @type {string | null} */
  error = null
  /** The newest version of each file seen from any answer. @type {Map<string, FileObject>} */
  known = new Map()
  /** Files with a request out, so a second change is not sent. @type {Set<string>} */
  busy = new Set()
  /** The list's current filters; a page asked for under older ones is dropped. */
  generation = 0
  /** One "Load more" at a time. */
  more = false
  /** @type {Record<string, HTMLElement>} */
  parts = {}
  back = () => {
    if (document.visibilityState === "visible") void this.page(null)
  }

  get pageSize() {
    const n = Number(this.getAttribute("page-size") ?? 50)
    return Math.min(Number.isInteger(n) && n > 0 ? n : 50, 200)
  }

  start() {
    this.parts = { error: h("div"), body: h("tbody"), foot: h("div"), filters: h("div", { part: "filters" }) }
    const head = h("thead", {}, h("tr", {}, ["File", "Size", "Uploaded by", "Uploaded", "Who can read it"].map((t) => h("th", {}, t))))
    this.root.replaceChildren(
      h("p", { part: "muted" }, "Who can read each file. To see who opened a file, use the audit log."),
      this.parts.filters,
      this.parts.error,
      h("table", { part: "table" }, head, this.parts.body),
      h(
        "p",
        { part: "muted" },
        "Private: the uploader, and admins and owners if the project lets them read private files. Workspace: everyone in the workspace. Public: anyone with the file's public URL, which is not a share link and does not expire while the file is public.",
      ),
      this.parts.foot,
    )
    // Coming back to the tab reads the list again: what another tab or person changed shows up.
    document.addEventListener("visibilitychange", this.back)
    void this.page(null)
  }

  leave() {
    document.removeEventListener("visibilitychange", this.back)
  }

  /** @param {string} _name @param {string | null} before @param {string | null} now */
  attributeChangedCallback(_name, before, now) {
    if (this.parts.body && before !== now) void this.page(null)
  }

  /** @param {string} id @param {RowState | null} patch */
  row(id, patch) {
    if (this.gone) return
    this.rows = { ...this.rows, [id]: patch === null ? {} : { ...this.rows[id], ...patch } }
    this.render()
  }

  /** Keep `file` if it is newer than what this list has seen of it. @param {FileObject} file @param {boolean} authoritative */
  keep(file, authoritative) {
    const have = this.known.get(file.id)
    if (!newer(have, file, authoritative)) return /** @type {FileObject} */ (have)
    this.known.set(file.id, file)
    if (!this.gone && this.files[file.id]) this.files = { ...this.files, [file.id]: file }
    return file
  }

  /** @param {string | null} after */
  async page(after) {
    if (after && this.more) return
    if (after) this.more = true
    else {
      // New filters: nothing of the old list or its cursor stays, even if the new first page fails.
      this.generation++
      this.order = []
      this.files = {}
      this.cursor = null
    }
    const mine = this.generation
    this.loading = true
    this.error = null
    this.render()
    const me = this.getAttribute("me")
    try {
      const res = await this.client.list({
        limit: this.pageSize,
        ...(after ? { cursor: after } : {}),
        ...(this.mineOnly && me ? { uploadedBy: me } : {}),
      })
      if (this.gone || mine !== this.generation) return
      const got = res.files.map((f) => this.keep(f, false))
      const files = { ...this.files }
      for (const f of got) files[f.id] = f
      this.files = files
      const ids = got.map((f) => f.id).filter((id) => !this.order.includes(id))
      this.order = after ? [...this.order, ...ids] : ids
      // A short page is not the end: with fileAccess a page can be short or empty. The end is a null cursor.
      this.cursor = res.nextCursor
    } catch (err) {
      if (!this.gone && mine === this.generation) this.error = err instanceof FilelayerError ? err.message : "Something went wrong. Try again."
    } finally {
      if (after) this.more = false
      if (!this.gone && mine === this.generation) this.loading = false
      this.render()
    }
  }

  /** @param {string} id */
  async read(id) {
    if (this.busy.has(id)) return
    this.busy.add(id)
    this.row(id, { busy: true, error: undefined })
    try {
      await this.reread(id)
    } finally {
      this.busy.delete(id)
      this.row(id, { busy: false })
    }
  }

  /** Read the file again after a change that may or may not have been applied. Holds the file's place in `busy`. @param {string} id */
  async reread(id) {
    try {
      const file = await this.client.get(id)
      this.keep(file, true)
      this.row(id, { unknown: false, note: "The change could not be confirmed. This is what the server says now." })
    } catch {
      this.row(id, { unknown: true, note: undefined })
    }
  }

  /** @param {FileObject} file @param {Access} to */
  async change(file, to) {
    const id = file.id
    if (this.busy.has(id)) return
    if (to === file.access) return
    this.busy.add(id)
    this.row(id, { busy: true, confirming: false, error: undefined, note: undefined })
    try {
      const done = await this.client.setAccess(id, to)
      const kept = this.keep(done, true)
      if (this.gone) return
      this.row(id, typeof done.openLinks === "number" && to === "private" ? { note: `Share links still open: ${done.openLinks}.` } : {})
      this.emit("filelayer-access-changed", kept)
    } catch (err) {
      if (refused(err)) this.row(id, { error: message(err) })
      else await this.reread(id)
    } finally {
      this.busy.delete(id)
      this.row(id, { busy: false })
    }
  }

  /** @param {FileObject} file @param {Access} to */
  pick(file, to) {
    if (to === file.access) return
    // Making a file private closes its share links: ask first.
    if (to === "private") this.row(file.id, { confirming: true, error: undefined, note: undefined })
    else void this.change(file, to)
  }

  /** @param {FileObject} file @param {RowState} r */
  control(file, r) {
    const id = file.id
    if (r.unknown) {
      return h("div", {}, h("span", {}, "Unknown"), h("button", { type: "button", part: "button", disabled: r.busy, onclick: () => this.read(id) }, "Read again"))
    }
    const select = /** @type {HTMLSelectElement} */ (h(
      "select",
      {
        part: "select",
        "aria-label": `Who can read ${file.name}`,
        disabled: r.busy || r.confirming,
        onchange: () => this.pick(file, /** @type {Access} */ (select.value)),
      },
      ACCESS.map((a) => h("option", { value: a.value }, a.label)),
    ))
    select.value = file.access
    return select
  }

  render() {
    const p = this.parts
    if (!p.body) return
    const me = this.getAttribute("me")
    p.filters.replaceChildren(
      ...(me
        ? [
            h("input", {
              id: "fl-access-mine",
              type: "checkbox",
              checked: this.mineOnly,
              onchange: (/** @type {Event} */ e) => {
                this.mineOnly = /** @type {HTMLInputElement} */ (e.currentTarget).checked
                void this.page(null)
              },
            }),
            h("label", { for: "fl-access-mine" }, "Only mine"),
          ]
        : []),
      h("button", { type: "button", part: "button", disabled: this.loading, onclick: () => this.page(null) }, "Reload"),
    )
    p.error.replaceChildren(...(this.error ? [h("p", { role: "alert", part: "error" }, this.error)] : []))
    p.body.replaceChildren(
      ...this.order.flatMap((id) => {
        const file = this.files[id]
        if (!file) return []
        const r = this.rows[id] ?? {}
        const user = file.uploadedBy === null ? h("span", { part: "muted" }, "-") : this.renderUser ? this.renderUser(file.uploadedBy) : file.uploadedBy
        return [
          h(
            "tr",
            { "data-file": id, part: "row" },
            h("td", {}, file.name),
            h("td", {}, size(file.size)),
            h("td", {}, user),
            h("td", {}, when(file.createdAt)),
            h(
              "td",
              {},
              this.control(file, r),
              r.confirming &&
                h(
                  "div",
                  {},
                  h("p", {}, "Making it private closes the file's share links. A link created after this will open. A download URL already issued keeps working until it expires."),
                  h("button", { type: "button", part: "button", onclick: () => this.change(file, "private") }, "Make private"),
                  h("button", { type: "button", part: "button", onclick: () => this.row(id, { confirming: false }) }, "Cancel"),
                ),
              r.error && h("p", { role: "alert", part: "error" }, r.error),
              r.note && h("p", { part: "muted" }, r.note),
            ),
          ),
        ]
      }),
      ...(!this.loading && this.order.length === 0 && !this.error ? [h("tr", {}, h("td", { colspan: 5 }, "No files."))] : []),
    )
    const cursor = this.cursor
    p.foot.replaceChildren(
      ...(cursor
        ? [h("button", { type: "button", part: "button", disabled: this.loading, onclick: () => this.page(cursor) }, this.loading ? "Loading..." : "Load more")]
        : this.loading
          ? [h("p", {}, "Loading...")]
          : []),
    )
  }
}

if (!customElements.get("filelayer-access-list")) customElements.define("filelayer-access-list", FilelayerAccessList)
