// The dashboard of npx filelayer dashboard. Read only.
//
// It reads one answer, GET /data, from the CLI's local server, which builds it
// from projects.list, keys.list, account.plan and auth.sessions and passes on
// only a closed list of fields (the shape is in DATA.md beside this file). The
// account token never reaches this page. Everything the answer holds is put in
// the page with textContent, never as HTML: a project or key name is the
// customer's text and is shown as text.
//
// No cookie. The terminal prints http://127.0.0.1:<port>/#t=<token>; a
// fragment is never sent to a server. This script reads the token, takes it
// out of the address bar before anything else, and trades it once at
// GET /session for a session, which it keeps in one variable only (no cookie,
// no localStorage, no sessionStorage, no URL) and sends as Authorization on
// every GET /data. Reloading loses it, on purpose: Enter in the terminal
// prints a new link.

"use strict";

const LIMITS = {
  units: { label: "Units", kind: "count" },
  storage: { label: "Storage", kind: "bytes" },
  spend: { label: "Spend beyond the plan's price", kind: "cents" },
  downloadsAfterLimit: { label: "Download units after the limit", kind: "count" },
  projects: { label: "Projects", kind: "count" },
  keys: { label: "Keys per project", kind: "count" },
  members: { label: "Members", kind: "count" },
};

const $ = (id) => document.getElementById(id);

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}

function bytes(n) {
  const units = ["bytes", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return i === 0 ? `${n} bytes` : `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

function amount(kind, n) {
  if (n === null || n === undefined) return "no limit";
  if (kind === "bytes") return bytes(n);
  if (kind === "cents") return (n / 100).toLocaleString("en", { style: "currency", currency: "USD" });
  return n.toLocaleString("en");
}

function when(iso) {
  if (!iso) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "unknown";
  return d.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

function day(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "unknown" : d.toLocaleDateString("en-GB", { dateStyle: "medium" });
}

function row(cells) {
  const tr = document.createElement("tr");
  for (const c of cells) tr.append(c instanceof Node ? wrapCell(c) : el("td", c));
  return tr;
}

function wrapCell(node) {
  const td = document.createElement("td");
  td.append(node);
  return td;
}

function meter(used, max) {
  if (max === null || max === undefined || max === 0) return el("span", "");
  const share = Math.min(1, used / max);
  const bar = el("span", "", "meter");
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", `${Math.round(share * 100)}% of the limit`);
  const fill = el("span", "", share >= 1 ? "fill full" : "fill");
  fill.style.width = `${Math.round(share * 100)}%`;
  bar.append(fill);
  return bar;
}

function renderPlan(data) {
  $("plan-name").textContent = data.plan === "pro" ? "Pro plan" : "Free plan";
  $("plan-period").textContent = `${day(data.periodStart)} to ${day(data.periodEnd)}`;
  const body = $("plan-rows");
  body.replaceChildren();
  for (const [name, spec] of Object.entries(LIMITS)) {
    if (!(name in data.limits)) continue;
    const max = data.limits[name];
    const used = data.usage[name] ?? 0;
    body.append(row([spec.label, amount(spec.kind, used), amount(spec.kind, max), meter(used, max)]));
  }
  const shared = data.limits.sharedUnits;
  const note = $("shared-note");
  if (typeof shared === "number") {
    note.textContent = (data.usage.units ?? 0) >= shared
      ? `Share links and public files stopped opening at ${amount("count", shared)} units this period, and open again when the next period starts. Downloads with your project's key go on until the download units after the limit are used.`
      : `Share links and public files stop opening at ${amount("count", shared)} units this period. Downloads with your project's key go on until the download units after the limit are used.`;
    note.hidden = false;
  } else {
    note.hidden = true;
  }
  $("plan").hidden = false;
}

function keyLabel(k) {
  // Cut on purpose: visible is 8 characters of the key, and the ellipsis says
  // the rest is not here (the whole key is never shown again after keys.create).
  return `fl_${k.environment}_${k.visible}...`;
}

