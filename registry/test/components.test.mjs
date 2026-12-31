// Two of anything at once, for the share dialog and the audit log (D210 asks
// every component that changes or shows state to answer "what if two arrive
// together?"). Each test is matched by a guard in test/harness.mjs SABOTAGE,
// and test/sabotage.mjs checks that removing the guard makes it fail.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { FilelayerError } from 'filelayer/client';
import { fakeClient, load } from './harness.mjs';

const { ShareDialog } = await load('share-dialog');
const { AuditLog } = await load('audit-log');
const { FileUpload } = await load('file-upload');
const { AccessList } = await load('access-list');
const { FilelayerUploader } = await load('filelayer-uploader');

const share = (id, extra = {}) => ({ id, kind: 'link', fileId: 'f1', expiresAt: '2030-01-01T00:00:00Z', maxDownloads: null, downloadCount: 0, createdBy: 'u1', createdAt: '2026-12-29T00:00:00Z', revokedAt: null, active: true, ...extra });
const event = (id) => ({ id, at: '2026-12-29T00:00:00Z', action: 'file.download', decision: 'allow', reason: null, actor: 'u1', workspace: 'w1', fileId: 'f1', shareId: null, uploadId: null, private: false, external: false });

// Unmounted after each test even when it fails, so a failure is reported as
// that test's and leaves nothing behind for the next one.
const mounted = [];
afterEach(async () => { while (mounted.length) await act(async () => mounted.pop().unmount()); document.body.innerHTML = ''; });

async function mount(element) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  mounted.push(root);
  await act(async () => root.render(element));
  return { host, rerender: (e) => act(async () => root.render(e)) };
}
const answer = (call, value) => act(async () => call.resolve(value));
const byText = (host, tag, text) => [...host.querySelectorAll(tag)].find((e) => e.textContent.trim() === text);

test('share: a double click creates one link, not two', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(ShareDialog, { fileId: 'f1', open: true, onOpenChange() {}, client: fl.client }));
  await answer(fl.pending('shares')[0], []);
  const create = byText(ui.host, 'button', 'Create link');
  await act(async () => { create.click(); create.click(); });
  assert.equal(fl.pending('share').length, 1);
});

test('share: a revoke clicked while a link is being created does nothing', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(ShareDialog, { fileId: 'f1', open: true, onOpenChange() {}, client: fl.client }));
  await answer(fl.pending('shares')[0], [share('s0')]);
  await act(async () => { byText(ui.host, 'button', 'Create link').click(); byText(ui.host, 'button', 'Revoke').click(); });
  assert.equal(fl.pending('share').length, 1);
  assert.equal(fl.pending('unshare').length, 0);
});

test('share: a list that answers late does not replace a newer one', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(ShareDialog, { fileId: 'f1', open: true, onOpenChange() {}, client: fl.client }));
  const first = fl.pending('shares')[0];
  await act(async () => byText(ui.host, 'button', 'Create link').click());
  await answer(fl.pending('share')[0], share('s1', { url: 'https://example.test/s/secret' }));
  // The list asked for after the new link answers first, then the one asked for on opening.
  await answer(fl.pending('shares')[1], [share('s1')]);
  await answer(first, []);
  assert.equal(ui.host.textContent.includes('No links yet.'), false, 'the older, empty list replaced the newer one');
  assert.equal(Boolean(byText(ui.host, 'button', 'Revoke')), true);
});

test('share: a link created for one file does not show its URL in the dialog of another', async () => {
  const fl = fakeClient();
  const props = { open: true, onOpenChange() {}, client: fl.client };
  const ui = await mount(createElement(ShareDialog, { ...props, fileId: 'f1' }));
  await answer(fl.pending('shares')[0], []);
  await act(async () => byText(ui.host, 'button', 'Create link').click());
  await ui.rerender(createElement(ShareDialog, { ...props, fileId: 'f2' }));
  await answer(fl.pending('share')[0], share('s1', { url: 'https://example.test/s/secret-of-f1' }));
  // A boolean, not the element: printing a DOM node in a failed assertion's diff runs out of memory.
  assert.equal(ui.host.querySelector('#fl-share-url') === null, true, "f1's new link is shown in f2's dialog");
});

