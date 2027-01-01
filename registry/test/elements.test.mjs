// The Web Components in web/elements/v1/, with the same "two at once" cases as
// the React components in components.test.mjs, plus the one React has no
// equivalent of: an element moved in the page is disconnected and connected
// again, and that must not count as leaving. Each test is matched by a guard in
// test/harness.mjs SABOTAGE (its target starts with "wc/"), and
// test/sabotage.mjs checks that removing the guard makes a test fail.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fakeClient, loadElement } from './harness.mjs';

await loadElement('file-upload');
await loadElement('filelayer-uploader');
await loadElement('share-dialog');
await loadElement('audit-log');
await loadElement('access-list');
// The error class of the client the elements load (the vendored copy), so instanceof holds as in a user's page.
const { FilelayerError, h } = await loadElement('base');

// Answers, aborts and the leave check all run on promises and microtasks: one
// macrotask turn lets every one of them that is already due run.
const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(async () => { document.body.replaceChildren(); await settle(); });

async function mount(tag, client, attrs = {}) {
  const el = document.createElement(tag);
  el.client = client;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  document.body.append(el);
  await settle();
  return el;
}
const answer = async (call, value) => { call.resolve(value); await settle(); };
const fail = async (call, err) => { call.reject(err); await settle(); };
const byText = (el, tag, text) => [...el.shadowRoot.querySelectorAll(tag)].find((e) => e.textContent.trim() === text);
const click = async (el, text) => { byText(el, 'button', text).click(); await settle(); };

const file = (name, size = 10) => new File([new Uint8Array(size)], name, { type: 'text/plain', lastModified: 1 });
const dropEvent = (files) => {
  const e = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: { files } });
  return e;
};
async function drop(el, files) { el.shadowRoot.querySelector('[part="dropzone"]').dispatchEvent(dropEvent(files)); await settle(); }
const uploaded = (name) => ({ id: `fil_${name}`, name });
const stateOf = (el, name) => [...el.shadowRoot.querySelectorAll('li')].find((li) => li.textContent.includes(name))?.dataset.state;

test('wc upload: the same file dropped twice at once uploads once', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-file-upload', fl.client);
  const a = file('a.txt');
  const zone = el.shadowRoot.querySelector('[part="dropzone"]');
  zone.dispatchEvent(dropEvent([a]));
  zone.dispatchEvent(dropEvent([a]));
  await settle();
  assert.equal(fl.pending('upload').length, 1);
});

test('wc upload: no more than concurrency files send at a time, and the next starts when one ends', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-file-upload', fl.client, { concurrency: 2 });
  await drop(el, [file('a'), file('b'), file('c'), file('d')]);
  assert.equal(fl.pending('upload').length, 2, 'more than 2 started');
  await answer(fl.pending('upload')[0], uploaded('a'));
  assert.equal(fl.pending('upload').length, 3, 'the third did not start when the first ended');
});

test('wc upload: an upload that finishes after its cancel stays cancelled, and is not reported as uploaded', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-file-upload', fl.client);
  const got = [];
  el.addEventListener('filelayer-uploaded', (e) => got.push(e.detail));
  await drop(el, [file('a.txt')]);
  await click(el, 'Cancel');
  assert.equal(fl.pending('upload')[0].aborted, 1);
  await answer(fl.pending('upload')[0], uploaded('a'));
  assert.equal(stateOf(el, 'a.txt'), 'cancelled');
  assert.equal(got.length, 0, 'a cancelled upload was reported as uploaded');
});

test('wc upload: a finished upload is reported once, with the file', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-file-upload', fl.client);
  const got = [];
  el.addEventListener('filelayer-uploaded', (e) => got.push(e.detail));
  await drop(el, [file('a.txt')]);
  await answer(fl.pending('upload')[0], uploaded('a'));
  assert.deepEqual(got, [uploaded('a')]);
  assert.equal(stateOf(el, 'a.txt'), 'done');
});

test('wc upload: Retry clicked twice resumes once', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-file-upload', fl.client);
  await drop(el, [file('a.txt')]);
  await fail(fl.pending('upload')[0], new Error('network'));
  const retry = byText(el, 'button', 'Retry');
  retry.click();
  retry.click();
  await settle();
  assert.equal(fl.pending('resume').length, 1);
  assert.equal(fl.pending('resume')[0].args[0], 'up_0', 'the retry did not resume the same upload');
});

