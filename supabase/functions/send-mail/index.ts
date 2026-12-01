/**
 * send-mail: the one place the site sends email from.
 *
 * The browser never holds a provider key. It calls this function with
 * supabase.functions.invoke('send-mail', { body }) and the function sends through Brevo or Resend,
 * with a key that lives only in the function's secrets. Everything it sends, skips or fails is
 * written to mail_log, which is what the portal's Outbox shows.
 *
 * Actions, JSON in and JSON out:
 *
 *   status        anyone     Is a provider connected, and which address does mail come from?
 *   confirmation  anyone     Send the queued confirmation for one registration, just submitted.
 *   send          managers   Email tickets to the people who hold them, with a chosen template.
 *   test          managers   Send a template, filled with sample values, to one address.
 *   flush         managers   Send every confirmation still waiting in the queue.
 *
 * It is deployed with --no-verify-jwt: the site signs its requests with a publishable key, which
 * is not a JWT, so the gateway's own check would turn every request away. The function checks the
 * caller itself instead -- the manager actions need a signed-in user's token for which
 * can_manage_content() is true. The two open actions cannot be pointed at anyone: status only
 * reports, and confirmation sends at most one email per registration, to the address that
 * registration gave, once (the queued row is claimed before anything is sent).
 *
 * Reads and writes go through the service role, which on this project holds only the grants that
 * delivering mail needs (see 20261201003000_tickets_verifiers_mail.sql).
 *
 * Its packages are pinned in the deno.json beside it, which also keeps Deno from resolving them
 * out of the web app's node_modules: the function has to deploy the same from a fresh clone.
 */

// @ts-types="@types/qrcode"
import QRCode from 'qrcode';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  answersByLabel,
  renderMail,
  usesAnswerPlaceholders,
  withTicketBlock,
  type MailBranding,
  type RenderedMail,
} from '../_shared/mailTemplate.ts';

// =============================================================================================
// Configuration
// =============================================================================================

/** Same rule as private.clean_email() in the database, so both sides agree on what is sendable. */
const EMAIL_PATTERN = /^[^@\s,;<>"]+@[^@\s,;<>"]+\.[a-z]{2,}$/i;

const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') ?? '').trim().replace(/\/+$/, '');
const SERVICE_ROLE_KEY = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '').trim();
const ANON_KEY = (Deno.env.get('SUPABASE_ANON_KEY') ?? '').trim();

/**
 * Where ticket links and the default logo point. One fixed address, for the same reason as
 * src/config/site.ts: a link in an inbox has to keep working whichever copy of the site the admin
 * who sent it happened to be on.
 */
const SITE_URL = (Deno.env.get('SITE_URL') ?? '').trim().replace(/\/+$/, '') || 'https://ieeecscui.com';

const BREVO_API_KEY = (Deno.env.get('BREVO_API_KEY') ?? '').trim();
const RESEND_API_KEY = (Deno.env.get('RESEND_API_KEY') ?? '').trim();

type Provider = 'brevo' | 'resend';

/** Brevo wins when both keys are set: its free plan sends 300 a day, Resend's 100. */
const PROVIDER: Provider | null = BREVO_API_KEY ? 'brevo' : RESEND_API_KEY ? 'resend' : null;
const PROVIDER_LABEL: Record<Provider, string> = { brevo: 'Brevo', resend: 'Resend' };
const PROVIDER_KEY_NAME: Record<Provider, string> = { brevo: 'BREVO_API_KEY', resend: 'RESEND_API_KEY' };

const FROM_EMAIL = parseFromAddress(Deno.env.get('MAIL_FROM_EMAIL') ?? '');
const CONFIGURED = PROVIDER !== null && FROM_EMAIL !== null;

const ALLOWED_ORIGINS = new Set([
  'https://ieeecscui.com',
  'https://www.ieeecscui.com',
  'https://ieeecscui.vercel.app',
  'http://localhost:5180',
  'http://localhost:5181',
]);

/**
 * Every header supabase-js may attach, as its own @supabase/supabase-js/cors lists them. A browser
 * drops the whole request when the preflight leaves out a header it is about to send, so this
 * follows the SDK's list (a retry count, trace context) rather than only what it sends today.
 */
const ALLOWED_HEADERS = 'authorization, apikey, x-client-info, content-type, x-retry-count, traceparent, tracestate, baggage';

const MAX_BODY_BYTES = 64 * 1024;
const MAX_TICKETS_PER_SEND = 500;
/**
 * Confirmations one flush sends. Kept small because drawing a ticket QR is synchronous CPU work and
 * an Edge Function gets about two seconds of CPU per request; the portal calls flush again while
 * there is more to send.
 */
const MAX_FLUSH = 30;

/**
 * The open confirmation action only picks up rows queued in the last half hour -- the email for a
 * registration that has just been submitted. Anything older is waiting because sending was not
 * set up at the time, and an admin sends those on purpose with flush.
 */
const CONFIRMATION_WINDOW_MS = 30 * 60 * 1000;

/**
 * Supabase gives up on an Edge Function request after 150 seconds, and on the free plan stops the
 * function there too. A run stops starting new emails after this long, so it always gets to
 * answer, and to record what it did, instead of being cut off with a row left half-sent.
 */
const RUN_BUDGET_MS = 110_000;
const PROVIDER_TIMEOUT_MS = 15_000;

/**
 * Emails go out one at a time, at least this far apart. Resend allows only a couple of requests a
 * second for a whole account by default, so it gets the longer gap; Brevo allows far more.
 */
const SEND_GAP_MS: Record<Provider, number> = { brevo: 150, resend: 550 };

/** A brief rate limit (not the daily allowance) is waited out this many times, at most 5 s each. */
const MAX_RATE_LIMIT_RETRIES = 2;

const QR_BUCKET = 'ticket-qr';
// Drawn at the size the email shows it (220 px): a quarter of the pixels of a 2x image, and still
// five pixels a module, which any phone scans comfortably.
const QR_OPTIONS = { errorCorrectionLevel: 'M' as const, margin: 4, width: 220 };

/**
 * What a test email is filled with. The code is well formed but made up, and its QR is stored
 * under a file name no real ticket code can have.
 */
const SAMPLE = {
  name: 'Ayesha Khan',
  event: 'Sample Event',
  ticketCode: '7K3MQ9TX2HNB',
  qrFile: 'sample-ticket.png',
};

