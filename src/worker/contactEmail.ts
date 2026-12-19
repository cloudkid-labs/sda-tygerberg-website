/// <reference types="@cloudflare/workers-types" />

import type { ContactTopic } from './contact';
import { boardNotificationUrl, renderBoardNotification } from '@cloudkid-labs/sda-church-site-core/board-notification';

export type ContactEmailEnv = {
  /**
   * The `send_email` binding declared in wrangler.jsonc. Absent when the
   * deploy carries no `send_email` binding, so the code treats a missing
   * binding as "email not configured" rather than crashing.
   */
  EMAIL?: SendEmail;
  /** The site's static assets, without a public Worker subrequest. */
  ASSETS?: Fetcher;
  /**
   * Where enquiries land. A **verified destination address** on the Cloudflare
   * account — sends to those are free on every plan and skip the sending quota
   * entirely (C-31).
   *
   * Currently a committed var rather than a Worker secret, which is a temporary
   * decision recorded in docs/adr/0001-hardcode-contact-addresses.md. This code
   * does not care which it is; do not add anything here that assumes either.
   */
  CONTACT_EMAIL_TO?: string;
  /**
   * The From address, DKIM-aligned by the domain's `cf-bounce` records and
   * listed in the binding's `allowed_sender_addresses`.
   */
  CONTACT_EMAIL_FROM?: string;
  /**
   * Optional blind copy — a church-controlled archive inbox. Unset means no BCC.
   *
   * Must *also* be a verified destination address and listed in the
   * `send_email` fence: the free path verifies every recipient, so an unverified
   * BCC fails the whole send rather than quietly dropping the copy (C-31).
   */
  CONTACT_EMAIL_BCC?: string;
};

/**
 * Topic labels for the existing Afrikaans archive copy.
 *
 * Deliberately not in `src/data/` with the site copy: that module is part of
 * the client i18n bundle, and importing it here would pull React-side copy into
 * the Worker for the sake of two words. This text is never rendered on the site.
 */
const TOPIC_LABELS: Record<ContactTopic, string> = {
  connect: 'Verbind',
  'bible-study': 'Bybelstudie',
};

/**
 * Strips anything that could break out of a header line, then clamps.
 *
 * `name` is only length-checked on the way in, so it can still hold a CR or LF
 * and a raw one in the subject is header injection. The platform encodes
 * headers itself; this is the belt to that braces — CONCERNS.md C-32.
 */
function headerSafe(value: string, max: number): string {
  const flattened = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flattened.length > max ? `${flattened.slice(0, max - 1)}…` : flattened;
}

/** The enquiry as the church archive keeps it. Plain text — no styling to get wrong. */
function body(fields: Record<string, string>, submittedAt: string, recordId?: string): string {
  const lines = [
    'Nuwe navraag vanaf die webwerf.',
    '',
    `Onderwerp: ${TOPIC_LABELS[fields.topic as ContactTopic] ?? fields.topic}`,
    `Naam: ${fields.name}`,
    `E-pos: ${fields.email || '(nie verskaf nie)'}`,
    `Telefoon: ${fields.phone || '(nie verskaf nie)'}`,
    '',
    'Boodskap:',
    fields.message || '(geen boodskap nie)',
    '',
    '—',
    // POPIA consent has to be demonstrable after the fact, and this inbox is
    // the only place the submission survives — C-20.
    'Toestemming gegee: ja',
    `Ontvang: ${submittedAt}`,
    // Ties this mail to the object in the consent bucket. Omitted rather than
    // printed empty when the bucket is unbound, so the line never implies a
    // stored record that does not exist.
    ...(recordId ? [`Toestemmingsrekord: ${recordId}`] : []),
  ];
  return lines.join('\n');
}

const SITE_ORIGIN = 'https://sdatygerberg.co.za';
const NOTIFICATION_TOPICS: Record<ContactTopic, string> = {
  connect: 'Connect',
  'bible-study': 'Bible study',
};

const LOGIN_SCREENSHOTS = [
  { label: 'Step 1: Open the menu on mobile', file: 'board-mail-sign-in-1-open-menu.png' },
  { label: 'Step 2: Select Sign in (Teken in)', file: 'board-mail-sign-in-2-select-sign-in.png' },
  { label: 'Step 3: Select Continue with Google', file: 'board-mail-sign-in-3-continue-with-google.png' },
].map(({ file, label }) => ({
  file, label, path: `/images/login/${file}`,
  contentId: `tygerberg-login-${file}@sdatygerberg.co.za`,
}));
const NOTIFICATION_SITE = {
  name: 'Tygerberg SDA Church',
  origin: SITE_ORIGIN,
  email: 'welkom@sdatygerberg.co.za',
  address: '54 Boston St, Boston, Cape Town, 7530',
  screenshots: LOGIN_SCREENSHOTS,
};

