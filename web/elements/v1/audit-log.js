// @ts-check
// <filelayer-audit-log>: the audit trail of the signed-in user's workspace,
// newest first, filtered by decision and by user, a page at a time. Built on
// filelayer/client: the calls go to the handler your app mounts (default
// /api/filelayer), where only admins and owners can read it. The same
// component as the registry's React audit-log, with the same guards and the
// same texts.
//
// Attributes: file-id (only events about this file), page-size (default 50).
// Properties: client; renderUser and renderFile, (id) => string | Node, how to
// show a user id and a file id (default: the id itself, as text).
//
// Two of anything at once: a double click on Load more asks for the next
// page once, and a page asked for under older filters (or an older file-id)
// is dropped, answer or error, rather than added to the new list.
import { FilelayerElement, FilelayerError, h } from "./base.js"

/** @typedef {import("filelayer/client").AuditEvent} AuditEvent */
/** @typedef {"" | "allow" | "deny"} Decision */
/** @typedef {(id: string) => string | Node} Render */

/** @param {unknown} err */
function message(err) {
  if (err instanceof FilelayerError) {
    if (err.code === "forbidden") return "Only admins and owners can read the audit trail."
    return err.message
  }
  return "Something went wrong. Try again."
}

/** Who did it, for an event no signed-in user made (actor null). @param {AuditEvent["action"]} action */
function nobody(action) {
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

/** @param {string} iso */
function when(iso) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })
}

export class FilelayerAuditLog extends FilelayerElement {
  static observedAttributes = ["file-id", "page-size"]
  static properties = ["client", "renderUser", "renderFile"]

  /** @type {Render | undefined} */
  #renderUser
  /** @type {Render | undefined} */
  #renderFile
  /** How to show a user id. Default: the id itself. */
  get renderUser() {
    return this.#renderUser
  }
  set renderUser(fn) {
    this.#renderUser = fn
    this.render()
  }
  /** How to show a file id. Default: the id itself. */
  get renderFile() {
    return this.#renderFile
  }
  set renderFile(fn) {
    this.#renderFile = fn
    this.render()
  }
  /** @type {{ decision: Decision, user: string }} */
  query = { decision: "", user: "" }
  /** @type {AuditEvent[]} */
  events = []
  /** @type {string | null} */
  cursor = null
  loading = true
  /** @type {string | null} */
  error = null
  /** The list's current query; a page asked for under an older one is dropped. */
  generation = 0
  /** One "Load more" at a time, read synchronously so a double click asks once. */
  more = false
  /** @type {Record<string, HTMLElement>} */
  parts = {}

  get pageSize() {
    const n = Number(this.getAttribute("page-size") ?? 50)
    return Number.isInteger(n) && n > 0 ? n : 50
  }

  start() {
    const decision = /** @type {HTMLSelectElement} */ (h(
      "select",
      { id: "fl-audit-decision", part: "select" },
      h("option", { value: "" }, "All"),
      h("option", { value: "allow" }, "Allowed"),
      h("option", { value: "deny" }, "Refused"),
    ))
    const user = /** @type {HTMLInputElement} */ (h("input", { id: "fl-audit-user", part: "input", placeholder: "Any user" }))
    const form = h(
      "form",
      {
        part: "filters",
        onsubmit: (/** @type {Event} */ e) => {
          e.preventDefault()
          this.query = { decision: /** @type {Decision} */ (decision.value), user: user.value }
          void this.page(null)
        },
      },
      h("label", { for: "fl-audit-decision" }, "Decision"),
      decision,
      h("label", { for: "fl-audit-user" }, "User id"),
      user,
      h("button", { type: "submit", part: "button" }, "Filter"),
    )
    const head = h("thead", {}, h("tr", {}, ["When", "Action", "Result", "Who", "File"].map((t) => h("th", {}, t))))
    this.parts = { error: h("div"), body: h("tbody"), foot: h("div") }
    this.root.replaceChildren(form, this.parts.error, h("table", { part: "table" }, head, this.parts.body), this.parts.foot)
    void this.page(null)
  }

  leave() {
    this.generation++
  }

  /** @param {string} _name @param {string | null} before @param {string | null} now */
  attributeChangedCallback(_name, before, now) {
    if (this.parts.body && before !== now) void this.page(null)
  }

  /** @param {string | null} after */
  async page(after) {
    if (after && this.more) return
    if (after) this.more = true
    else {
      // New filters: nothing of the old list or its cursor stays, even if the new first page fails.
      this.generation++
      this.events = []
      this.cursor = null
    }
    const mine = this.generation
    this.loading = true
    this.error = null
    this.render()
    const fileId = this.getAttribute("file-id")
    const { decision, user } = this.query
    try {
      const res = await this.client.audit.list({
        limit: this.pageSize,
        ...(after ? { cursor: after } : {}),
        ...(fileId ? { fileId } : {}),
        ...(decision ? { decision } : {}),
        ...(user.trim() ? { user: user.trim() } : {}),
      })
      if (mine !== this.generation) return
      this.events = after ? [...this.events, ...res.events] : res.events
      this.cursor = res.nextCursor
    } catch (err) {
      if (mine === this.generation) this.error = message(err)
    } finally {
      if (after) this.more = false
      if (mine === this.generation) this.loading = false
      this.render()
    }
  }

  /** @param {AuditEvent} ev */
  who(ev) {
    if (ev.external) return h("span", { part: "muted" }, "Someone in another workspace")
    if (ev.actor === null) return h("span", { part: "muted" }, nobody(ev.action))
    return this.renderUser ? this.renderUser(ev.actor) : ev.actor
  }

  /** @param {AuditEvent} ev */
  what(ev) {
    // private is also true for a file purged since, whatever its access was.
    if (ev.private) return h("span", { part: "muted" }, "Not shown: a private file, or one purged since")
    if (ev.fileId) return this.renderFile ? this.renderFile(ev.fileId) : ev.fileId
    return h("span", { part: "muted" }, "-")
  }

  render() {
    const p = this.parts
    if (!p.body) return
    p.error.replaceChildren(...(this.error ? [h("p", { role: "alert", part: "error" }, this.error)] : []))
    p.body.replaceChildren(
      ...this.events.map((ev) =>
        h(
          "tr",
          { part: "row" },
          h("td", {}, when(ev.at)),
          h("td", {}, h("code", {}, ev.action)),
          h("td", {}, ev.decision === "allow" ? "Allowed" : "Refused", ev.reason ? h("span", { part: "muted" }, ` (${ev.reason})`) : null),
          h("td", {}, this.who(ev)),
          h("td", {}, this.what(ev)),
        ),
      ),
      ...(!this.loading && this.events.length === 0 && !this.error ? [h("tr", {}, h("td", { colspan: 5 }, "No events."))] : []),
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

if (!customElements.get("filelayer-audit-log")) customElements.define("filelayer-audit-log", FilelayerAuditLog)