test('share: a list that answers after the dialog closed is not kept', async () => {
  const fl = fakeClient();
  const props = { fileId: 'f1', onOpenChange() {}, client: fl.client };
  const ui = await mount(createElement(ShareDialog, { ...props, open: true }));
  const late = fl.pending('shares')[0];
  await ui.rerender(createElement(ShareDialog, { ...props, open: false }));
  await answer(late, [share('s1')]);
  assert.equal(Boolean(byText(ui.host, 'button', 'Revoke')), false, 'a list answered after closing is in the closed dialog');
});

test('share: closing the dialog forgets the link URL shown once', async () => {
  const fl = fakeClient();
  const props = { fileId: 'f1', onOpenChange() {}, client: fl.client };
  const ui = await mount(createElement(ShareDialog, { ...props, open: true }));
  await answer(fl.pending('shares')[0], []);
  await act(async () => byText(ui.host, 'button', 'Create link').click());
  await answer(fl.pending('share')[0], share('s1', { url: 'https://example.test/s/secret' }));
  await answer(fl.pending('shares')[1], [share('s1')]);
  await ui.rerender(createElement(ShareDialog, { ...props, open: false }));
  assert.equal(ui.host.querySelector('#fl-share-url') === null, true, 'the URL is still held by the closed dialog, to be painted on the next open');
});

test("share: a revoke that ends after the dialog moved to another file does not load the old file's links there", async () => {
  const fl = fakeClient();
  const props = { open: true, onOpenChange() {}, client: fl.client };
  const ui = await mount(createElement(ShareDialog, { ...props, fileId: 'f1' }));
  await answer(fl.pending('shares')[0], [share('s0')]);
  await act(async () => byText(ui.host, 'button', 'Revoke').click());
  await ui.rerender(createElement(ShareDialog, { ...props, fileId: 'f2' }));
  await answer(fl.pending('unshare')[0], undefined);
  assert.equal(fl.pending('shares').filter((c) => c.args[0] === 'f1').length, 1, "f1's links were asked for again, into f2's dialog");
});

test("share: an error of the old file's list is not shown in the new file's dialog", async () => {
  const fl = fakeClient();
  const props = { open: true, onOpenChange() {}, client: fl.client };
  const ui = await mount(createElement(ShareDialog, { ...props, fileId: 'f1' }));
  const old = fl.pending('shares')[0];
  await ui.rerender(createElement(ShareDialog, { ...props, fileId: 'f2' }));
  await act(async () => old.reject(new Error('the old list failed')));
  assert.equal(ui.host.querySelector('[role="alert"]') === null, true, "f1's error is shown in f2's dialog");
});

test('audit: a double click on Load more asks for the next page once', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(AuditLog, { client: fl.client }));
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: 'c1' });
  const more = byText(ui.host, 'button', 'Load more');
  await act(async () => { more.click(); more.click(); });
  assert.equal(fl.pending('audit.list').length, 2);
});

test('audit: a page of the old filters, answering after they changed, is not added to the new list', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(AuditLog, { client: fl.client }));
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: 'c1' });
  await act(async () => byText(ui.host, 'button', 'Load more').click());
  const oldPage = fl.pending('audit.list')[1];
  await act(async () => byText(ui.host, 'button', 'Filter').click());
  await answer(fl.pending('audit.list')[2], { events: [event('n1')], nextCursor: null });
  await answer(oldPage, { events: [event('old2')], nextCursor: null });
  assert.equal(ui.host.querySelectorAll('tbody tr').length, 1, 'a page of the old filters was appended to the new list');
});

test('audit: after one page has loaded, Load more loads the next', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(AuditLog, { client: fl.client }));
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: 'c1' });
  await act(async () => byText(ui.host, 'button', 'Load more').click());
  await answer(fl.pending('audit.list')[1], { events: [event('e2')], nextCursor: 'c2' });
  await act(async () => byText(ui.host, 'button', 'Load more').click());
  assert.equal(fl.pending('audit.list').length, 3, 'the second Load more asked for nothing');
});

test('audit: when the first page of new filters fails, nothing of the old list or its cursor stays', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(AuditLog, { client: fl.client }));
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: 'c1' });
  await act(async () => byText(ui.host, 'button', 'Filter').click());
  await act(async () => fl.pending('audit.list')[1].reject(new Error('the new page failed')));
  assert.equal(ui.host.querySelectorAll('tbody tr').length, 0, 'rows of the old filters are shown under the new ones');
  assert.equal(Boolean(byText(ui.host, 'button', 'Load more')), false, "Load more would send the old filters' cursor with the new filters");
});