const DAILY_LIMIT_MESSAGE = 'Daily sending limit reached — try again tomorrow.';
const MONTHLY_LIMIT_MESSAGE = 'Monthly sending limit reached — no more emails can be sent through this account until next month.';
const OUT_OF_TIME_MESSAGE =
  'Not sent: this batch ran out of time before it reached this ticket. Select it and send again (smaller batches finish faster).';

const LOG_COLUMNS = 'id,kind,status,form_id,response_id,ticket_id,template_id,to_email,to_name,attempts';
const TICKET_COLUMNS = 'id,form_id,response_id,code,attendee_name,attendee_email,status';

// =============================================================================================
// Rows
// =============================================================================================

interface LogRow {
  id: string;
  kind: string;
  status: string;
  form_id: string | null;
  response_id: string | null;
  ticket_id: string | null;
  template_id: string | null;
  to_email: string;
  to_name: string;
  attempts: number;
}

interface TicketRow {
  id: string;
  form_id: string;
  response_id: string | null;
  code: string;
  attendee_name: string;
  attendee_email: string;
  status: string;
}

interface TemplateRow {
  id: string;
  subject: string;
  body: string;
}

interface FormRow {
  id: string;
  title: string;
  confirmation_template_id: string | null;
  /** 'on_submit' or 'manual' (see 20261201007000_ticket_delivery.sql). */
  ticket_delivery: string | null;
}

interface ResponseRow {
  id: string;
  answers: unknown;
  field_labels: unknown;
}

interface SettingsRow {
  sender_name: string;
  reply_to: string;
  logo_url: string;
  accent_color: string;
  footer_text: string;
}

interface SendResult {
  ticketId: string;
  status: 'sent' | 'failed' | 'skipped';
  error?: string;
}

// =============================================================================================
// Small helpers
// =============================================================================================

/** An error whose message is written for an admin and is safe to hand back as is. */
class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A step of one email failed. `retryLater` says whether trying the same email again could work. */
class StepError extends Error {
  retryLater: boolean;
  constructor(message: string, retryLater: boolean) {
    super(message);
    this.retryLater = retryLater;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function isEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_PATTERN.test(value);
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * A registrant's name as it may appear in an email the society sends: letters, spaces,
 * apostrophes and hyphens, at most 80 characters -- the same rule as private.clean_person_name()
 * in the database. A registrant chooses both the name and the address, so without this a "name"
 * such as "verify your account at evil.example" would arrive in someone's inbox under the
 * society's branding, and mail clients make bare domains clickable.
 */
function cleanPersonName(value: unknown): string {
  return asText(value)
    .replace(/[^\p{L}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/** MAIL_FROM_EMAIL as a bare address; "Name <address>" is accepted too, the name is ignored. */
function parseFromAddress(raw: string): string | null {
  const bracketed = /<([^<>]+)>\s*$/.exec(raw.trim());
  const address = (bracketed ? bracketed[1] : raw).trim().toLowerCase();
  return isEmail(address) ? address : null;
}

/** A display name that cannot break out of an email header. */
function cleanDisplayName(name: string): string {
  return name.replace(/["<>\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** XXXX-XXXX-XXXX, as src/config/site.ts formats it. */
function formatTicketCode(code: string): string {
  return code.length === 12 ? `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}` : code;
}

/** The ticket page a QR opens -- the same address the portal's own QR codes carry. */
function ticketLink(code: string): string {
  return `${SITE_URL}/t/${code}`;
}

/**
 * Today for {{date}}, in the form the portal's preview shows. Pinned to Pakistan time: the
 * function runs on UTC, and an email sent after 7 pm UTC would otherwise carry yesterday's date
 * for everyone reading it in Islamabad.
 */
function mailDate(date = new Date()): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Karachi' });
}

function usesTicketQr(template: TemplateRow): boolean {
  return /\{\{\s*ticket_qr\s*\}\}/i.test(template.body);
}

/** For a test: every {{answer:Label}} in the template shows where that answer would go. */
function sampleAnswers(template: TemplateRow): Record<string, string> {
  const out: Record<string, string> = {};
  const pattern = /\{\{\s*answer\s*:([^}]+)\}\}/gi;
  for (const match of `${template.subject}\n${template.body}`.matchAll(pattern)) {
    const label = match[1].trim();
    if (label) out[label] = `(their answer to "${label}")`;
  }
  return out;
}

// =============================================================================================
// HTTP
// =============================================================================================

function corsHeaders(req: Request): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  const origin = req.headers.get('origin') ?? '';
  if (ALLOWED_ORIGINS.has(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function json(req: Request, status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function readBody(req: Request): Promise<Record<string, unknown>> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new HttpError(413, 'The request is too large. Send fewer tickets at a time.');
  }
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) throw new HttpError(413, 'The request is too large. Send fewer tickets at a time.');

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'The request to the mail service was not valid JSON.');
  }
  if (!isRecord(parsed)) throw new HttpError(400, 'The request to the mail service was not a JSON object.');
  return parsed;
}

/** Logged without values: a database error's detail can quote a whole row, email address included. */
function dbError(what: string, error: { code?: string; message?: string }): HttpError {
  console.error(`send-mail: could not ${what}`, error.code ?? '', error.message ?? '');
  return new HttpError(500, `The mail service could not ${what} just now. Please try again in a moment.`);
}

// =============================================================================================
// Supabase clients and the caller
// =============================================================================================

const NO_SESSION = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };

let serviceClientInstance: SupabaseClient | null = null;

function serviceClient(): SupabaseClient {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    throw new HttpError(500, 'The mail service is missing its Supabase settings (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY).');
  }
  serviceClientInstance ??= createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: NO_SESSION });
  return serviceClientInstance;
}

/**
 * Checks that the caller is a signed-in content manager and returns their user id.
 *
 * The question is asked with the caller's own token, through can_manage_content(), so it is the
 * same rule -- roles and all -- that guards every other write in the portal, rather than a second
 * copy of it here that could drift.
 */
