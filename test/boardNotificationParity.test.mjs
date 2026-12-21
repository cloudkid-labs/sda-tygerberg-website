import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { buildBoardNotification } from '../src/worker/boardNotification.js';

const site = {
  name: 'Tygerberg SDA Church', origin: 'https://sdatygerberg.co.za',
  email: 'welkom@sdatygerberg.co.za', address: '54 Boston St, Boston, Cape Town, 7530',
};
const enquiry = {
  name: 'Jan <Visitor>', email: 'jan@example.org', phone: '',
  message: "A <question> & an answer.\r\nSecond line.", topic: 'Connect',
  submittedAt: '2026-12-21T12:34:56Z', recordId: 'example-consent-id',
};

// Output captured before moving the renderer into Core; keep the migration byte-exact.
const expected = [
  {
    "subject": "b49103dc27f81b654555ccb38466e35f7cc43b640c1eb266ca21887eceefa9ec",
    "text": "a607544b272f3f22377a15026d80b10afddd93fbad7acb132b1f48018d20da2f",
    "html": "82fa977c6bf74a900a065ce28eb1b7f72e9ec6258ceeeb4335237a52739dce2a"
  },
  {
    "subject": "b49103dc27f81b654555ccb38466e35f7cc43b640c1eb266ca21887eceefa9ec",
    "text": "9dc451638395f8285a1f227609e7526c932fb5d0d544c4fbcf44c4ae0c95fcb5",
    "html": "11f9b24420edfcdcaf3475d79f6eca22aff48acd04343f22de932841ec7e67a8"
  },
  {
    "subject": "b49103dc27f81b654555ccb38466e35f7cc43b640c1eb266ca21887eceefa9ec",
    "text": "97216e6bba9d11b336e7dd3cf021cff634ce58d495cd2058f4067fe09f85204c",
    "html": "e9c485379b59c6fcb8e368deaaeae6dbf4cc01eee16f8184d3cc51dc2c172aca"
  }
];

test('shared beige renderer preserves Tygerberg notification bytes', async () => {
  const variants = [
    site,
    { ...site, screenshots: [] },
    { ...site, screenshots: [{ path: '/images/login/step.png', label: 'Sign in & continue' }], loginPath: '/custom-login/' },
  ];
  for (const [i, variant] of variants.entries()) {
    const rendered = await buildBoardNotification(variant, enquiry);
    const hashes = Object.fromEntries(Object.entries(rendered)
      .map(([part, value]) => [part, createHash('sha256').update(value).digest('hex')]));
    assert.deepEqual(hashes, expected[i]);
  }
});