test("wc upload: a file added again after a cancel is a new upload, which the old upload's late answer does not finish", async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-file-upload', fl.client);
  const a = file('a.txt');
  await drop(el, [a]);
  await click(el, 'Cancel');
  await drop(el, [a]);
  assert.equal(fl.pending('upload').length, 2);
  await answer(fl.pending('upload')[0], uploaded('old'));
  assert.equal(stateOf(el, 'a.txt'), 'sending', "the old upload's answer finished the new one");
});

test('wc upload: leaving the page aborts what is still sending', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-file-upload', fl.client);
  await drop(el, [file('a.txt')]);
  el.remove();
  await settle();
  assert.equal(fl.pending('upload')[0].aborted, 1);
});

test('wc upload: leaving the page starts nothing more of the queue', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-file-upload', fl.client, { concurrency: 1 });
  await drop(el, [file('a.txt'), file('b.txt')]);
  el.remove();
  await settle();
  await fail(fl.pending('upload')[0], new DOMException('aborted', 'AbortError'));
  assert.equal(fl.pending('upload').length, 1, 'a second upload started after the element was gone');
});

test('wc upload: moving the element to another place in the page aborts nothing and keeps the list', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-file-upload', fl.client);
  await drop(el, [file('a.txt')]);
  const other = document.createElement('section');
  document.body.append(other);
  other.append(el);
  await settle();
  assert.equal(fl.pending('upload')[0].aborted, 0, 'moving the element aborted its upload');
  assert.equal(stateOf(el, 'a.txt'), 'sending', 'moving the element lost its list');
});

test('wc upload: a file name someone else typed is shown as text, not markup', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-file-upload', fl.client);
  const name = '<b>Ana</b><em onclick="x">e</em><script>1</script>"q" \u00e9\u202e';
  await drop(el, [file(name)]);
  assert.equal(el.shadowRoot.querySelector('li b, li em, li script')?.tagName ?? null, null, 'a name was read as markup');
  assert.equal(el.shadowRoot.querySelector('[part="name"]').textContent, name);
});

// The single-file uploader.
async function pick(el, f) {
  const input = el.shadowRoot.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: [f], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}
const statusOf = (el) => el.shadowRoot.querySelector('[role="status"]').textContent;

test('wc uploader: a second file picked while one uploads is not sent', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-uploader', fl.client);
  await pick(el, file('a.txt'));
  await pick(el, file('b.txt'));
  assert.equal(fl.pending('upload').length, 1, 'two uploads went out at once');
});

test('wc uploader: after an upload answers, the next file is sent', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-uploader', fl.client);
  await pick(el, file('a.txt'));
  await answer(fl.pending('upload')[0], uploaded('a.txt'));
  assert.equal(statusOf(el), 'Uploaded a.txt');
  await pick(el, file('b.txt'));
  assert.equal(fl.pending('upload').length, 2, 'the uploader stayed busy after its upload finished');
});

test('wc uploader: an upload that answers after the uploader is gone reports nothing', async () => {
  let reported = 0;
  const fl = fakeClient();
  const el = await mount('filelayer-uploader', fl.client);
  el.addEventListener('filelayer-uploaded', () => { reported++; });
  await pick(el, file('a.txt'));
  el.remove();
  await settle();
  await answer(fl.pending('upload')[0], uploaded('a.txt'));
  assert.equal(reported, 0, 'filelayer-uploaded was sent after the uploader was gone');
});

test('wc uploader: a file name is shown as text, not markup', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-uploader', fl.client);
  await pick(el, file('<b id="x">a</b>.txt'));
  assert.equal(el.shadowRoot.querySelector('#x') === null, true, 'the file name was rendered as markup');
  assert.equal(statusOf(el), 'Uploading <b id="x">a</b>.txt');
});

test('wc uploader: leaving the page aborts the upload in flight', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-uploader', fl.client);
  await pick(el, file('a.txt'));
  el.remove();
  await settle();
  assert.equal(fl.pending('upload')[0].aborted, 1, 'the upload went on after the uploader was gone');
  await fail(fl.pending('upload')[0], new DOMException('aborted', 'AbortError'));
});