async function requireManager(req: Request): Promise<string> {
  const header = (req.headers.get('authorization') ?? '').trim();
  const token = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim() ?? '';
  if (!token) throw new HttpError(401, 'Please sign in to the portal to send email.');
  if (!SUPABASE_URL || !ANON_KEY) {
    throw new HttpError(500, 'The mail service is missing its Supabase settings (SUPABASE_URL and SUPABASE_ANON_KEY).');
  }

  const asCaller = createClient(SUPABASE_URL, ANON_KEY, {
    auth: NO_SESSION,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  const [userResult, roleResult] = await Promise.all([asCaller.auth.getUser(token), asCaller.rpc('can_manage_content')]);

  const user = userResult.data.user;
  if (userResult.error || !user) {
    throw new HttpError(401, 'Your portal sign-in has expired. Please sign in again and retry.');
  }
  if (roleResult.error) {
    if (roleResult.error.code === '42501') {
      throw new HttpError(403, 'Only content managers can send email from the portal.');
    }
    throw dbError('check your permissions', roleResult.error);
  }
  if (roleResult.data !== true) {
    throw new HttpError(403, 'Only content managers can send email from the portal.');
  }
  return user.id;
}

function notConnectedMessage(): string {
  if (!PROVIDER) {
    return 'Email is not connected yet: the send-mail function has no BREVO_API_KEY (or RESEND_API_KEY) secret. Follow "How to connect email" on the Mail page.';
  }
  return 'Email is not connected yet: the MAIL_FROM_EMAIL secret is missing or is not an email address. Set it to the address mail should come from, such as events@ieeecscui.com.';
}

// =============================================================================================
// One run: the settings, the sender, and what it has already looked up
// =============================================================================================

interface Sender {
  name: string;
  email: string;
  replyTo: string | null;
}

interface Run {
  db: SupabaseClient;
  provider: Provider;
  sender: Sender;
  branding: MailBranding;
  date: string;
  started: number;
  lastSendAt: number;
  templates: Map<string, TemplateRow | null>;
  forms: Map<string, FormRow | null>;
}

async function startRun(started: number): Promise<Run> {
  if (!PROVIDER || !FROM_EMAIL) throw new HttpError(503, notConnectedMessage());
  const db = serviceClient();

  const { data, error } = await db
    .from('mail_settings')
    .select('sender_name,reply_to,logo_url,accent_color,footer_text')
    .maybeSingle();
  if (error) throw dbError('read the email settings', error);

  const row = (data ?? {}) as Partial<SettingsRow>;
  const senderName = asText(row.sender_name).trim() || 'IEEE CS CUI';
  const replyTo = asText(row.reply_to).trim().toLowerCase();

  return {
    db,
    provider: PROVIDER,
    sender: { name: cleanDisplayName(senderName) || 'IEEE CS CUI', email: FROM_EMAIL, replyTo: isEmail(replyTo) ? replyTo : null },
    // Built exactly as brandingFrom() builds it in the portal, so the preview there is what arrives.
    branding: {
      senderName,
      logoUrl: asText(row.logo_url).trim() || `${SITE_URL}/brand-logo.png`,
      accentColor: asText(row.accent_color) || '#ff6c0c',
      footerText: asText(row.footer_text),
      siteUrl: SITE_URL,
    },
    date: mailDate(),
    started,
    lastSendAt: 0,
    templates: new Map(),
    forms: new Map(),
  };
}

function outOfTime(run: Run): boolean {
  return Date.now() - run.started > RUN_BUDGET_MS;
}

async function getTemplate(run: Run, id: string): Promise<TemplateRow | null> {
  if (!run.templates.has(id)) {
    const { data, error } = await run.db.from('mail_templates').select('id,subject,body').eq('id', id).maybeSingle();
    if (error) throw dbError('read the email template', error);
    run.templates.set(id, (data as TemplateRow | null) ?? null);
  }
  return run.templates.get(id) ?? null;
}

async function getForm(run: Run, id: string | null): Promise<FormRow | null> {
  if (!id) return null;
  if (!run.forms.has(id)) {
    const { data, error } = await run.db.from('forms').select('id,title,confirmation_template_id,ticket_delivery').eq('id', id).maybeSingle();
    if (error) throw dbError('read the registration form', error);
    run.forms.set(id, (data as FormRow | null) ?? null);
  }
  return run.forms.get(id) ?? null;
}

async function getTicket(run: Run, by: { id: string } | { responseId: string }): Promise<TicketRow | null> {
  const query = run.db.from('tickets').select(TICKET_COLUMNS);
  const { data, error } = await ('id' in by ? query.eq('id', by.id) : query.eq('response_id', by.responseId)).maybeSingle();
  if (error) throw dbError('read the ticket', error);
  return (data as TicketRow | null) ?? null;
}

async function getResponse(run: Run, id: string): Promise<ResponseRow | null> {
  const { data, error } = await run.db.from('form_responses').select('id,answers,field_labels').eq('id', id).maybeSingle();
  if (error) throw dbError('read the registration', error);
  return (data as ResponseRow | null) ?? null;
}

/** Rows by id, a hundred ids per request so the query string stays well inside URL limits. */
async function getRowsByIds<T extends { id: string }>(run: Run, table: string, columns: string, ids: string[], what: string): Promise<Map<string, T>> {
  const out = new Map<string, T>();
  for (const part of chunk(ids, 100)) {
    const { data, error } = await run.db.from(table).select(columns).in('id', part);
    if (error) throw dbError(what, error);
    for (const row of (data ?? []) as unknown as T[]) out.set(row.id, row);
  }
  return out;
}

// =============================================================================================
// The ticket QR, hosted
// =============================================================================================

/**
 * Draws the ticket's QR as a PNG and puts it in the public ticket-qr bucket, returning its address.
 *
 * Gmail does not show data: images and the free provider plans do not do inline attachments, so a
 * QR in an email has to be an ordinary hosted image. The file is named after the ticket code,
 * which is the only way to find it (the bucket cannot be listed), and rewriting it is harmless: the
 * same code always draws the same picture.
 */
async function hostedQr(run: Run, link: string, fileName: string): Promise<string> {
  let png: Uint8Array;
  try {
    png = await QRCode.toBuffer(link, QR_OPTIONS);
  } catch (error) {
    console.error('send-mail: QR drawing failed', error instanceof Error ? error.message : '');
    throw new StepError('The ticket QR code could not be drawn, so this email was not sent. Please try again.', true);
  }

  const { error } = await run.db.storage
    .from(QR_BUCKET)
    .upload(fileName, png, { upsert: true, contentType: 'image/png', cacheControl: '31536000' });
  if (error) {
    console.error('send-mail: QR upload failed', error.message);
    throw new StepError('The ticket QR image could not be saved, so this email was not sent. Please try again.', true);
  }
  return `${SUPABASE_URL}/storage/v1/object/public/${QR_BUCKET}/${encodeURIComponent(fileName)}`;
}

interface Recipient {
  email: string;
  name: string;
}

/** Fills a template for one person, with their ticket when they have one. */
async function render(
  run: Run,
  template: TemplateRow,
  to: Recipient,
  formTitle: string,
  ticketCode: string | null,
  answers: Record<string, string>,
  qrFile?: string
): Promise<RenderedMail> {
  const link = ticketCode ? ticketLink(ticketCode) : null;
  // Only uploaded when the template actually shows the QR: a confirmation without one costs no
  // storage write.
  const qrUrl = ticketCode && link && usesTicketQr(template) ? await hostedQr(run, link, qrFile ?? `${ticketCode}.png`) : null;

  const mail = renderMail(template, run.branding, {
    name: to.name,
    email: to.email,
    formTitle,
    ticketCode: ticketCode ? formatTicketCode(ticketCode) : null,
    ticketLink: link,
    ticketQrUrl: qrUrl,
    answers,
    date: run.date,
  });
  // A subject made only of an answer that was left blank would be empty, which providers refuse.
  return { ...mail, subject: mail.subject || formTitle || run.branding.senderName };
}

// =============================================================================================
// Providers
// =============================================================================================

interface ProviderReply {
  ok: boolean;
  status: number;
  id: string | null;
  /** Brevo's `code` or Resend's `name`, e.g. daily_quota_exceeded. */
  code: string;
  message: string;
  /** Seconds the provider asked us to wait, when it said. */
  retryAfter: number | null;
}

type Delivery =
  | { ok: true; messageId: string | null }
  | {
      ok: false;
      error: string;
      /** The same email could go out later (a limit, an outage), as opposed to being refused. */
      retryLater: boolean;
      /** Every other email in this run would fail the same way, so the run stops here. */
      stopBatch: boolean;
    };

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await response.json();
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

function retryAfterSeconds(headers: Headers): number | null {
  // Resend sends retry-after / ratelimit-reset, Brevo x-sib-ratelimit-reset.
  for (const name of ['retry-after', 'ratelimit-reset', 'x-sib-ratelimit-reset']) {
    const raw = headers.get(name);
    if (!raw) continue;
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds;
    const at = Date.parse(raw);
    if (!Number.isNaN(at)) return Math.max(0, (at - Date.now()) / 1000);
  }
  return null;
}

async function postToBrevo(sender: Sender, to: Recipient, mail: RenderedMail): Promise<ProviderReply> {
  const recipientName = cleanDisplayName(to.name);
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': BREVO_API_KEY, accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      sender: { name: sender.name, email: sender.email },
      to: [recipientName ? { email: to.email, name: recipientName } : { email: to.email }],
      subject: mail.subject,
      htmlContent: mail.html,
      textContent: mail.text,
      ...(sender.replyTo ? { replyTo: { email: sender.replyTo } } : {}),
    }),
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  const payload = await readJsonObject(response);
  return {
    ok: response.ok,
    status: response.status,
    id: asText(payload.messageId) || null,
    code: asText(payload.code),
    message: asText(payload.message),
    retryAfter: retryAfterSeconds(response.headers),
  };
}