/**
 * The attachment is optional: all messages include the direct screenshot
 * links. Use the static-assets binding rather than fetching our own site
 * through the public network while handling a contact submission.
 */
async function loadAttachments(assets: Fetcher | undefined): Promise<EmailAttachment[]> {
  if (!assets) return [];
  const images = await Promise.all(LOGIN_SCREENSHOTS.map(async ({ file, path, contentId }) => {
    try {
      const res = await assets.fetch(new Request(boardNotificationUrl(SITE_ORIGIN, path)));
      if (!res.ok || res.headers.get('content-type')?.split(';')[0] !== 'image/png') {
        throw new Error(`unexpected asset response (${res.status})`);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length === 0 || bytes.length > 5 * 1024 * 1024) throw new Error('size');
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return {
        disposition: 'inline',
        contentId,
        filename: file,
        type: 'image/png',
        content: btoa(binary),
      } satisfies EmailAttachment;
    } catch {
      console.error(`contact send: attachment skipped file=${file}`);
      return null;
    }
  }));
  return images.filter((image) => image !== null);
}

/**
 * Emails one validated submission to the church: the full enquiry plus the
 * login link to the Gmail receivers, with the login screenshots attached;
 * the same full enquiry to the church-controlled archive address for the R2
 * record. Either may fail without failing the other — the archive is
 * best-effort, but a failed notification fails the channel because nobody
 * was told.
 *
 * Returns false rather than throwing: the caller decides what a failed channel
 * means, and a contact form should never surface a platform error to a visitor.
 */
export async function sendContactEmail(
  env: ContactEmailEnv,
  fields: Record<string, string>,
  submittedAt: string,
  recordId?: string,
): Promise<boolean> {
  const { EMAIL, CONTACT_EMAIL_TO, CONTACT_EMAIL_FROM, CONTACT_EMAIL_BCC } = env;
  if (!EMAIL || !CONTACT_EMAIL_TO || !CONTACT_EMAIL_FROM) return false;

  const startedAt = Date.now();
  const topic = fields.topic as ContactTopic;
  const label = NOTIFICATION_TOPICS[topic] ?? 'Enquiry';
  const archiveLabel = TOPIC_LABELS[topic] ?? 'Navraag';

  // One notification per address — `to` takes a single address on the
  // Workers send binding. Notified when any of them got it; only when every
  // one fails is the enquiry handed to the webhook fallback.
  const recipients = CONTACT_EMAIL_TO.split(',').map((s) => s.trim()).filter(Boolean);
  console.log(
    `contact send: start to=${recipients.join(',')} from=${CONTACT_EMAIL_FROM}` +
      ` archive=${CONTACT_EMAIL_BCC ?? 'unset'} topic=${fields.topic}` +
      ` record=${recordId ?? 'absent'}`,
  );
  const attachments = await loadAttachments(env.ASSETS);
  const { subject, text, html } = renderBoardNotification(
    NOTIFICATION_SITE,
    { name: fields.name, email: fields.email, phone: fields.phone, message: fields.message, topic: label, submittedAt, recordId },
    { inlineContentIds: attachments.flatMap((image) => image.contentId ? [image.contentId] : []) },
  );
  let notified = 0;
  for (const to of recipients) {
    try {
      await EMAIL.send({
        to,
        from: CONTACT_EMAIL_FROM,
        subject,
        text,
        html,
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      notified++;
      console.log(`contact send: notified in ${Date.now() - startedAt}ms to=${to}`);
    } catch (error) {
      // Logged for the observability tail. The code and message only — the
      // submission itself is personal data and does not belong in logs (C-20).
      const code = (error as { code?: string })?.code ?? 'unknown';
      const message = (error as { message?: string })?.message ?? '';
      console.error(
        `contact send: FAILED in ${Date.now() - startedAt}ms to=${to} code=${code} detail=${message}`,
      );
    }
  }
  if (notified === 0) return false;

  // The record copy: full enquiry to each church-controlled archive address,
  // which files into R2. One send per address — `to` takes a single address
  // on the Workers send binding. Best-effort: the inbox copy in SUBMISSIONS
  // already holds the message, so a failed archive hop is logged, never fatal.
  for (const addr of (CONTACT_EMAIL_BCC ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    try {
      await EMAIL.send({
        to: addr,
        from: CONTACT_EMAIL_FROM,
        subject: `Webwerf — ${archiveLabel}: ${headerSafe(fields.name, 60)}`,
        ...(fields.email ? { replyTo: fields.email } : {}),
        text: body(fields, submittedAt, recordId),
      });
      console.log(`contact send: archived to=${addr}`);
    } catch (error) {
      const code = (error as { code?: string })?.code ?? 'unknown';
      console.error(`contact send: archive FAILED to=${addr} code=${code}`);
    }
  }
  return true;
}