test("share: an action of the old file that fails after the dialog moved does not show its error in the new file's dialog", async () => {
  const fl = fakeClient();
  const props = { open: true, onOpenChange() {}, client: fl.client };
  const ui = await mount(createElement(ShareDialog, { ...props, fileId: 'f1' }));
  await answer(fl.pending('shares')[0], []);
  await act(async () => byText(ui.host, 'button', 'Create link').click());
  await ui.rerender(createElement(ShareDialog, { ...props, fileId: 'f2' }));
  await act(async () => fl.pending('share')[0].reject(new Error('f1 share failed')));
  assert.equal(ui.host.querySelector('[role="alert"]') === null, true, "f1's error is shown in f2's dialog");
});

test('audit: a page of the old filters that fails after they changed does not show its error', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(AuditLog, { client: fl.client }));
  await answer(fl.pending('audit.list')[0], { events: [event('e1')], nextCursor: 'c1' });
  await act(async () => byText(ui.host, 'button', 'Load more').click());
  const oldPage = fl.pending('audit.list')[1];
  await act(async () => byText(ui.host, 'button', 'Filter').click());
  await answer(fl.pending('audit.list')[2], { events: [event('n1')], nextCursor: null });
  await act(async () => oldPage.reject(new Error('old page failed')));
  assert.equal(ui.host.querySelector('[role="alert"]') === null, true, "the old filters' error is shown under the new ones");
});

const file = (name, size = 10) => new File([new Uint8Array(size)], name, { type: 'text/plain', lastModified: 1 });
async function drop(host, files) {
  const zone = host.querySelector('.border-dashed');
  const e = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: { files } });
  await act(async () => zone.dispatchEvent(e));
}
const uploaded = (name) => ({ id: `fil_${name}`, name });
const stateOf = (host, name) => [...host.querySelectorAll('li')].find((li) => li.textContent.includes(name))?.dataset.state;

// A file name or a user id can be text another person typed: another member of
// the workspace today, and an outside guest if guest uploads arrive. Wherever
// these components show a name, an id or a reason, it is text: no element comes
// out of it, and every character, quotes and line breaks included, is shown as given.
// No <img> in it: under a sabotage that reads it as markup, happy-dom would
// fetch the src. The check compares a tag name, not the element: an element in
// an assertion's message is printed whole and the run runs out of memory.
const HOSTILE = '<b>Ana</b><em onclick="x">e</em><script>1</script></td>\r\n"q" \u00e9\u202e';
const noMarkup = (host) => assert.equal(host.querySelector('b, em, script')?.tagName ?? null, null, 'a name was read as markup');

test('share: a file name someone else typed is shown as text, not markup', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(ShareDialog, { fileId: 'f1', fileName: HOSTILE, open: true, onOpenChange() {}, client: fl.client }));
  noMarkup(ui.host);
  assert.equal(ui.host.querySelector('h2').textContent, `Share ${HOSTILE}`);
});

test('audit: a user id, a file id and a reason are shown as text, not markup', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(AuditLog, { client: fl.client }));
  await answer(fl.pending('audit.list')[0], { events: [{ ...event('e1'), actor: `u:${HOSTILE}`, fileId: `f:${HOSTILE}`, decision: 'deny', reason: `r:${HOSTILE}` }], nextCursor: null });
  noMarkup(ui.host);
  const cells = [...ui.host.querySelectorAll('td')].map((td) => td.textContent);
  for (const want of [`u:${HOSTILE}`, `f:${HOSTILE}`, ` (r:${HOSTILE})`]) assert.ok(cells.some((c) => c.includes(want)), `${JSON.stringify(want)} is not shown as given`);
});

test('upload: the same file dropped twice at once uploads once', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(FileUpload, { client: fl.client }));
  const a = file('a.txt');
  await act(async () => {
    const zone = ui.host.querySelector('.border-dashed');
    for (let n = 0; n < 2; n++) {
      const e = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'dataTransfer', { value: { files: [a] } });
      zone.dispatchEvent(e);
    }
  });
  assert.equal(fl.pending('upload').length, 1);
});