/** "Name <address>", quoted when the name holds characters an address header treats specially. */
function resendFrom(sender: Sender): string {
  if (!sender.name) return sender.email;
  return /[(),.:;@[\]]/.test(sender.name) ? `"${sender.name}" <${sender.email}>` : `${sender.name} <${sender.email}>`;
}

async function postToResend(sender: Sender, to: Recipient, mail: RenderedMail): Promise<ProviderReply> {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: resendFrom(sender),
      to: [to.email],
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      ...(sender.replyTo ? { reply_to: sender.replyTo } : {}),
    }),
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  const payload = await readJsonObject(response);
  return {
    ok: response.ok,
    status: response.status,
    id: asText(payload.id) || null,
    code: asText(payload.name),
    message: asText(payload.message),
    retryAfter: retryAfterSeconds(response.headers),
  };
}

/**
 * The provider's own words, cleaned for showing in the portal. "not found" is reworded because the
 * portal reads that phrase in an error as "the send-mail function is not deployed"
 * (mailService.invokeMail), and Brevo answers a bad key with "Key not found".
 */
function providerSaid(provider: Provider, message: string): string {
  const clean = message.replace(/\s+/g, ' ').trim().slice(0, 240).replace(/not found/gi, 'not recognised');
  return clean ? ` ${PROVIDER_LABEL[provider]} said: "${clean}"` : '';
}

/**
 * A 429 that is about speed rather than the daily allowance: Resend names it, and both providers
 * say how long to wait. Anything that asks for more than a few seconds is treated as the allowance.
 */
function isBriefRateLimit(reply: ProviderReply): boolean {
  if (/quota/i.test(reply.code)) return false;
  return reply.code === 'rate_limit_exceeded' || (reply.retryAfter !== null && reply.retryAfter <= 5);
}

function explainRefusal(provider: Provider, reply: ProviderReply): Delivery {
  const label = PROVIDER_LABEL[provider];
  const said = providerSaid(provider, reply.message);

  if (reply.status === 429) {
    const monthly = /monthly/i.test(reply.code) || /monthly/i.test(reply.message);
    return { ok: false, retryLater: true, stopBatch: true, error: monthly ? MONTHLY_LIMIT_MESSAGE : DAILY_LIMIT_MESSAGE };
  }
  // Resend answers a wrong key with 403 and code invalid_api_key, not 401.
  if (reply.status === 401 || /api_key/i.test(reply.code)) {
    return {
      ok: false,
      retryLater: true,
      stopBatch: true,
      error: `${label} did not accept the API key, so nothing can be sent. Set the ${PROVIDER_KEY_NAME[provider]} secret again with a fresh key.${said}`,
    };
  }
  if (reply.status === 402) {
    return { ok: false, retryLater: true, stopBatch: true, error: `The ${label} account has no sending credits left.${said}` };
  }
  if (reply.status === 400 && /quota|credits|daily limit|sending limit/i.test(reply.message)) {
    // A spent allowance is not always a 429; whatever the status, it holds for every email after.
    return { ok: false, retryLater: true, stopBatch: true, error: `${DAILY_LIMIT_MESSAGE}${said}` };
  }
  if (reply.status === 403 || (reply.status === 400 && /sender|domain/i.test(reply.message))) {
    // Almost always the sending address or domain is not verified yet -- true for every email in
    // the run, so there is no point trying the rest.
    return {
      ok: false,
      retryLater: true,
      stopBatch: true,
      error: `${label} would not send from ${FROM_EMAIL ?? 'this address'}. Check that the sending domain is verified in ${label}.${said}`,
    };
  }
  if (reply.status >= 500) {
    return {
      ok: false,
      retryLater: true,
      stopBatch: false,
      error: `${label} had a problem on its side (error ${reply.status}). Please try again in a few minutes.`,
    };
  }
  return { ok: false, retryLater: false, stopBatch: false, error: `${label} refused this email (error ${reply.status}).${said}` };
}

