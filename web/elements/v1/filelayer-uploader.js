// @ts-check
// <filelayer-uploader>: uploads with Filelayer's mounted handler, which starts
// and completes each upload: the bytes go straight to the bucket when your
// store signs URLs, and through the handler otherwise. The server decides who
// is uploading and into which workspace (resolveActor); nothing in this
// element names a user or a workspace. The same component as the registry's
// React filelayer-uploader, with the same guards and the same texts.
//
// Attributes: access ("private" | "workspace" | "public"; default the
// project's defaultAccess, "public" needs allowPublic), base-url (where the
// handler is mounted, default /api/filelayer), label (default "Upload a
// file"). Property: client. Event: filelayer-uploaded, detail the file.
//
// One upload at a time: while one is out, a second file is not sent, even
// from the file input, which stays reachable by keyboard while the button is
// disabled. Leaving the page (the element removed, not moved) aborts the
// upload in flight, which also aborts it on the server, and a late answer
// reports nothing. Closing or reloading the tab runs no cleanup: that upload
// stays open until it expires and Filelayer's background jobs remove it.
// There is no Cancel button: a failed upload is not resumed, it starts again.
import { FilelayerElement, h } from "./base.js"

/** @typedef {import("filelayer/client").UploadTask} UploadTask */

export class FilelayerUploader extends FilelayerElement {
  /** Read synchronously, so a second file picked before the button disables is not sent. */
  busy = false
  /** @type {UploadTask | null} The upload in flight, aborted if the uploader leaves the page before it finishes. */
  task = null
  /** @type {HTMLInputElement | undefined} */
  input
  /** @type {HTMLButtonElement | undefined} */
  button
  /** @type {HTMLElement | undefined} */
  status

  clientOptions() {
    const baseUrl = this.getAttribute("base-url")
    return baseUrl ? { baseUrl } : {}
  }

  start() {
    const label = this.getAttribute("label") ?? "Upload a file"
    const input = /** @type {HTMLInputElement} */ (h("input", {
      type: "file",
      part: "input",
      "aria-label": label,
      style: "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)",
      onchange: () => {
        const file = input.files?.[0]
        if (file) void this.upload(file)
      },
    }))
    this.input = input
    this.button = /** @type {HTMLButtonElement} */ (h("button", { type: "button", part: "button", onclick: () => input.click() }, label))
    this.status = h("p", { role: "status", "aria-live": "polite", part: "status" })
    this.root.replaceChildren(h("div", {}, input, this.button, this.status))
  }

  leave() {
    void this.task?.abort().catch(() => {})
  }

  /** @param {string} text @param {boolean} uploading */
  show(text, uploading) {
    if (this.status) this.status.textContent = text
    if (this.button) this.button.disabled = uploading
  }

  /** @param {File} file */
  async upload(file) {
    if (this.busy) return
    this.busy = true
    this.show(`Uploading ${file.name}`, true)
    const access = /** @type {"private" | "workspace" | "public" | null} */ (this.getAttribute("access"))
    try {
      this.task = this.client.upload(file, access ? { access } : {})
      const uploaded = await this.task
      if (this.gone) return
      this.show(`Uploaded ${uploaded.name}`, false)
      this.emit("filelayer-uploaded", uploaded)
    } catch (error) {
      // Filelayer errors carry a stable code; explain_error and the error
      // reference say what each one means and how to fix it.
      const code = /** @type {{ code?: string }} */ (error).code ?? "internal"
      this.show(`Upload failed: ${code}`, false)
    } finally {
      this.busy = false
      this.task = null
      if (this.input) this.input.value = ""
    }
  }
}

if (!customElements.get("filelayer-uploader")) customElements.define("filelayer-uploader", FilelayerUploader)