test('upload: no more than concurrency files send at a time, and the next starts when one ends', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(FileUpload, { client: fl.client, concurrency: 2 }));
  await drop(ui.host, [file('a'), file('b'), file('c'), file('d')]);
  assert.equal(fl.pending('upload').length, 2, 'more than 2 started');
  await answer(fl.pending('upload')[0], uploaded('a'));
  assert.equal(fl.pending('upload').length, 3, 'the third did not start when the first ended');
});

test('upload: an upload that finishes after its cancel stays cancelled, and is not reported as uploaded', async () => {
  const fl = fakeClient();
  const got = [];
  const ui = await mount(createElement(FileUpload, { client: fl.client, onUploaded: (f) => got.push(f) }));
  await drop(ui.host, [file('a.txt')]);
  await act(async () => byText(ui.host, 'button', 'Cancel').click());
  assert.equal(fl.pending('upload')[0].aborted, 1);
  await answer(fl.pending('upload')[0], uploaded('a'));
  assert.equal(stateOf(ui.host, 'a.txt'), 'cancelled');
  assert.equal(got.length, 0, 'a cancelled upload was reported as uploaded');
});

test('upload: Retry clicked twice resumes once', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(FileUpload, { client: fl.client }));
  await drop(ui.host, [file('a.txt')]);
  await act(async () => fl.pending('upload')[0].reject(new Error('network')));
  const retry = byText(ui.host, 'button', 'Retry');
  await act(async () => { retry.click(); retry.click(); });
  assert.equal(fl.pending('resume').length, 1);
  assert.equal(fl.pending('resume')[0].args[0], 'up_0', 'the retry did not resume the same upload');
});

test("upload: a file added again after a cancel is a new upload, which the old upload's late answer does not finish", async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(FileUpload, { client: fl.client }));
  const a = file('a.txt');
  await drop(ui.host, [a]);
  await act(async () => byText(ui.host, 'button', 'Cancel').click());
  await drop(ui.host, [a]);
  assert.equal(fl.pending('upload').length, 2);
  await answer(fl.pending('upload')[0], uploaded('old'));
  assert.equal(stateOf(ui.host, 'a.txt'), 'sending', "the old upload's answer finished the new one");
});

test('upload: leaving the page aborts what is still sending', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(FileUpload, { client: fl.client }));
  await drop(ui.host, [file('a.txt')]);
  while (mounted.length) await act(async () => mounted.pop().unmount());
  assert.equal(fl.pending('upload')[0].aborted, 1);
});

test('upload: leaving the page starts nothing more of the queue', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(FileUpload, { client: fl.client, concurrency: 1 }));
  await drop(ui.host, [file('a.txt'), file('b.txt')]);
  while (mounted.length) await act(async () => mounted.pop().unmount());
  await act(async () => fl.pending('upload')[0].reject(new DOMException('aborted', 'AbortError')));
  assert.equal(fl.pending('upload').length, 1, 'a second upload started after the component was gone');
});