test('wc uploader: moving the element aborts nothing, and its answer is still shown', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-uploader', fl.client);
  await pick(el, file('a.txt'));
  const other = document.createElement('section');
  document.body.append(other);
  other.append(el);
  await settle();
  assert.equal(fl.pending('upload')[0].aborted, 0, 'moving the uploader aborted its upload');
  await answer(fl.pending('upload')[0], uploaded('a.txt'));
  assert.equal(statusOf(el), 'Uploaded a.txt');
});

// The share dialog.
const share = (id, extra = {}) => ({ id, kind: 'link', fileId: 'f1', expiresAt: '2030-01-01T00:00:00Z', maxDownloads: null, downloadCount: 0, createdBy: 'u1', createdAt: '2026-12-29T00:00:00Z', revokedAt: null, active: true, ...extra });
const dialogOf = (fl, fileId = 'f1', extra = {}) => mount('filelayer-share-dialog', fl.client, { 'file-id': fileId, open: '', ...extra });
const moveTo = async (el, fileId) => { el.setAttribute('file-id', fileId); await settle(); };
const closeIt = async (el) => { el.removeAttribute('open'); await settle(); };
const q = (el, sel) => el.shadowRoot.querySelector(sel);

test('wc share: a double click creates one link, not two', async () => {
  const fl = fakeClient();
  const el = await dialogOf(fl);
  await answer(fl.pending('shares')[0], []);
  const create = byText(el, 'button', 'Create link');
  create.click();
  create.click();
  await settle();
  assert.equal(fl.pending('share').length, 1);
});

test('wc share: a revoke clicked while a link is being created does nothing', async () => {
  const fl = fakeClient();
  const el = await dialogOf(fl);
  await answer(fl.pending('shares')[0], [share('s0')]);
  byText(el, 'button', 'Create link').click();
  byText(el, 'button', 'Revoke').click();
  await settle();
  assert.equal(fl.pending('share').length, 1);
  assert.equal(fl.pending('unshare').length, 0);
});

test('wc share: a list that answers late does not replace a newer one', async () => {
  const fl = fakeClient();
  const el = await dialogOf(fl);
  const first = fl.pending('shares')[0];
  await click(el, 'Create link');
  await answer(fl.pending('share')[0], share('s1', { url: 'https://example.test/s/secret' }));
  await answer(fl.pending('shares')[1], [share('s1')]);
  await answer(first, []);
  assert.equal(el.shadowRoot.textContent.includes('No links yet.'), false, 'the older, empty list replaced the newer one');
  assert.equal(Boolean(byText(el, 'button', 'Revoke')), true);
});

test('wc share: a link created for one file does not show its URL in the dialog of another', async () => {
  const fl = fakeClient();
  const el = await dialogOf(fl, 'f1');
  await answer(fl.pending('shares')[0], []);
  await click(el, 'Create link');
  await moveTo(el, 'f2');
  await answer(fl.pending('share')[0], share('s1', { url: 'https://example.test/s/secret-of-f1' }));
  assert.equal(q(el, '#fl-share-url') === null, true, "f1's new link is shown in f2's dialog");
});

test('wc share: a list that answers after the dialog closed is not kept', async () => {
  const fl = fakeClient();
  const el = await dialogOf(fl);
  const late = fl.pending('shares')[0];
  await closeIt(el);
  await answer(late, [share('s1')]);
  assert.equal(Boolean(byText(el, 'button', 'Revoke')), false, 'a list answered after closing is in the closed dialog');
});

test('wc share: closing the dialog forgets the link URL shown once', async () => {
  const fl = fakeClient();
  const el = await dialogOf(fl);
  await answer(fl.pending('shares')[0], []);
  await click(el, 'Create link');
  await answer(fl.pending('share')[0], share('s1', { url: 'https://example.test/s/secret' }));
  await answer(fl.pending('shares')[1], [share('s1')]);
  await closeIt(el);
  assert.equal(q(el, '#fl-share-url') === null, true, 'the URL is still held by the closed dialog');
  assert.equal(el.shadowRoot.textContent.includes('secret'), false, 'the URL is still in the closed dialog');
});

