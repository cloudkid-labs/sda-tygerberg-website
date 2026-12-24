// node --import ./test/register.mjs scripts/check-board-mail-browser.mjs <playwright/index.mjs>
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { signSession, handleMailSession } from '../src/worker/auth.ts';
import { handleInboxList, handleInboxMessage, handleInboxSent, handleInboxTrash, handleInboxDelete } from '../src/worker/inbox.ts';
import { r2Mock } from '../test/r2Mock.mjs';

assert.ok(process.argv[2]);
const { chromium } = await import(pathToFileURL(resolve(process.argv[2])).href);
const bundle = await build({
  stdin: {
    contents: `
      import { createRoot } from 'react-dom/client';
      import { LanguageProvider } from './src/context/LanguageContext';
      import { BoardMail } from './src/components/react/BoardMail';
      createRoot(document.querySelector('#app')).render(<LanguageProvider defaultLocale="en"><BoardMail /></LanguageProvider>);
    `,
    loader: 'tsx', resolveDir: resolve(import.meta.dirname, '..'),
  },
  bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
});
const origin = 'http://board-mail.test';
const sender = 'welkom@sdatygerberg.co.za';
const at = '2026-11-01T12:00:00.000Z';
const browser = await chromium.launch(process.env.BOARD_MAIL_CHROMIUM ? { executablePath: process.env.BOARD_MAIL_CHROMIUM } : {});
try {
  for (const isAdmin of [false, true]) {
    const account = isAdmin ? 'admin@example.test' : 'clerk@example.test';
    const bucket = r2Mock();
    const sentKey = (id) => `sent/2026/11/01/${at}-${id}.json`;
    const sent = (id, from, subject) => ({
      id, at, by: account, from, to: ['visitor@example.test'], subject,
      body: 'Synthetic mail', kind: 'compose', threadId: null, trashedAt: at,
    });
    await bucket.put(sentKey('delete'), JSON.stringify(sent('delete', sender, 'Delete fixture')));
    await bucket.put(sentKey('restore'), JSON.stringify(sent('restore', sender, 'Restore fixture')));
    await bucket.put(sentKey('different'), JSON.stringify(sent('different', 'kerk@sdatygerberg.co.za', 'Different mailbox')));
    const env = {
      SUBMISSIONS: bucket, SESSION_SECRET: 'fixture', BOARD_ALLOWED_EMAILS: account,
      BOARD_ADMIN_EMAILS: isAdmin ? account : 'super@example.test',
      BOARD_SEND_AS: `${account}=${sender}`, MAIL_SEND_FROM: `${sender},kerk@sdatygerberg.co.za`,
    };
    const session = await signSession(account, env.SESSION_SECRET);
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      assert.equal(url.origin, origin);
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="app"></div><script src="/app.js"></script>' });
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
      const handler = {
        '/api/mail/session': handleMailSession, '/api/mail/inbox': handleInboxList,
        '/api/mail/message': req.method() === 'DELETE' ? handleInboxDelete : handleInboxMessage,
        '/api/mail/sent': handleInboxSent, '/api/mail/trash': handleInboxTrash,
      }[url.pathname];
      assert.ok(handler, url.pathname);
      const res = await handler(new Request(url, { method: req.method(), headers: {
        Origin: req.headers()['origin'] ?? '', cookie: `__Host-kerkraad=${session}`,
      } }), env);
      return route.fulfill({ status: res.status, json: await res.json() });
    });
    await page.goto(origin);
    await page.getByRole('tab', { name: 'Trash', exact: true }).click();
    const card = (subject) => page.locator('li').filter({ hasText: subject });
    const deleteButton = card('Delete fixture').getByRole('button', { name: 'Delete', exact: true });
    await deleteButton.waitFor();
    if (!isAdmin) assert.equal(await card('Different mailbox').count(), 0);
    page.once('dialog', dialogue => dialogue.dismiss());
    await deleteButton.click();
    assert.ok(await bucket.get(sentKey('delete')));
    page.once('dialog', dialogue => dialogue.accept());
    await deleteButton.click();
    await card('Delete fixture').waitFor({ state: 'hidden' });
    assert.equal(await bucket.get(sentKey('delete')), null);
    await card('Restore fixture').getByRole('button', { name: 'Restore', exact: true }).click();
    await card('Restore fixture').waitFor({ state: 'hidden' });
    assert.equal((await (await bucket.get(sentKey('restore'))).json()).trashedAt, undefined);
    assert.ok(await bucket.get(sentKey('different')));
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Board Mail browser checks passed: clerk and admin, permanent delete, cancellation, restore and immediate Trash refresh.');
} finally { await browser.close(); }