/** Sends one email, spaced from the previous one, waiting out a brief rate limit if needed. */
async function deliver(run: Run, to: Recipient, mail: RenderedMail): Promise<Delivery> {
  const label = PROVIDER_LABEL[run.provider];

  for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt += 1) {
    const wait = SEND_GAP_MS[run.provider] - (Date.now() - run.lastSendAt);
    if (wait > 0) await sleep(wait);
    run.lastSendAt = Date.now();

    let reply: ProviderReply;
    try {
      reply = run.provider === 'brevo' ? await postToBrevo(run.sender, to, mail) : await postToResend(run.sender, to, mail);
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
      console.error(`send-mail: ${run.provider} request failed`, timedOut ? 'timeout' : error instanceof Error ? error.message : '');
      return {
        ok: false,
        retryLater: true,
        stopBatch: false,
        error: timedOut
          ? `${label} did not answer in time, so this email may not have been sent. Please try again in a few minutes.`
          : `The mail service could not reach ${label}. Please try again in a few minutes.`,
      };
    }

    if (reply.ok) return { ok: true, messageId: reply.id };

    console.error(`send-mail: ${run.provider} refused a message`, reply.status, reply.code);
    const canWait = attempt < MAX_RATE_LIMIT_RETRIES && reply.status === 429 && isBriefRateLimit(reply) && !outOfTime(run);
    if (!canWait) return explainRefusal(run.provider, reply);
    await sleep(Math.min(Math.max(reply.retryAfter ?? 1, 1), 5) * 1000);
  }

  // Not reached: the last attempt always returns above.
  return { ok: false, retryLater: true, stopBatch: true, error: DAILY_LIMIT_MESSAGE };
}

// =============================================================================================
// The outbox (mail_log)
// =============================================================================================

type LogPatch = Record<string, string | number | null>;

async function updateLogRow(run: Run, id: string, patch: LogPatch): Promise<void> {
  const { error } = await run.db.from('mail_log').update(patch).eq('id', id);
  if (error) console.error('send-mail: could not update an outbox row', id, error.code ?? '', error.message ?? '');
}

/**
 * The Outbox row for one ticket email, from claim_ticket_send(): under a per-ticket lock it
 * refuses a ticket being emailed right now or emailed in the last three minutes, so two sends of
 * one ticket can never overlap -- a request still running after its browser lost the answer, two
 * tabs, a button pressed twice (see 20261202001000_ticket_send_guard.sql and ..._busy.sql).
 * `busy`: another send has the ticket in hand, outcome unknown. `skip`: it went to this inbox
 * moments ago. `id` is null when the row could not be written; then nothing is sent.
 */
async function claimTicketSend(run: Run, row: LogPatch): Promise<{ id: string | null } | { skip: string } | { busy: string }> {
  const { data, error } = await run.db.rpc('claim_ticket_send', {
    p_ticket_id: row.ticket_id,
    p_form_id: row.form_id,
    p_template_id: row.template_id,
    p_to_email: row.to_email,
    p_to_name: row.to_name,
    p_requested_by: row.requested_by,
  });
  if (error) {
    console.error('send-mail: could not claim a ticket email', error.code ?? '', error.message ?? '');
    return { id: null };
  }
  const value = (data ?? {}) as { id?: unknown; skip?: unknown; busy?: unknown };
  if (typeof value.busy === 'string' && value.busy) return { busy: value.busy };
  if (typeof value.skip === 'string' && value.skip) return { skip: value.skip };
  return { id: typeof value.id === 'string' ? value.id : null };
}

async function insertLogRow(run: Run, row: LogPatch): Promise<string | null> {
  const { data, error } = await run.db.from('mail_log').insert(row).select('id').single();
  if (error) {
    console.error('send-mail: could not add an outbox row', error.code ?? '', error.message ?? '');
    return null;
  }
  return (data as { id: string }).id;
}

/**
 * Claims queued confirmations by moving them to 'sending' -- one UPDATE whose filter includes
 * status = 'queued', so when two runs reach the same row (a student's tab and an admin's flush)
 * only one gets it back, and nobody receives the same email twice.
 */
async function claimConfirmations(
  run: Run,
  filter: { id?: string; responseId?: string; formId?: string; since?: string; includeDelayed?: boolean }
): Promise<LogRow[]> {
  const now = new Date().toISOString();
  let query = run.db
    .from('mail_log')
    .update({ status: 'sending', claimed_at: now })
    .eq('kind', 'confirmation')
    .eq('status', 'queued');
  // A confirmation the hourly limit delayed is not due until send_after -- unless a manager is
  // sending the queue by hand, which is a decision to spend the quota now.
  if (!filter.includeDelayed) query = query.or(`send_after.is.null,send_after.lte.${now}`);
  if (filter.id) query = query.eq('id', filter.id);
  if (filter.responseId) query = query.eq('response_id', filter.responseId);
  if (filter.formId) query = query.eq('form_id', filter.formId);
  if (filter.since) query = query.gte('created_at', filter.since);
  const { data, error } = await query.select(LOG_COLUMNS);
  if (error) throw dbError('pick up the queued confirmation email', error);
  return (data ?? []) as unknown as LogRow[];
}

// =============================================================================================
// Confirmations
// =============================================================================================

/** 'requeued': it could not go now (a limit, an outage) and is back in the queue with the reason. */
type ConfirmationResult = 'sent' | 'requeued' | 'failed' | 'skipped';