test("wc share: a revoke that ends after the dialog moved to another file does not load the old file's links there", async () => {
  const fl = fakeClient();
  const el = await dialogOf(fl, 'f1');
  await answer(fl.pending('shares')[0], [share('s0')]);
  await click(el, 'Revoke');
  await moveTo(el, 'f2');
  await answer(fl.pending('unshare')[0], undefined);
  assert.equal(fl.pending('shares').filter((c) => c.args[0] === 'f1').length, 1, "f1's links were asked for again, into f2's dialog");
  assert.equal(fl.pending('shares').length, 2, "f1's revoke asked for a list again in f2's dialog");
});

test('wc share: a second submit from a script while a link is being created creates nothing', async () => {
  const fl = fakeClient();
  const el = await dialogOf(fl);
  await answer(fl.pending('shares')[0], []);
  const form = q(el, 'form');
  form.requestSubmit();
  form.requestSubmit();
  await settle();
  assert.equal(fl.pending('share').length, 1);
});

test("wc share: an error of the old file's list is not shown in the new file's dialog", async () => {
  const fl = fakeClient();
  const el = await dialogOf(fl, 'f1');
  const old = fl.pending('shares')[0];
  await moveTo(el, 'f2');
  await fail(old, new Error('the old list failed'));
  assert.equal(q(el, '[role="alert"]') === null, true, "f1's error is shown in f2's dialog");
});

test("wc share: an action of the old file that fails after the dialog moved does not show its error in the new file's dialog", async () => {
  const fl = fakeClient();
  const el = await dialogOf(fl, 'f1');
  await answer(fl.pending('shares')[0], []);
  await click(el, 'Create link');
  await moveTo(el, 'f2');
  await fail(fl.pending('share')[0], new Error('f1 share failed'));
  assert.equal(q(el, '[role="alert"]') === null, true, "f1's error is shown in f2's dialog");
});

test('wc share: a file name someone else typed is shown as text, not markup', async () => {
  const fl = fakeClient();
  const name = '<b>Ana</b><em onclick="x">e</em><script>1</script></td>\r\n"q" \u00e9\u202e';
  const el = await dialogOf(fl, 'f1', { 'file-name': name });
  assert.equal(el.shadowRoot.querySelector('b, em, script')?.tagName ?? null, null, 'a name was read as markup');
  assert.equal(q(el, 'h2').textContent, `Share ${name}`);
});

test('wc share: closing the dialog by hand removes open and says so once', async () => {
  const fl = fakeClient();
  const el = await dialogOf(fl);
  const got = [];
  el.addEventListener('filelayer-open-change', (e) => got.push(e.detail));
  q(el, 'dialog').close();
  await settle();
  assert.equal(el.hasAttribute('open'), false);
  assert.deepEqual(got, [{ open: false }]);
});

// The audit log.
const event = (id, extra = {}) => ({ id, at: '2026-12-29T00:00:00Z', action: 'file.download', decision: 'allow', reason: null, actor: 'u1', workspace: 'w1', fileId: 'f1', shareId: null, uploadId: null, private: false, external: false, ...extra });
const rows = (el) => el.shadowRoot.querySelectorAll('tbody tr').length;

test('wc audit: a double click on Load more asks for the next page once', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-audit-log', fl.client);
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: 'c1' });
  const more = byText(el, 'button', 'Load more');
  more.click();
  more.click();
  await settle();
  assert.equal(fl.pending('audit.list').length, 2);
});

test('wc audit: the next page asked for twice by a script, before the first answers, is asked for once', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-audit-log', fl.client);
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: 'c1' });
  void el.page('c1');
  void el.page('c1');
  await settle();
  assert.equal(fl.pending('audit.list').length, 2);
});

test('wc audit: a page of the old filters, answering after they changed, is not added to the new list', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-audit-log', fl.client);
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: 'c1' });
  await click(el, 'Load more');
  const oldPage = fl.pending('audit.list')[1];
  await click(el, 'Filter');
  await answer(fl.pending('audit.list')[2], { events: [event('n1')], nextCursor: null });
  await answer(oldPage, { events: [event('old2')], nextCursor: null });
  assert.equal(rows(el), 1, 'a page of the old filters was appended to the new list');
});

