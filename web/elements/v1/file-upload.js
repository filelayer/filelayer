// @ts-check
// <filelayer-file-upload>: upload several files as the signed-in user, into
// their workspace, through the handler your app mounts (the bytes go straight
// to the bucket when your store signs URLs, and through the handler otherwise):
// pick or drop files, see each one's progress, cancel one, and retry one that
// failed from where it stopped (files.resume sends only what the storage does
// not hold yet). The same component as the registry's React file-upload, with
// the same guards and the same texts.
//
// Attributes: access ("private" | "workspace" | "public"; default the
// project's defaultAccess, "public" needs allowPublic), accept, concurrency
// (default 3). Property: client. Event: filelayer-uploaded, detail the file.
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
// - leaving the page (the element removed, not moved) aborts what is still
//   sending and starts nothing more of the queue; an element put back later
//   starts with an empty list. Closing or reloading the tab runs no cleanup:
//   those uploads stay open until they expire.
//
// Cancel on a file that already failed marks it cancelled and does not abort
// its upload on the server: that upload is removed when it expires, by the next
// run of Filelayer's background jobs.
import { FilelayerElement, h, message } from "./base.js"

/** @typedef {import("filelayer/client").UploadTask} UploadTask */
/** @typedef {"waiting" | "sending" | "done" | "failed" | "cancelled"} State */
/** @typedef {{ id: number, key: string, file: File, state: State, sent: number, error?: string, uploadId?: string }} Item */

const FAILED = "The upload failed. Retry to continue from where it stopped."

/** @param {File} f */
const keyOf = (f) => `${f.name}\u0000${f.size}\u0000${f.lastModified}`

/** @param {number} n */
function size(n) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

const LABEL = { waiting: "Waiting", done: "Uploaded", failed: "Failed", cancelled: "Cancelled" }

export class FilelayerFileUpload extends FilelayerElement {
  /** @type {Item[]} */
  list = []
  /** @type {Map<number, UploadTask>} */
  tasks = new Map()
  nextId = 1
  /** @type {HTMLUListElement | undefined} */
  ul

  get concurrency() {
    const n = Number(this.getAttribute("concurrency") ?? 3)
    return Number.isInteger(n) && n > 0 ? n : 3
  }

  start() {
    this.list = []
    this.tasks = new Map()
    const input = /** @type {HTMLInputElement} */ (h("input", {
      type: "file",
      multiple: true,
      accept: this.getAttribute("accept") ?? undefined,
      part: "input",
      "aria-label": "Choose files to upload",
      style: "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)",
      onchange: () => {
        this.add(input.files)
        input.value = ""
      },
    }))
    const zone = h(
      "div",
      {
        part: "dropzone",
        ondragover: (/** @type {DragEvent} */ e) => {
          e.preventDefault()
          zone.toggleAttribute("data-over", true)
        },
        ondragleave: () => zone.toggleAttribute("data-over", false),
        ondrop: (/** @type {DragEvent} */ e) => {
          e.preventDefault()
          zone.toggleAttribute("data-over", false)
          this.add(e.dataTransfer?.files ?? null)
        },
      },
      h("p", {}, "Drop files here, or"),
      input,
      h("button", { type: "button", part: "button", onclick: () => input.click() }, "Choose files"),
    )
    this.ul = /** @type {HTMLUListElement} */ (h("ul", { part: "list" }))
    this.root.replaceChildren(zone, this.ul)
    this.render()
  }

  leave() {
    for (const task of this.tasks.values()) void task.abort().catch(() => {})
  }

  /**
   * @param {number} id
   * @param {Partial<Item>} change
   * @param {State[]} [onlyIf]
   */
  update(id, change, onlyIf) {
    const now = this.list.find((i) => i.id === id)
    if (!now || (onlyIf && !onlyIf.includes(now.state))) return false
    this.list = this.list.map((i) => (i.id === id ? { ...i, ...change } : i))
    this.render()
    return true
  }

  pump() {
    if (this.gone) return
    const concurrency = this.concurrency
    const access = /** @type {"private" | "workspace" | "public" | null} */ (this.getAttribute("access"))
    let sending = this.list.filter((i) => i.state === "sending").length
    for (const item of this.list) {
      if (sending >= concurrency) break
      if (item.state !== "waiting") continue
      sending++
      this.update(item.id, { state: "sending", error: undefined })
      const onProgress = (/** @type {number} */ sent) => this.update(item.id, { sent })
      const fl = this.client
      const task = item.uploadId
        ? fl.resume(item.uploadId, item.file, { onProgress })
        : fl.upload(item.file, { ...(access ? { access } : {}), onProgress })
      this.tasks.set(item.id, task)
      task.uploadId.then((uploadId) => this.update(item.id, { uploadId }), () => {})
      task.then(
        (file) => {
          if (this.update(item.id, { state: "done", sent: item.file.size }, ["sending"])) this.emit("filelayer-uploaded", file)
        },
        (err) => this.update(item.id, { state: "failed", error: message(err, FAILED) }, ["sending"]),
      ).finally(() => {
        this.tasks.delete(item.id)
        this.pump()
      })
    }
  }

  /** @param {FileList | File[] | null} files */
  add(files) {
    if (!files || this.gone) return
    const known = new Set(this.list.filter((i) => i.state !== "done" && i.state !== "cancelled").map((i) => i.key))
    /** @type {Item[]} */
    const fresh = []
    for (const file of Array.from(files)) {
      const key = keyOf(file)
      if (known.has(key)) continue
      known.add(key)
      fresh.push({ id: this.nextId++, key, file, state: "waiting", sent: 0 })
    }
    if (fresh.length === 0) return
    const keys = new Set(fresh.map((i) => i.key))
    this.list = [...this.list.filter((i) => !keys.has(i.key)), ...fresh]
    this.render()
    this.pump()
  }

  /** @param {number} id */
  cancel(id) {
    const was = this.list.find((i) => i.id === id)?.state
    if (!this.update(id, { state: "cancelled" }, ["waiting", "sending", "failed"])) return
    if (was === "sending") void this.tasks.get(id)?.abort().catch(() => {})
    this.pump()
  }

  /** @param {number} id */
  retry(id) {
    if (this.update(id, { state: "waiting", error: undefined }, ["failed"])) this.pump()
  }

  render() {
    if (!this.ul) return
    this.ul.replaceChildren(
      ...this.list.map((i) =>
        h(
          "li",
          { part: "item", "data-state": i.state },
          h("span", { part: "name" }, i.file.name),
          h("span", { part: "status" }, i.state === "sending" ? `${size(i.sent)} of ${size(i.file.size)}` : LABEL[i.state]),
          i.state === "sending" && h("progress", { max: 100, value: i.file.size ? (i.sent / i.file.size) * 100 : 0 }),
          i.error && h("p", { role: "alert", part: "error" }, i.error),
          i.state === "failed" && h("button", { type: "button", part: "button", onclick: () => this.retry(i.id) }, "Retry"),
          (i.state === "waiting" || i.state === "sending" || i.state === "failed") &&
            h("button", { type: "button", part: "button", onclick: () => this.cancel(i.id) }, "Cancel"),
        ),
      ),
    )
  }
}

if (!customElements.get("filelayer-file-upload")) customElements.define("filelayer-file-upload", FilelayerFileUpload)