/**
 * Sends one claimed confirmation and records the outcome on its row.
 *
 * A confirmation that could go out later -- a daily limit, a provider outage, a key being replaced
 * -- goes back to 'queued' with the reason, rather than to 'failed': flush only sends queued rows,
 * so a failed confirmation would never be sent at all. Only a message the provider refuses
 * outright is marked failed.
 */
async function sendConfirmation(run: Run, row: LogRow): Promise<{ result: ConfirmationResult; stop: string | null }> {
  const attempts = (Number(row.attempts) || 0) + 1;
  const finish = (patch: LogPatch) => updateLogRow(run, row.id, { ...patch, attempts });
  const skip = async (reason: string) => {
    await finish({ status: 'skipped', error: reason });
    return { result: 'skipped' as const, stop: null };
  };

  const email = asText(row.to_email).trim().toLowerCase();
  if (!isEmail(email)) return skip('The registration has no valid email address to send to.');
  // Deleting a registration (or its form) only clears the link on this row, so check it is still there.
  if (!row.response_id) return skip('The registration was deleted before this email was sent.');

  try {
    const form = await getForm(run, row.form_id);
    // The template is fixed when the email is queued; if it has since been deleted, the form's
    // current choice is the admin's latest word on what a confirmation should say.
    const templateId = row.template_id ?? form?.confirmation_template_id ?? null;
    if (!templateId) return skip('The form has no confirmation template selected.');
    const template = await getTemplate(run, templateId);
    if (!template) return skip('The confirmation template was deleted before this email was sent.');

    // A confirmation carries the ticket only on a form that hands tickets over as people register.
    // Read from the form as it is now, not from how the row was queued: a form switched to sending
    // tickets by hand -- a paid event, where each payment is checked first -- must never have a
    // ticket go out in a confirmation queued earlier or sent again from the Outbox. A form that
    // cannot be read counts as "by hand"; a missing ticket is the mistake that can be put right.
    const handsOverTicket = form?.ticket_delivery === 'on_submit';
    const ticket = !handsOverTicket
      ? null
      : row.ticket_id
        ? await getTicket(run, { id: row.ticket_id })
        : row.response_id
          ? await getTicket(run, { responseId: row.response_id })
          : null;
    if (ticket?.status === 'cancelled') return skip('The ticket was cancelled before this email was sent.');
    const response = row.response_id && usesAnswerPlaceholders(template) ? await getResponse(run, row.response_id) : null;
    const name = cleanPersonName(row.to_name) || cleanPersonName(ticket?.attendee_name);
    const to = { email, name };

    // With a ticket, the email shows it even when the template has no place for it.
    const mail = await render(run, ticket ? withTicketBlock(template) : template, to, form?.title ?? '', ticket?.code ?? null, answersByLabel(response));
    const delivery = await deliver(run, to, mail);

    if (delivery.ok) {
      await finish({
        status: 'sent',
        subject: mail.subject,
        sent_at: new Date().toISOString(),
        provider_message_id: delivery.messageId,
        error: null,
      });
      return { result: 'sent', stop: null };
    }
    await finish({ status: delivery.retryLater ? 'queued' : 'failed', subject: mail.subject, error: delivery.error });
    return { result: delivery.retryLater ? 'requeued' : 'failed', stop: delivery.stopBatch ? delivery.error : null };
  } catch (error) {
    const known = error instanceof StepError || error instanceof HttpError;
    const retryLater = error instanceof StepError ? error.retryLater : true;
    if (!known) console.error('send-mail: confirmation failed', error instanceof Error ? error.message : '');
    await finish({
      status: retryLater ? 'queued' : 'failed',
      error: known ? (error as Error).message : 'Something went wrong while preparing this email. It is still queued.',
    });
    return { result: retryLater ? 'requeued' : 'failed', stop: null };
  }
}

/** Open: the email for a registration that was just submitted. */
async function handleConfirmation(body: Record<string, unknown>, started: number) {
  if (!isUuid(body.responseId)) throw new HttpError(400, 'A registration id is needed to send its confirmation.');
  const run = await startRun(started);

  const since = new Date(Date.now() - CONFIRMATION_WINDOW_MS).toISOString();
  const rows = await claimConfirmations(run, { responseId: body.responseId.toLowerCase(), since });

  const counts = { sent: 0, requeued: 0, failed: 0, skipped: 0 };
  for (const row of rows) {
    const { result } = await sendConfirmation(run, row);
    counts[result] += 1;
  }

  // There is no scheduler, so confirmations the hourly limit delayed go out on the back of the
  // next registrations to the same form: each run also sends a few that have come due. Claimed one
  // at a time, so a run that is stopped leaves the rest plainly queued.
  const formId = rows[0]?.form_id;
  if (formId) {
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    for (let i = 0; i < DUE_PER_REGISTRATION && !outOfTime(run); i += 1) {
      const [due] = await claimDue(run, formId, dayAgo);
      if (!due) break;
      const { result } = await sendConfirmation(run, due);
      counts[result] += 1;
    }
  }
  return counts;
}

/** How many delayed confirmations one registration's run also sends. */
const DUE_PER_REGISTRATION = 5;

/** The oldest delayed confirmation of a form that has come due, claimed. */
async function claimDue(run: Run, formId: string, since: string): Promise<LogRow[]> {
  const now = new Date().toISOString();
  const { data, error } = await run.db
    .from('mail_log')
    .select('id')
    .eq('kind', 'confirmation')
    .eq('status', 'queued')
    .eq('form_id', formId)
    .not('send_after', 'is', null)
    .lte('send_after', now)
    .gte('created_at', since)
    .order('send_after', { ascending: true })
    .limit(1);
  if (error) throw dbError('read the delayed confirmation emails', error);
  const id = (data?.[0] as { id: string } | undefined)?.id;
  return id ? claimConfirmations(run, { id }) : [];
}

/**
 * Managers: send one confirmation that was skipped (the per-address daily limit, a missing
 * template) or refused, on purpose. Claimed from 'skipped' or 'failed' in one UPDATE, so pressing
 * the button twice sends it once.
 */