test('wc audit: after one page has loaded, Load more loads the next', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-audit-log', fl.client);
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: 'c1' });
  await click(el, 'Load more');
  await answer(fl.pending('audit.list')[1], { events: [event('e2')], nextCursor: 'c2' });
  await click(el, 'Load more');
  assert.equal(fl.pending('audit.list').length, 3, 'the second Load more asked for nothing');
});

test('wc audit: when the first page of new filters fails, nothing of the old list or its cursor stays', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-audit-log', fl.client);
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: 'c1' });
  await click(el, 'Filter');
  await fail(fl.pending('audit.list')[1], new Error('the new page failed'));
  assert.equal(rows(el), 0, 'rows of the old filters are shown under the new ones');
  assert.equal(Boolean(byText(el, 'button', 'Load more')), false, "Load more would send the old filters' cursor with the new filters");
});

test('wc audit: a page of the old filters that fails after they changed does not show its error', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-audit-log', fl.client);
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: 'c1' });
  await click(el, 'Load more');
  const oldPage = fl.pending('audit.list')[1];
  await click(el, 'Filter');
  await answer(fl.pending('audit.list')[2], { events: [event('n1')], nextCursor: null });
  await fail(oldPage, new Error('old page failed'));
  assert.equal(el.shadowRoot.querySelector('[role="alert"]') === null, true, "the old filters' error is shown under the new ones");
});

test('wc audit: a new file-id drops the page asked for under the old one', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-audit-log', fl.client, { 'file-id': 'f1' });
  const old = fl.pending('audit.list')[0];
  el.setAttribute('file-id', 'f2');
  await settle();
  await answer(fl.pending('audit.list')[1], { events: [event('n1', { fileId: 'f2' })], nextCursor: null });
  await answer(old, { events: [event('o1'), event('o2')], nextCursor: null });
  assert.equal(rows(el), 1, "f1's events are shown for f2");
  assert.equal(fl.pending('audit.list')[1].args[0].fileId, 'f2');
});

test('wc audit: a user id, a file id and a reason are shown as text, not markup', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-audit-log', fl.client);
  const bad = '<b>Ana</b><em onclick="x">e</em><script>1</script>';
  await answer(fl.pending('audit.list')[0], { events: [event('e1', { actor: bad, fileId: bad, reason: bad, decision: 'deny' })], nextCursor: null });
  assert.equal(el.shadowRoot.querySelector('b, em, script')?.tagName ?? null, null, 'an id or a reason was read as markup');
  assert.equal(el.shadowRoot.querySelector('tbody tr').textContent.split(bad).length, 4);
});

test('wc audit: a string from renderUser is shown as text, not markup', async () => {
  const fl = fakeClient();
  const el = document.createElement('filelayer-audit-log');
  el.client = fl.client;
  el.renderUser = (id) => `<b>${id}</b>`;
  document.body.append(el);
  await settle();
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: null });
  assert.equal(el.shadowRoot.querySelector('b')?.tagName ?? null, null, 'renderUser was read as markup');
});

