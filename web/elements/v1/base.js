// @ts-check
// What every Filelayer element shares: the client, a DOM built from text only,
// and what happens when the element leaves the page.
//
// Text, never markup. Everything these elements show that someone else wrote
// (a file name, a user id, a reason) goes into the page as a text node. h()
// below is the only way they build the DOM, and it has no way to parse HTML.
//
// Leaving the page. An element that is moved (to another list, another
// container) is disconnected and connected again in the same task. Aborting
// on the disconnect would cancel an upload because its row was reordered, so
// the element waits one microtask and only leaves if it is still out of the
// document then. Closing or reloading the tab runs no cleanup at all.
import * as real from "./filelayer/client.js"

/** @typedef {import("filelayer/client").Client} Client */
/** @typedef {import("filelayer/client").FileObject} FileObject */

/** @type {typeof import("filelayer/client")} */
const fl = /** @type {any} */ (real)
export const createClient = fl.createClient
export const FilelayerError = fl.FilelayerError

/**
 * An element with its attributes and children. Children are nodes or strings;
 * a string becomes a text node. Attributes starting with "on" are listeners,
 * and take only a function: anything else throws.
 * @param {string} tag
 * @param {Record<string, unknown>} [attrs]
 * @param {...(Node | string | null | undefined | false | (Node | string | null | undefined | false)[])} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    if (k.startsWith("on")) {
      // A listener is a function. A string here would become an attribute the browser runs as code.
      if (typeof v !== "function") throw new TypeError(`h(): ${k} takes a function, not ${typeof v}`)
      el.addEventListener(k.slice(2), /** @type {EventListener} */ (v))
    } else if (k === "value" && "value" in el) /** @type {HTMLInputElement} */ (el).value = String(v)
    else el.setAttribute(k, v === true ? "" : String(v))
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue
    el.append(c)
  }
  return el
}

/**
 * @param {unknown} err
 * @param {string} fallback
 */
export function message(err, fallback) {
  if (err instanceof FilelayerError) return err.message
  return fallback
}

export class FilelayerElement extends HTMLElement {
  /** @type {Client | undefined} */
  #client
  /** True once the element has left the page: nothing new starts for it. */
  gone = false

  /** Default: createClient() on this page's origin. */
  get client() {
    return (this.#client ??= createClient(this.clientOptions()))
  }
  set client(c) {
    this.#client = c
  }

  /** @returns {{ baseUrl?: string }} */
  clientOptions() {
    return {}
  }

  /**
   * Properties a page may set before this module has loaded. Until then the
   * element is a plain HTMLElement and the value lands on it as its own
   * property, hiding this class's accessor; it is moved onto the accessor here.
   * @type {string[]}
   */
  static properties = ["client"]

  connectedCallback() {
    for (const name of /** @type {typeof FilelayerElement} */ (this.constructor).properties) {
      if (Object.prototype.hasOwnProperty.call(this, name)) {
        const value = /** @type {any} */ (this)[name]
        delete (/** @type {any} */ (this))[name]
        ;/** @type {any} */ (this)[name] = value
      }
    }
    const fresh = !this.shadowRoot
    if (fresh) this.attachShadow({ mode: "open" })
    const back = this.gone
    this.gone = false
    if (fresh || back) this.start()
  }

  disconnectedCallback() {
    queueMicrotask(() => {
      if (!this.isConnected && !this.gone) {
        this.gone = true
        this.leave()
      }
    })
  }

  /** Builds the element's contents from nothing: on first connect, and on coming back after it left. */
  start() {}
  /** The element has left the page. */
  leave() {}

  get root() {
    return /** @type {ShadowRoot} */ (this.shadowRoot)
  }

  /** @param {string} type @param {unknown} detail */
  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }))
  }
}