async function handleResend(body: Record<string, unknown>, started: number) {
  if (!isUuid(body.logId)) throw new HttpError(400, 'Choose the email to send again.');
  const run = await startRun(started);
  const { data, error } = await run.db
    .from('mail_log')
    .update({ status: 'sending', claimed_at: new Date().toISOString(), send_after: null })
    .eq('id', body.logId.toLowerCase())
    .eq('kind', 'confirmation')
    .in('status', ['skipped', 'failed'])
    .not('response_id', 'is', null)
    .select(LOG_COLUMNS);
  if (error) throw dbError('pick up that email', error);
  const [row] = (data ?? []) as unknown as LogRow[];
  if (!row) {
    throw new HttpError(409, 'That email is no longer waiting to be sent again: it was sent, or its registration was deleted. Reload the outbox.');
  }
  const { result, stop } = await sendConfirmation(run, row);
  return stop ? { result, stoppedBecause: stop } : { result };
}

/** Managers: every confirmation still waiting, oldest first, however old. */
async function handleFlush(started: number) {
  const run = await startRun(started);

  // A run that was stopped mid-send (the platform's time limit, a crash) can leave a claimed row in
  // 'sending' for good. One claimed more than fifteen minutes ago -- far past the 150-second limit
  // any run has -- is put back in the queue so this flush picks it up. Measured from the claim, not
  // from when the row was queued, so a row another run is sending right now is never touched.
  await run.db
    .from('mail_log')
    .update({ status: 'queued' })
    .eq('kind', 'confirmation')
    .eq('status', 'sending')
    .lt('claimed_at', new Date(Date.now() - 15 * 60 * 1000).toISOString());

  const { data, error, count } = await run.db
    .from('mail_log')
    .select('id', { count: 'exact' })
    .eq('kind', 'confirmation')
    .eq('status', 'queued')
    .order('created_at', { ascending: true })
    .limit(MAX_FLUSH);
  if (error) throw dbError('read the queued emails', error);
  const ids = ((data ?? []) as { id: string }[]).map((row) => row.id);

  // Whatever is past this run's cap is still waiting, and the portal sends another run for it.
  const counts = { sent: 0, requeued: 0, failed: 0, skipped: 0, remaining: Math.max(0, (count ?? ids.length) - ids.length) };
  let stopped: string | null = null;

  // Claimed one at a time, just before each is sent: if the run stops early (a limit, the time
  // budget) everything it did not reach is still plainly 'queued' for the next flush.
  for (const id of ids) {
    if (stopped || outOfTime(run)) {
      counts.remaining += 1;
      continue;
    }
    const [row] = await claimConfirmations(run, { id, includeDelayed: true });
    if (!row) continue; // Sent by someone else in the meantime.
    const { result, stop } = await sendConfirmation(run, row);
    counts[result] += 1;
    stopped = stop;
  }

  return stopped ? { ...counts, stoppedBecause: stopped } : counts;
}

// =============================================================================================
// Tickets
// =============================================================================================

function parseTicketIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new HttpError(400, 'Choose at least one ticket to email.');
  if (value.length > MAX_TICKETS_PER_SEND) {
    throw new HttpError(400, `You can email up to ${MAX_TICKETS_PER_SEND} tickets at a time. Please select fewer and send them in parts.`);
  }
  const ids = new Set<string>();
  for (const item of value) {
    if (!isUuid(item)) throw new HttpError(400, 'One of the selected tickets has an invalid id. Reload the page and try again.');
    ids.add(item.toLowerCase());
  }
  return [...ids];
}

/** Emails one ticket and records it in the outbox. */
async function sendTicket(
  run: Run,
  ticket: TicketRow,
  template: TemplateRow,
  userId: string,
  response: ResponseRow | undefined
): Promise<{ result: SendResult; stop: string | null }> {
  const email = asText(ticket.attendee_email).trim().toLowerCase();
  const to = { email, name: cleanPersonName(ticket.attendee_name) };
  const base: LogPatch = {
    kind: 'ticket',
    form_id: ticket.form_id,
    ticket_id: ticket.id,
    template_id: template.id,
    to_email: email,
    to_name: to.name,
    requested_by: userId,
  };

  const claim = await claimTicketSend(run, base);
  // Neither is sent a second time, and neither is written to the Outbox, where it would hide the
  // row of the send that has the ticket. Just emailed to this inbox: settled, so skipped. Being
  // emailed by another send: its outcome is unknown, so it is a failure the panel offers to try
  // again -- by then the Outbox says whether it went.
  if ('busy' in claim) return { result: { ticketId: ticket.id, status: 'failed', error: claim.busy }, stop: null };
  if ('skip' in claim) return { result: { ticketId: ticket.id, status: 'skipped', error: claim.skip }, stop: null };
  const rowId = claim.id;
  if (!rowId) {
    return {
      result: { ticketId: ticket.id, status: 'failed', error: 'This email could not be recorded in the Outbox, so it was not sent. Please try again.' },
      stop: null,
    };
  }

  try {
    const form = await getForm(run, ticket.form_id);
    // Sending a ticket is the point of this email, so it carries one whichever template was picked.
    const mail = await render(run, withTicketBlock(template), to, form?.title ?? '', ticket.code, answersByLabel(response));
    const delivery = await deliver(run, to, mail);

    if (delivery.ok) {
      await updateLogRow(run, rowId, {
        status: 'sent',
        subject: mail.subject,
        sent_at: new Date().toISOString(),
        provider_message_id: delivery.messageId,
        error: null,
      });
      return { result: { ticketId: ticket.id, status: 'sent' }, stop: null };
    }
    await updateLogRow(run, rowId, { status: 'failed', subject: mail.subject, error: delivery.error });
    return { result: { ticketId: ticket.id, status: 'failed', error: delivery.error }, stop: delivery.stopBatch ? delivery.error : null };
  } catch (error) {
    const known = error instanceof StepError || error instanceof HttpError;
    if (!known) console.error('send-mail: ticket email failed', error instanceof Error ? error.message : '');
    const reason = known ? (error as Error).message : 'Something went wrong while preparing this email. Please try again.';
    await updateLogRow(run, rowId, { status: 'failed', error: reason });
    return { result: { ticketId: ticket.id, status: 'failed', error: reason }, stop: null };
  }
}

