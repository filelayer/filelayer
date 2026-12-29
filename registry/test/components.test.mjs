// Two of anything at once, for the share dialog and the audit log (D210 asks
// every component that changes or shows state to answer "what if two arrive
// together?"). Each test is matched by a guard in test/harness.mjs SABOTAGE,
// and test/sabotage.mjs checks that removing the guard makes it fail.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { fakeClient, load } from './harness.mjs';

const { ShareDialog } = await load('share-dialog');
const { AuditLog } = await load('audit-log');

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