// The access list: who can read each file, and changing it.
const fo = (id, extra = {}) => ({ id, name: `${id}.pdf`, size: 2048, contentType: 'application/pdf', state: 'ready', access: 'workspace', workspace: 'w1', uploadedBy: 'u1', version: 1, metadata: {}, createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', ...extra });
const selectOf = (host, id) => host.querySelector(`tr[data-file="${id}"] select`);
const rowText = (host, id) => host.querySelector(`tr[data-file="${id}"]`)?.textContent ?? '';
async function choose(host, id, value) {
  const sel = selectOf(host, id);
  await act(async () => { sel.value = value; sel.dispatchEvent(new Event('change', { bubbles: true })); });
}
async function accessList(props = {}, files = [fo('f1')], nextCursor = null) {
  const fl = fakeClient();
  const ui = await mount(createElement(AccessList, { client: fl.client, ...props }));
  await answer(fl.pending('list')[0], { files, nextCursor });
  return { fl, ui };
}

test('access: a second change to the same file is not sent while the first is out', async () => {
  const { fl, ui } = await accessList();
  await choose(ui.host, 'f1', 'public');
  assert.equal(fl.pending('setAccess').length, 1);
  await choose(ui.host, 'f1', 'workspace');
  await choose(ui.host, 'f1', 'public');
  assert.equal(fl.pending('setAccess').length, 1, 'a second setAccess went out while the first was unanswered');
});

test('access: the control is disabled while its change is out', async () => {
  const { ui } = await accessList();
  await choose(ui.host, 'f1', 'public');
  assert.equal(selectOf(ui.host, 'f1').disabled, true);
});

test('access: making a file private asks first, and sends nothing until confirmed', async () => {
  const { fl, ui } = await accessList();
  await choose(ui.host, 'f1', 'private');
  assert.equal(fl.pending('setAccess').length, 0, 'private was sent without asking');
  assert.equal(rowText(ui.host, 'f1').includes("closes the file's share links"), true);
  await act(async () => byText(ui.host, 'button', 'Make private').click());
  assert.equal(fl.pending('setAccess').length, 1);
  await answer(fl.pending('setAccess')[0], fo('f1', { access: 'private', openLinks: 0, updatedAt: '2026-12-30T00:00:00.000Z' }));
  assert.equal(selectOf(ui.host, 'f1').value, 'private');
  assert.equal(rowText(ui.host, 'f1').includes('Share links still open: 0.'), true);
});

test('access: a clear refusal goes back to the value before, and does not read the file again', async () => {
  const { fl, ui } = await accessList();
  await choose(ui.host, 'f1', 'public');
  await act(async () => fl.pending('setAccess')[0].reject(new FilelayerError('public_access_disabled')));
  assert.equal(selectOf(ui.host, 'f1').value, 'workspace');
  assert.equal(rowText(ui.host, 'f1').includes('does not allow public files'), true);
  assert.equal(fl.pending('get').length, 0, 'a refusal with a code was read again as if it might have been applied');
});

test('access: a change that failed without an answer reads the file again and shows what it says', async () => {
  const { fl, ui } = await accessList();
  await choose(ui.host, 'f1', 'public');
  await act(async () => fl.pending('setAccess')[0].reject(new TypeError('Failed to fetch')));
  assert.equal(fl.pending('get').length, 1, 'the file was not read again after a failure that may have applied');
  assert.equal(selectOf(ui.host, 'f1').disabled, true, 'the file took a change while its read was out');
  await answer(fl.pending('get')[0], fo('f1', { access: 'public', updatedAt: '2026-12-30T00:00:00.000Z' }));
  assert.equal(selectOf(ui.host, 'f1').value, 'public');
});

test('access: when the read after a failure fails too, the row says Unknown, not the old value', async () => {
  const { fl, ui } = await accessList();
  await choose(ui.host, 'f1', 'public');
  await act(async () => fl.pending('setAccess')[0].reject(new FilelayerError('internal')));
  await act(async () => fl.pending('get')[0].reject(new TypeError('Failed to fetch')));
  assert.equal(selectOf(ui.host, 'f1') === null, true, 'the old value is still offered as the current one');
  assert.equal(rowText(ui.host, 'f1').includes('Unknown'), true);
});

test('access: a list read before a change and delivered after it does not undo it', async () => {
  const { fl, ui } = await accessList({ me: 'u1' });
  await choose(ui.host, 'f1', 'public');
  // New filters while the change is out: the new list was read before the change committed.
  await act(async () => ui.host.querySelector('#fl-access-mine').click());
  await answer(fl.pending('setAccess')[0], fo('f1', { access: 'public', updatedAt: '2026-12-30T00:00:00.000Z' }));
  await answer(fl.pending('list')[1], { files: [fo('f1')], nextCursor: null });
  assert.equal(selectOf(ui.host, 'f1').value, 'public', 'the older list replaced the newer answer of the change');
});

test('access: on the same updatedAt, the answer of a change wins over a list page', async () => {
  const { fl, ui } = await accessList({ me: 'u1' });
  await choose(ui.host, 'f1', 'public');
  await act(async () => ui.host.querySelector('#fl-access-mine').click());
  await answer(fl.pending('setAccess')[0], fo('f1', { access: 'public' }));
  await answer(fl.pending('list')[1], { files: [fo('f1')], nextCursor: null });
  assert.equal(selectOf(ui.host, 'f1').value, 'public');
});

test('access: a page of the old filters that answers late is dropped', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(AccessList, { client: fl.client, me: 'u1' }));
  await act(async () => ui.host.querySelector('#fl-access-mine').click());
  await answer(fl.pending('list')[1], { files: [fo('mine')], nextCursor: null });
  await answer(fl.pending('list')[0], { files: [fo('other')], nextCursor: null });
  assert.equal(selectOf(ui.host, 'other') === null, true, "the old filters' page was added to the new list");
});