/** Managers: email the chosen tickets with one template. */
async function handleSend(body: Record<string, unknown>, userId: string, started: number) {
  const ticketIds = parseTicketIds(body.ticketIds);
  if (!isUuid(body.templateId)) throw new HttpError(400, 'Choose a template to send.');
  const templateId = body.templateId.toLowerCase();

  const run = await startRun(started);
  const template = await getTemplate(run, templateId);
  if (!template) throw new HttpError(404, 'That template no longer exists. Reload the page and choose another one.');

  const tickets = await getRowsByIds<TicketRow>(run, 'tickets', TICKET_COLUMNS, ticketIds, 'read the tickets');
  const responseIds = [...new Set([...tickets.values()].map((t) => t.response_id).filter((id): id is string => Boolean(id)))];
  const responses = usesAnswerPlaceholders(template)
    ? await getRowsByIds<ResponseRow>(run, 'form_responses', 'id,answers,field_labels', responseIds, 'read the registrations')
    : new Map<string, ResponseRow>();

  const results: SendResult[] = [];
  const skippedRows: LogPatch[] = [];
  const notReached: TicketRow[] = [];
  let stopped: string | null = null;

  for (const id of ticketIds) {
    const ticket = tickets.get(id);
    if (!ticket) {
      results.push({ ticketId: id, status: 'skipped', error: 'This ticket has been deleted.' });
      continue;
    }

    // Nothing to send: recorded in the outbox too, so the portal can say why later.
    const email = asText(ticket.attendee_email).trim().toLowerCase();
    const skipReason =
      ticket.status === 'cancelled'
        ? 'This ticket is cancelled.'
        : !email
          ? 'This ticket has no email address.'
          : !isEmail(email)
            ? 'The email address on this ticket does not look valid.'
            : null;
    if (skipReason) {
      results.push({ ticketId: id, status: 'skipped', error: skipReason });
      skippedRows.push({
        kind: 'ticket',
        status: 'skipped',
        form_id: ticket.form_id,
        ticket_id: ticket.id,
        template_id: template.id,
        to_email: email,
        to_name: asText(ticket.attendee_name),
        requested_by: userId,
        error: skipReason,
      });
      continue;
    }

    if (stopped) {
      results.push({ ticketId: id, status: 'failed', error: stopped });
      notReached.push(ticket);
      continue;
    }
    if (outOfTime(run)) {
      results.push({ ticketId: id, status: 'failed', error: OUT_OF_TIME_MESSAGE });
      continue;
    }

    const { result, stop } = await sendTicket(run, ticket, template, userId, ticket.response_id ? responses.get(ticket.response_id) : undefined);
    results.push(result);
    stopped = stop;
  }

  // After a limit, the tickets the run never reached are logged as failed with the same reason,
  // so the Outbox shows exactly who still needs their ticket.
  const extraRows: LogPatch[] = [
    ...skippedRows,
    ...notReached.map((ticket) => ({
      kind: 'ticket',
      status: 'failed',
      form_id: ticket.form_id,
      ticket_id: ticket.id,
      template_id: template.id,
      to_email: asText(ticket.attendee_email).trim().toLowerCase(),
      to_name: asText(ticket.attendee_name),
      requested_by: userId,
      error: stopped,
    })),
  ];
  for (const part of chunk(extraRows, 200)) {
    const { error } = await run.db.from('mail_log').insert(part);
    if (error) console.error('send-mail: could not record skipped tickets', error.code ?? '', error.message ?? '');
  }

  return { results };
}

// =============================================================================================
// Test
// =============================================================================================

/** Managers: one template, filled with sample values, to an address of their choosing. */
async function handleTest(body: Record<string, unknown>, userId: string, started: number) {
  if (!isUuid(body.templateId)) throw new HttpError(400, 'Choose a template to test.');
  const to = asText(body.to).trim().toLowerCase();
  if (!isEmail(to)) throw new HttpError(400, 'Enter a valid email address to send the test to.');

  const run = await startRun(started);
  const template = await getTemplate(run, body.templateId.toLowerCase());
  if (!template) throw new HttpError(404, 'That template no longer exists. Reload the page and choose another one.');

  // The sample QR gets a file name no real ticket code can have, so it never stands in for one.
  const mail = await render(run, template, { email: to, name: SAMPLE.name }, SAMPLE.event, SAMPLE.ticketCode, sampleAnswers(template), SAMPLE.qrFile);

  const rowId = await insertLogRow(run, {
    kind: 'test',
    status: 'sending',
    template_id: template.id,
    to_email: to,
    to_name: '',
    subject: mail.subject,
    requested_by: userId,
    attempts: 1,
  });

  const delivery = await deliver(run, { email: to, name: '' }, mail);
  if (rowId) {
    await updateLogRow(
      run,
      rowId,
      delivery.ok
        ? { status: 'sent', sent_at: new Date().toISOString(), provider_message_id: delivery.messageId, error: null }
        : { status: 'failed', error: delivery.error }
    );
  }
  if (!delivery.ok) throw new HttpError(502, delivery.error);
  return { status: 'sent' };
}

// =============================================================================================
// Entry point
// =============================================================================================

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) });
  if (req.method !== 'POST') return json(req, 405, { error: 'The mail service only accepts POST requests.' });

  const started = Date.now();
  try {
    const body = await readBody(req);
    const action = asText(body.action);

    switch (action) {
      case 'status':
        return json(req, 200, { configured: CONFIGURED, provider: PROVIDER, from: FROM_EMAIL });
      case 'confirmation':
        return json(req, 200, await handleConfirmation(body, started));
      case 'send': {
        const userId = await requireManager(req);
        return json(req, 200, await handleSend(body, userId, started));
      }
      case 'test': {
        const userId = await requireManager(req);
        return json(req, 200, await handleTest(body, userId, started));
      }
      case 'flush': {
        await requireManager(req);
        return json(req, 200, await handleFlush(started));
      }
      case 'resend': {
        await requireManager(req);
        return json(req, 200, await handleResend(body, started));
      }
      default:
        throw new HttpError(400, 'Unknown request. The mail service understands status, confirmation, send, test, flush and resend.');
    }
  } catch (error) {
    if (error instanceof HttpError) return json(req, error.status, { error: error.message });
    if (error instanceof StepError) return json(req, 500, { error: error.message });
    console.error('send-mail: unexpected error', error instanceof Error ? error.message : '');
    return json(req, 500, { error: 'Something went wrong in the mail service. Please try again; if it keeps happening, check the send-mail logs in Supabase.' });
  }
});