function renderProjects(data) {
  const list = $("project-list");
  list.replaceChildren();
  const tpl = $("project-tpl");
  if (data.projects.length === 0) {
    list.append(el("p", "No projects yet. Create one with npx filelayer init.", "meta"));
  }
  for (const p of data.projects) {
    const node = tpl.content.cloneNode(true);
    node.querySelector(".p-name").textContent = p.name;
    node.querySelector(".p-env").textContent = p.environment;
    node.querySelector(".p-region").textContent = p.region === "eu" ? "EU" : p.region === "us" ? "US" : p.region;
    node.querySelector(".p-id").textContent = p.id;
    node.querySelector(".p-created").textContent = day(p.createdAt);
    const u = p.usage || {};
    node.querySelector(".p-usage").textContent =
      `This period: ${amount("count", u.units ?? 0)} units, ${bytes(u.storage ?? 0)} stored.`;
    const body = node.querySelector(".k-rows");
    const keys = [...p.keys].sort((a, b) => (a.revokedAt ? 1 : 0) - (b.revokedAt ? 1 : 0));
    if (keys.length === 0) body.append(row(["No keys", "", "", "", ""]));
    for (const k of keys) {
      const state = k.revokedAt ? el("span", `revoked ${day(k.revokedAt)}`, "no") : el("span", "active", "yes");
      body.append(row([el("span", keyLabel(k), "mono"), k.name, day(k.createdAt), when(k.lastUsedAt), state]));
    }
    list.append(node);
  }
  $("projects").hidden = false;
}

function renderSessions(data) {
  const body = $("session-rows");
  body.replaceChildren();
  for (const s of data.sessions) {
    const from = el("span", s.client);
    if (s.current) from.append(el("span", " (this dashboard)", "meta"));
    body.append(row([from, day(s.createdAt), when(s.lastUsedAt), day(s.expiresAt)]));
  }
  $("sessions").hidden = false;
}

function show(message) {
  const s = $("status");
  s.textContent = message;
  s.hidden = false;
}

const NEW_LINK = "Press Enter in the terminal where npx filelayer dashboard is running, and open the new link it prints.";

// Read the link's token and clear it from the address bar and the history
// entry at once, before any await, so it is not left in the bar or in a
// bookmark. Only a 43-character base64url value is taken as a token.
function takeToken() {
  const t = new URLSearchParams(location.hash.slice(1)).get("t");
  if (location.hash) history.replaceState(null, "", "/");
  return t && /^[A-Za-z0-9_-]{43}$/.test(t) ? t : null;
}

let session = null;
let loading = false;

function hideData() {
  for (const id of ["plan", "projects", "sessions"]) $(id).hidden = true;
}

async function start() {
  const token = takeToken();
  if (token) {
    // A new link opened in a tab that already had a session: the old one is
    // dropped, so a used or old link never leaves the last data on screen.
    session = null;
    hideData();
    show("Opening the dashboard.");
  } else if (session) {
    return;
  }
  if (!token) {
    show(`This page opens only with the whole link from the terminal. Reloading the page ends its session, and a link that arrives cut short opens nothing. ${NEW_LINK}`);
    return;
  }
  try {
    const res = await fetch("/session", {
      headers: { authorization: `Bearer ${token}` },
      credentials: "omit",
      cache: "no-store",
    });
    if (!res.ok) {
      show(`This link has been used already or is more than 60 seconds old. ${NEW_LINK}`);
      return;
    }
    const body = await res.json();
    if (typeof body.session !== "string" || body.session.length === 0) {
      show(`The dashboard could not start a session. ${NEW_LINK}`);
      return;
    }
    session = body.session;
  } catch {
    show("The CLI is not answering. If you stopped npx filelayer dashboard, run it again.");
    return;
  }
  await load();
}

async function load() {
  if (loading || !session) return;
  loading = true;
  const asked = session;
  try {
    const res = await fetch("/data", {
      headers: { authorization: `Bearer ${asked}` },
      credentials: "omit",
      cache: "no-store",
    });
    // A new link may have replaced the session while this answer was on its way.
    if (session !== asked) return;
    if (res.status === 401) {
      session = null;
      hideData();
      show(`This session has ended. If you signed out, run npx filelayer login, then npx filelayer dashboard again. If not: ${NEW_LINK}`);
      return;
    }
    if (!res.ok) {
      show(`The dashboard could not read your account (HTTP ${res.status}). Try again in a moment.`);
      return;
    }
    const data = await res.json();
    if (session !== asked) return;
    renderPlan(data);
    renderProjects(data);
    renderSessions(data);
    $("status").hidden = true;
  } catch {
    show("The CLI is not answering. If you stopped npx filelayer dashboard, run it again.");
  } finally {
    loading = false;
    // The session changed while this load ran, and the new one's load was
    // turned away by the loading flag: read again with the new one.
    if (session && session !== asked) load();
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") load();
});
// Opening a new link in a tab already on this page changes only the fragment,
// which does not reload the page: start again from the new token.
window.addEventListener("hashchange", () => start());
start();