test('access: new filters clear the old list even if their first page fails', async () => {
  const { fl, ui } = await accessList({ me: 'u1' });
  await act(async () => ui.host.querySelector('#fl-access-mine').click());
  await act(async () => fl.pending('list')[1].reject(new TypeError('Failed to fetch')));
  assert.equal(selectOf(ui.host, 'f1') === null, true, 'a file of the old filters is still listed');
});

test('access: a change that answers after the list is gone reports nothing', async () => {
  let reported = 0;
  const { fl, ui } = await accessList({ onChange: () => { reported++; } });
  await choose(ui.host, 'f1', 'public');
  while (mounted.length) await act(async () => mounted.pop().unmount());
  await act(async () => fl.pending('setAccess')[0].resolve(fo('f1', { access: 'public', updatedAt: '2026-12-30T00:00:00.000Z' })));
  assert.equal(reported, 0, 'onChange was called after the component was gone');
});

test('access: a short page with a cursor is not the end', async () => {
  const { ui } = await accessList({ pageSize: 50 }, [fo('f1')], 'c2');
  assert.equal(Boolean(byText(ui.host, 'button', 'Load more')), true);
});

test('access: coming back to the tab reads the list again', async () => {
  const { fl } = await accessList();
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(fl.pending('list').length, 2);
});

test('access: a file name and a user id are shown as text, not markup', async () => {
  const { ui } = await accessList({}, [fo('f1', { name: '<b id="x">a</b>.pdf', uploadedBy: '<i id="y">u</i>' })]);
  assert.equal(ui.host.querySelector('#x') === null, true, 'the file name was rendered as markup');
  assert.equal(ui.host.querySelector('#y') === null, true, 'the user id was rendered as markup');
});

// The single-file uploader.
async function pick(host, f) {
  const input = host.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: [f], configurable: true });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
}
const statusOf = (host) => host.querySelector('[role="status"]').textContent;

test('uploader: a second file picked while one uploads is not sent', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(FilelayerUploader, { client: fl.client }));
  await pick(ui.host, file('a.txt'));
  await pick(ui.host, file('b.txt'));
  assert.equal(fl.pending('upload').length, 1, 'two uploads went out at once');
});

test('uploader: after an upload answers, the next file is sent', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(FilelayerUploader, { client: fl.client }));
  await pick(ui.host, file('a.txt'));
  await answer(fl.pending('upload')[0], uploaded('a.txt'));
  assert.equal(statusOf(ui.host), 'Uploaded a.txt');
  await pick(ui.host, file('b.txt'));
  assert.equal(fl.pending('upload').length, 2, 'the uploader stayed busy after its upload finished');
});

test('uploader: an upload that answers after the uploader is gone reports nothing', async () => {
  let reported = 0;
  const fl = fakeClient();
  const ui = await mount(createElement(FilelayerUploader, { client: fl.client, onUploaded: () => { reported++; } }));
  await pick(ui.host, file('a.txt'));
  while (mounted.length) await act(async () => mounted.pop().unmount());
  await act(async () => fl.pending('upload')[0].resolve(uploaded('a.txt')));
  assert.equal(reported, 0, 'onUploaded was called after the uploader was gone');
});

test('uploader: a file name is shown as text, not markup', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(FilelayerUploader, { client: fl.client }));
  await pick(ui.host, file('<b id="x">a</b>.txt'));
  assert.equal(ui.host.querySelector('#x') === null, true, 'the file name was rendered as markup');
});

test('uploader: leaving the page aborts the upload in flight', async () => {
  const fl = fakeClient();
  const ui = await mount(createElement(FilelayerUploader, { client: fl.client }));
  await pick(ui.host, file('a.txt'));
  while (mounted.length) await act(async () => mounted.pop().unmount());
  assert.equal(fl.pending('upload')[0].aborted, 1, 'the upload went on after the uploader was gone');
  // Its rejection after the abort changes nothing and throws nothing.
  await act(async () => fl.pending('upload')[0].reject(new DOMException('aborted', 'AbortError')));
});