// The access list.
const fo = (id, extra = {}) => ({ id, name: `${id}.pdf`, size: 2048, contentType: 'application/pdf', state: 'ready', access: 'workspace', workspace: 'w1', uploadedBy: 'u1', version: 1, metadata: {}, createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', ...extra });
const selectOf = (el, id) => el.shadowRoot.querySelector(`tr[data-file="${id}"] select`);
const rowText = (el, id) => el.shadowRoot.querySelector(`tr[data-file="${id}"]`)?.textContent ?? '';
async function choose(el, id, value) {
  const sel = selectOf(el, id);
  sel.value = value;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}
async function accessList(attrs = {}, files = [fo('f1')], nextCursor = null) {
  const fl = fakeClient();
  const el = await mount('filelayer-access-list', fl.client, attrs);
  await answer(fl.pending('list')[0], { files, nextCursor });
  return { fl, el };
}
const mineBox = async (el) => { el.shadowRoot.querySelector('#fl-access-mine').click(); await settle(); };

test('wc access: a second change to the same file is not sent while the first is out', async () => {
  const { fl, el } = await accessList();
  await choose(el, 'f1', 'public');
  assert.equal(fl.pending('setAccess').length, 1);
  // The control is disabled; a script can still change it and send the event.
  const sel = selectOf(el, 'f1');
  sel.disabled = false;
  await choose(el, 'f1', 'workspace');
  selectOf(el, 'f1').disabled = false;
  await choose(el, 'f1', 'public');
  assert.equal(fl.pending('setAccess').length, 1, 'a second setAccess went out while the first was unanswered');
});

test('wc access: the control is disabled while its change is out', async () => {
  const { el } = await accessList();
  await choose(el, 'f1', 'public');
  assert.equal(selectOf(el, 'f1').disabled, true);
});

test('wc access: making a file private asks first, and sends nothing until confirmed', async () => {
  const { fl, el } = await accessList();
  await choose(el, 'f1', 'private');
  assert.equal(fl.pending('setAccess').length, 0, 'private was sent without asking');
  assert.equal(rowText(el, 'f1').includes("closes the file's share links"), true);
  await click(el, 'Make private');
  assert.equal(fl.pending('setAccess').length, 1);
  await answer(fl.pending('setAccess')[0], fo('f1', { access: 'private', openLinks: 0, updatedAt: '2026-12-30T00:00:00.000Z' }));
  assert.equal(selectOf(el, 'f1').value, 'private');
  assert.equal(rowText(el, 'f1').includes('Share links still open: 0.'), true);
});

test('wc access: a clear refusal goes back to the value before, and does not read the file again', async () => {
  const { fl, el } = await accessList();
  await choose(el, 'f1', 'public');
  await fail(fl.pending('setAccess')[0], new FilelayerError('public_access_disabled'));
  assert.equal(selectOf(el, 'f1').value, 'workspace');
  assert.equal(rowText(el, 'f1').includes('does not allow public files'), true);
  assert.equal(fl.pending('get').length, 0, 'a refusal with a code was read again as if it might have been applied');
});

test('wc access: a change that failed without an answer reads the file again and shows what it says', async () => {
  const { fl, el } = await accessList();
  await choose(el, 'f1', 'public');
  await fail(fl.pending('setAccess')[0], new TypeError('Failed to fetch'));
  assert.equal(fl.pending('get').length, 1, 'the file was not read again after a failure that may have applied');
  assert.equal(selectOf(el, 'f1').disabled, true, 'the file took a change while its read was out');
  await answer(fl.pending('get')[0], fo('f1', { access: 'public', updatedAt: '2026-12-30T00:00:00.000Z' }));
  assert.equal(selectOf(el, 'f1').value, 'public');
});

test('wc access: when the read after a failure fails too, the row says Unknown, not the old value', async () => {
  const { fl, el } = await accessList();
  await choose(el, 'f1', 'public');
  await fail(fl.pending('setAccess')[0], new FilelayerError('internal'));
  await fail(fl.pending('get')[0], new TypeError('Failed to fetch'));
  assert.equal(selectOf(el, 'f1') === null, true, 'the old value is still offered as the current one');
  assert.equal(rowText(el, 'f1').includes('Unknown'), true);
});

test('wc access: a list read before a change and delivered after it does not undo it', async () => {
  const { fl, el } = await accessList({ me: 'u1' });
  await choose(el, 'f1', 'public');
  await mineBox(el);
  await answer(fl.pending('setAccess')[0], fo('f1', { access: 'public', updatedAt: '2026-12-30T00:00:00.000Z' }));
  await answer(fl.pending('list')[1], { files: [fo('f1')], nextCursor: null });
  assert.equal(selectOf(el, 'f1').value, 'public', 'the older list replaced the newer answer of the change');
});

test('wc access: on the same updatedAt, the answer of a change wins over a list page', async () => {
  const { fl, el } = await accessList({ me: 'u1' });
  await choose(el, 'f1', 'public');
  await mineBox(el);
  await answer(fl.pending('setAccess')[0], fo('f1', { access: 'public' }));
  await answer(fl.pending('list')[1], { files: [fo('f1')], nextCursor: null });
  assert.equal(selectOf(el, 'f1').value, 'public');
});

test('wc access: a page of the old filters that answers late is dropped', async () => {
  const fl = fakeClient();
  const el = await mount('filelayer-access-list', fl.client, { me: 'u1' });
  await mineBox(el);
  await answer(fl.pending('list')[1], { files: [fo('mine')], nextCursor: null });
  await answer(fl.pending('list')[0], { files: [fo('other')], nextCursor: null });
  assert.equal(selectOf(el, 'other') === null, true, "the old filters' page was added to the new list");
});

test('wc access: new filters clear the old list even if their first page fails', async () => {
  const { fl, el } = await accessList({ me: 'u1' });
  await mineBox(el);
  await fail(fl.pending('list')[1], new TypeError('Failed to fetch'));
  assert.equal(selectOf(el, 'f1') === null, true, 'a file of the old filters is still listed');
});

test('wc access: a change that answers after the list is gone reports nothing', async () => {
  let reported = 0;
  const { fl, el } = await accessList();
  el.addEventListener('filelayer-access-changed', () => { reported++; });
  await choose(el, 'f1', 'public');
  el.remove();
  await settle();
  await answer(fl.pending('setAccess')[0], fo('f1', { access: 'public', updatedAt: '2026-12-30T00:00:00.000Z' }));
  assert.equal(reported, 0, 'filelayer-access-changed was sent after the element was gone');
});

test('wc access: a short page with a cursor is not the end', async () => {
  const { el } = await accessList({ 'page-size': 50 }, [fo('f1')], 'c2');
  assert.equal(Boolean(byText(el, 'button', 'Load more')), true);
});

test('wc access: coming back to the tab reads the list again, and after leaving it does not', async () => {
  const { fl, el } = await accessList();
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  assert.equal(fl.pending('list').length, 2);
  el.remove();
  await settle();
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  assert.equal(fl.pending('list').length, 2, 'an element no longer in the page read the list again');
});

test('wc access: a file name and a user id are shown as text, not markup', async () => {
  const { el } = await accessList({}, [fo('f1', { name: '<b id="x">a</b>.pdf', uploadedBy: '<i id="y">u</i>' })]);
  assert.equal(el.shadowRoot.querySelector('#x') === null, true, 'the file name was rendered as markup');
  assert.equal(el.shadowRoot.querySelector('#y') === null, true, 'the user id was rendered as markup');
});

// h(), the one way the elements build the DOM.
test('wc: an on* attribute takes only a function, never a string the browser would run', () => {
  assert.throws(() => h('button', { onclick: 'alert(1)' }), TypeError);
  assert.throws(() => h('img', { onerror: 'x' }), TypeError);
  const b = h('button', { onclick: () => {} }, 'ok');
  assert.equal(b.getAttribute('onclick'), null);
});

// Properties a page sets before the module has loaded. The element is then a
// plain HTMLElement: the value lands on it as its own property, and it must
// still reach the element once it is defined. Found in Chrome, not by these
// tests: a class field for renderUser overwrote it with undefined.
test('wc: client and renderUser set before the element is defined are kept', async () => {
  const { FilelayerAuditLog } = await loadElement('audit-log');
  const fl = fakeClient();
  const el = document.createElement('wc-late-audit-log');
  el.client = fl.client;
  el.renderUser = (id) => `USER(${id})`;
  document.body.append(el);
  customElements.define('wc-late-audit-log', class extends FilelayerAuditLog {});
  await settle();
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: null });
  assert.equal(el.shadowRoot.querySelector('tbody').textContent.includes('USER(u1)'), true, 'renderUser set before the element was defined was lost');
  // Changed later: it goes through the element's setter, which repaints, not onto the old own property.
  el.renderUser = (id) => `PERSON(${id})`;
  assert.equal(el.shadowRoot.querySelector('tbody').textContent.includes('PERSON(u1)'), true, 'a renderUser changed after an early one did not repaint');
});

test('wc: renderUser set after the list is shown repaints it', async () => {
  const { el } = await accessList();
  el.renderUser = (id) => `USER(${id})`;
  assert.equal(rowText(el, 'f1').includes('USER(u1)'), true, 'a new renderUser was not used until something else repainted');
});
