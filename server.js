import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { TONES, smartLine } from './jokes.js';

const here = dirname(fileURLToPath(import.meta.url));
export const STAMPS = ['APPROVED FOR ESCAPE', 'TRAITOR (AFFECTIONATE)', 'CHAIR NOW MINE', 'DO NOT REPLY ALL'];
// A stamp is a short text printed in one of these shapes. The team can add its own for everyone to reuse.
export const SHAPES = ['stamp', 'bottle', 'chocolate', 'plane'];
const MAX_STAMPS = 40;
const INKS = ['#121726', '#1546C0', '#B84300', '#D7263D', '#1B8A5A', '#7B2CBF', '#FFD400', '#FFFFFF'];
export const STICKERS = ['🎉', '🍾', '❤️', '😂', '😭', '👋', '✈️', '🌴', '☕', '🪑', '💼', '🏆', '⭐', '🔥', '👑', '🕶️', '🥸', '🎈', '🍰', '🚀', '🌈', '🦄', '🫡', '💩'];
export const TEMPLATES = ['wanted', 'diploma', 'postcard', 'news', 'meme'];
const WIDTHS = [3, 6, 12, 18];
const ROASTS = ['gentle', 'office', 'spicy'];
export const REACTIONS = [['👍', 'Like'], ['😂', 'Funny'], ['😍', 'Love it'], ['😮', 'Wow'], ['😢', 'Will miss you']];
const MAX_MESSAGES = 300;
const CODE_DAYS = 30;
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const asset = (name, type) => [readFileSync(join(here, 'public', name)), type];
const PAGE = asset('index.html', 'text/html; charset=utf-8');
const ASSETS = {
  '/': PAGE, '/w': PAGE, '/reveal': PAGE, '/admin': PAGE,
  '/app.js': asset('app.js', 'text/javascript; charset=utf-8'),
  '/style.css': asset('style.css', 'text/css; charset=utf-8')
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS farewells (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, destination TEXT NOT NULL, reveal_at INTEGER NOT NULL,
      roast TEXT NOT NULL, jokes TEXT NOT NULL, sign_token TEXT UNIQUE NOT NULL,
      reveal_token TEXT UNIQUE NOT NULL, admin_token TEXT UNIQUE NOT NULL, created_at INTEGER NOT NULL
    );
    ${CARDS}
    -- One reaction of each kind per browser (voter: random id kept in the browser, no account).
    CREATE TABLE IF NOT EXISTS reactions (
      card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL, voter TEXT NOT NULL, PRIMARY KEY (card_id, emoji, voter)
    ) WITHOUT ROWID;
    -- A request waits for its code to be entered; then it is linked to the farewell it opened.
    CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, reveal_at INTEGER NOT NULL,
      reason TEXT NOT NULL, photo BLOB, req_name TEXT NOT NULL, req_email TEXT NOT NULL, req_phone TEXT NOT NULL,
      created_at INTEGER NOT NULL, farewell_id INTEGER REFERENCES farewells(id) ON DELETE CASCADE
    );
  `);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('farewells') WHERE name = 'photo_key'").get()) {
    db.exec('ALTER TABLE farewells ADD COLUMN photo BLOB; ALTER TABLE farewells ADD COLUMN photo_key TEXT;');
  }
  // Public: listed on the first page, where anyone can open the wall and write.
  for (const table of ['farewells', 'requests']) {
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = 'public'`).get()) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN public INTEGER NOT NULL DEFAULT 0`);
    }
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('cards') WHERE name = 'stamp_shape'").get()) {
    db.exec("ALTER TABLE cards ADD COLUMN stamp_shape TEXT NOT NULL DEFAULT 'stamp'");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('cards') WHERE name = 'art'").get()) {
    db.exec("ALTER TABLE cards ADD COLUMN art TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`CREATE TABLE IF NOT EXISTS stamps (
    id INTEGER PRIMARY KEY, farewell_id INTEGER NOT NULL REFERENCES farewells(id) ON DELETE CASCADE,
    shape TEXT NOT NULL, label TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (farewell_id, shape, label)
  )`);
  migrate(db);
  return db;
}

// A card combines any of: text, photo, drawing (on top of the photo), stamp.
const CARDS = `CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY, farewell_id INTEGER NOT NULL REFERENCES farewells(id) ON DELETE CASCADE,
  text TEXT NOT NULL, drawing TEXT NOT NULL, ink TEXT NOT NULL, stamp TEXT NOT NULL,
  photo BLOB, photo_key TEXT UNIQUE, author TEXT NOT NULL, created_at INTEGER NOT NULL,
  stamp_shape TEXT NOT NULL DEFAULT 'stamp', art TEXT NOT NULL DEFAULT ''
);`;

// Moves version 1 messages (one kind each) into cards, once.
function migrate(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'").get()) return;
  db.exec(`BEGIN;
    INSERT INTO cards (id, farewell_id, text, drawing, ink, stamp, author, created_at)
      SELECT id, farewell_id, CASE kind WHEN 'text' THEN body ELSE '' END, CASE kind WHEN 'draw' THEN body ELSE '' END,
             ink, CASE kind WHEN 'stamp' THEN body ELSE '' END, author, created_at FROM messages;
    DROP TABLE messages;
    COMMIT;`);
}

// The picture of a card beyond the photo: coloured strokes, stickers placed by hand, and a template.
// Everything is checked and rebuilt here, so only known shapes reach the other browsers.
function readArt(value) {
  if (value == null || value === '') return null;
  const bad = () => new HttpError(400, 'That drawing is not readable.');
  if (typeof value !== 'object') throw bad();
  const strokes = Array.isArray(value.strokes) ? value.strokes : [];
  const stickers = Array.isArray(value.stickers) ? value.stickers : [];
  if (strokes.length > 300 || stickers.length > 30) throw bad();
  const within = (n, min, max) => typeof n === 'number' && n >= min && n <= max;
  let ink = 0;
  const art = {
    strokes: strokes.map((s) => {
      if (!s || typeof s.d !== 'string' || !/^M[ML0-9 l.-]+$/.test(s.d) || !INKS.includes(s.c) || !WIDTHS.includes(s.w)) throw bad();
      ink += s.d.length;
      return { d: s.d, c: s.c, w: s.w, h: s.h === true };
    }),
    stickers: stickers.map((s) => {
      if (!s || !STICKERS.includes(s.e) || !within(s.x, 0, 360) || !within(s.y, 0, 240) || !within(s.s, 0.4, 5) || !within(s.r, -360, 360)) throw bad();
      return { e: s.e, x: Math.round(s.x), y: Math.round(s.y), s: Math.round(s.s * 100) / 100, r: Math.round(s.r) };
    }),
    template: TEMPLATES.includes(value.template) ? value.template : ''
  };
  if (ink > 60_000) throw bad();
  return art;
}

function decodePhoto(value) {
  if (!value) return null;
  const match = typeof value === 'string' && /^data:image\/jpeg;base64,([A-Za-z0-9+/]+=*)$/.exec(value);
  const bytes = match && Buffer.from(match[1], 'base64');
  if (!bytes || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new HttpError(400, 'The photo must be a JPEG.');
  if (bytes.length > 300_000) throw new HttpError(413, 'The photo is too big.');
  return bytes;
}

// Fixed window, in memory: enough for one small server.
function limiter() {
  const hits = new Map();
  return (key, max, windowMs) => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    let entry = hits.get(key);
    if (!entry || entry.until < now) hits.set(key, (entry = { count: 0, until: now + windowMs }));
    if (++entry.count > max) throw new HttpError(429, 'Too many requests. Take a coffee break and retry.');
  };
}

async function readJson(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 650_000) throw new HttpError(413, 'That is too big. Draw a smaller potato.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object') return value;
  } catch { /* handled below */ }
  throw new HttpError(400, 'Invalid JSON.');
}

function str(value, max, label, required = true) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (required && !text) throw new HttpError(400, `${label} is required.`);
  if (text.length > max) throw new HttpError(400, `${label} is too long (max ${max}).`);
  return text;
}

// Requests are emailed to the host (MAIL_TO), who passes the code on to the person asking.
// Two ways to send: the Hostinger Mail API (a token, no password), or any SMTP account.
async function mailSender() {
  const { HOSTINGER_MAIL_TOKEN: token, MAIL_TO, SMTP_HOST, SMTP_USER, SMTP_PASS } = process.env;
  if (token && MAIL_TO) {
    const call = async (path, body) => {
      const res = await fetch('https://api.mail.hostinger.com/api/v1' + path, {
        method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body)
      });
      if (!res.ok) throw new Error(`Mail API answered ${res.status}`);
      return res.status === 204 ? null : res.json();
    };
    let mailbox;
    return async (mail) => {
      if (!mailbox) {
        const { mailboxes } = (await call('/me')).data;
        mailbox = (mailboxes.find((m) => m.address === process.env.MAIL_FROM) || mailboxes[0]).resourceId;
      }
      await call(`/mailboxes/${mailbox}/send`, {
        to: [MAIL_TO], displayName: 'Leave a Message', subject: mail.subject, text: mail.text,
        attachments: mail.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: Buffer.from(a.content).toString('base64') }))
      });
    };
  }
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS || !MAIL_TO) return null;
  const { createTransport } = await import('nodemailer');
  const port = Number(process.env.SMTP_PORT) || 465;
  const transport = createTransport({ host: SMTP_HOST, port, secure: port === 465, auth: { user: SMTP_USER, pass: SMTP_PASS } });
  return (mail) => transport.sendMail({ from: process.env.MAIL_FROM || SMTP_USER, to: MAIL_TO, ...mail });
}

function requestMail(r, code) {
  const text = [
    'New request for a farewell space.', '',
    `Person leaving: ${r.name}`,
    `Reveal date: ${new Date(r.revealAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    `Why: ${r.reason || '(not given)'}`,
    `Photo: ${r.photo ? 'attached' : 'none'}`,
    `Public: ${r.public ? 'yes (listed on the first page, anyone can write)' : 'no (by link only)'}`, '',
    `Asked by: ${r.reqName}`, `Email: ${r.reqEmail}`, `Phone: ${r.reqPhone}`, '',
    `Code: ${code}`, '',
    `To accept, send this code to ${r.reqEmail}.`,
    `They enter it on ${process.env.PUBLIC_URL || 'the first page'} to open the space, within ${CODE_DAYS} days. Later the same code shows them their links again.`,
    'To refuse, do nothing.'
  ].join('\n');
  return {
    subject: `Leave a Message: request for ${r.name}`.replace(/\s+/g, ' '), text, replyTo: r.reqEmail,
    attachments: r.photo ? [{ filename: 'photo.jpg', content: r.photo, contentType: 'image/jpeg' }] : []
  };
}

export function createApp({ dbFile = process.env.DB_FILE || join(here, 'data', 'farewell.db'), sendMail } = {}) {
  const db = openDb(dbFile);
  const mailer = sendMail ? Promise.resolve(sendMail) : mailSender();
  const limit = limiter();

  const ip = (req) => (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-for']?.split(',').pop().trim())
    || req.socket.remoteAddress;

  function farewellFor(req, column) {
    const token = String(req.headers['x-token'] || '');
    const row = token && db.prepare(`SELECT * FROM farewells WHERE ${column} = ?`).get(token);
    if (!row) throw new HttpError(404, 'This link does not lead to any gate.');
    return row;
  }

  const publicInfo = (f) => ({ name: f.name, destination: f.destination, revealAt: f.reveal_at, photo: f.photo_key });
  const customStamps = (f) => db.prepare('SELECT id, shape, label FROM stamps WHERE farewell_id = ? ORDER BY id').all(f.id);
  const stampsOf = (f) => [...STAMPS.map((label) => ({ shape: 'stamp', label })), ...customStamps(f).map(({ shape, label }) => ({ shape, label }))];
  const voterOf = (req) => {
    const voter = String(req.headers['x-voter'] || '');
    return /^[A-Za-z0-9_-]{16,40}$/.test(voter) ? voter : '';
  };
  // Counts per emoji, in the fixed order; "mine" marks what this browser already chose.
  function reactionsOf(rows) {
    return REACTIONS.map(([emoji]) => rows.find((r) => r.emoji === emoji))
      .filter(Boolean).map((r) => ({ emoji: r.emoji, count: r.n, mine: Boolean(r.mine) }));
  }
  function messagesOf(f, voter = '') {
    const cards = db.prepare('SELECT id, text, drawing, ink, stamp, stamp_shape AS stampShape, art, photo_key AS photo, author FROM cards WHERE farewell_id = ? ORDER BY id DESC').all(f.id);
    const rows = db.prepare(`SELECT card_id, emoji, COUNT(*) AS n, MAX(voter = ?) AS mine FROM reactions
      WHERE card_id IN (SELECT id FROM cards WHERE farewell_id = ?) GROUP BY card_id, emoji`).all(voter, f.id);
    return cards.map((c) => ({ ...c, art: c.art ? JSON.parse(c.art) : null, reactions: reactionsOf(rows.filter((r) => r.card_id === c.id)) }));
  }

  const routes = {
    'GET /api/config': async () => ({ requestsOpen: Boolean(await mailer), stamps: STAMPS, shapes: SHAPES, inks: INKS, stickers: STICKERS, templates: TEMPLATES, tones: TONES, reactions: REACTIONS.map(([emoji, label]) => ({ emoji, label })) }),

    // Step 1: anyone may ask. Nothing opens until the host has passed the code on.
    'POST /api/requests': async (req) => {
      limit('request:' + ip(req), 5, 3_600_000);
      limit('request-all', 50, 86_400_000);
      const send = await mailer;
      if (!send) throw new HttpError(503, 'Requests are not open on this server yet.');
      const body = await readJson(req);
      const r = {
        name: str(body.name, 60, 'Name'), revealAt: Date.parse(body.revealAt), reason: str(body.reason, 500, 'Message', false),
        photo: decodePhoto(body.photo), reqName: str(body.reqName, 80, 'Your name'),
        reqEmail: str(body.reqEmail, 120, 'Your email'), reqPhone: str(body.reqPhone, 30, 'Your phone'), public: body.public === true
      };
      if (!Number.isFinite(r.revealAt)) throw new HttpError(400, 'Reveal date is required.');
      if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(r.reqEmail)) throw new HttpError(400, 'That email does not look right.');
      if (!/^[0-9 +().-]{6,30}$/.test(r.reqPhone)) throw new HttpError(400, 'That phone number does not look right.');
      db.prepare('DELETE FROM requests WHERE farewell_id IS NULL AND created_at < ?').run(Date.now() - CODE_DAYS * 86_400_000);
      const letters = [...randomBytes(8)].map((b) => CODE_LETTERS[b % 32]).join('');
      const code = `${letters.slice(0, 4)}-${letters.slice(4)}`;
      const { lastInsertRowid } = db.prepare(`INSERT INTO requests (code, name, reveal_at, reason, photo, req_name, req_email, req_phone, created_at, public)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(code, r.name, r.revealAt, r.reason, r.photo, r.reqName, r.reqEmail, r.reqPhone, Date.now(), Number(r.public));
      try {
        await send(requestMail(r, code));
      } catch (error) {
        console.error('Request email failed:', error.message);
        db.prepare('DELETE FROM requests WHERE id = ?').run(lastInsertRowid);
        throw new HttpError(502, 'The request could not be sent. Please try again later.');
      }
      return { ok: true };
    },

    // Step 2: the code received from the host opens the space. Entered again later, it gives the links back.
    'POST /api/confirm': async (req) => {
      limit('confirm:' + ip(req), 10, 600_000);
      const body = await readJson(req);
      const letters = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const r = db.prepare('SELECT * FROM requests WHERE code = ?').get(`${letters.slice(0, 4)}-${letters.slice(4)}`);
      if (r?.farewell_id) {
        const f = db.prepare('SELECT * FROM farewells WHERE id = ?').get(r.farewell_id);
        return { name: f.name, sign: f.sign_token, reveal: f.reveal_token, admin: f.admin_token, existing: true };
      }
      if (!r || r.created_at < Date.now() - CODE_DAYS * 86_400_000) throw new HttpError(404, 'This code is unknown or expired.');
      const tokens = [0, 1, 2].map(() => randomBytes(18).toString('base64url'));
      const { lastInsertRowid } = db.prepare(`INSERT INTO farewells (name, destination, reveal_at, roast, jokes, sign_token, reveal_token, admin_token, created_at, photo, photo_key, public)
        VALUES (?, 'Somewhere better', ?, 'office', '', ?, ?, ?, ?, ?, ?, ?)`).run(
        r.name, r.reveal_at, ...tokens, Date.now(), r.photo, r.photo && randomBytes(18).toString('base64url'), r.public);
      db.prepare('UPDATE requests SET farewell_id = ?, photo = NULL WHERE id = ?').run(lastInsertRowid, r.id);
      return { name: r.name, sign: tokens[0], reveal: tokens[1], admin: tokens[2] };
    },

    // Gates their organiser chose to show on the first page; the link lets anyone write.
    'GET /api/public': () => ({
      gates: db.prepare(`SELECT name, reveal_at AS revealAt, photo_key AS photo, sign_token AS sign,
        (SELECT COUNT(*) FROM cards WHERE farewell_id = farewells.id) AS messages
        FROM farewells WHERE public = 1 ORDER BY id DESC LIMIT 50`).all()
    }),

    'GET /api/wall': (req) => {
      const f = farewellFor(req, 'sign_token');
      return { ...publicInfo(f), stamps: stampsOf(f), messages: messagesOf(f, voterOf(req)) };
    },

    // A stamp made by one colleague is offered to everyone on this wall.
    'POST /api/stamps': async (req) => {
      const f = farewellFor(req, 'sign_token');
      limit('stamp:' + ip(req), 20, 600_000);
      const body = await readJson(req);
      const label = str(body.label, 30, 'Stamp text').replace(/\s+/g, ' ');
      if (!SHAPES.includes(body.shape)) throw new HttpError(400, 'Unknown stamp shape.');
      if (!stampsOf(f).some((s) => s.shape === body.shape && s.label === label)) {
        if (customStamps(f).length >= MAX_STAMPS) throw new HttpError(409, 'The stamp drawer is full.');
        db.prepare('INSERT INTO stamps (farewell_id, shape, label, created_at) VALUES (?, ?, ?, ?)').run(f.id, body.shape, label, Date.now());
      }
      return { stamps: stampsOf(f), stamp: { shape: body.shape, label } };
    },

    // Same call again takes the reaction back.
    'POST /api/reactions': async (req) => {
      const f = farewellFor(req, 'sign_token');
      limit('react:' + ip(req), 300, 600_000);
      const voter = voterOf(req);
      if (!voter) throw new HttpError(400, 'Reactions need a browser that remembers you.');
      const body = await readJson(req);
      if (!REACTIONS.some(([emoji]) => emoji === body.emoji)) throw new HttpError(400, 'Unknown reaction.');
      const card = db.prepare('SELECT id FROM cards WHERE id = ? AND farewell_id = ?').get(Number(body.id) || 0, f.id);
      if (!card) throw new HttpError(404, 'This card has left the wall.');
      const gone = db.prepare('DELETE FROM reactions WHERE card_id = ? AND emoji = ? AND voter = ?').run(card.id, body.emoji, voter);
      if (!gone.changes) db.prepare('INSERT INTO reactions (card_id, emoji, voter) VALUES (?, ?, ?)').run(card.id, body.emoji, voter);
      const rows = db.prepare('SELECT emoji, COUNT(*) AS n, MAX(voter = ?) AS mine FROM reactions WHERE card_id = ? GROUP BY emoji').all(voter, card.id);
      return { reactions: reactionsOf(rows) };
    },

    'POST /api/messages': async (req) => {
      const f = farewellFor(req, 'sign_token');
      limit('post:' + ip(req), 60, 600_000);
      const body = await readJson(req);
      const text = str(body.text, 400, 'Message', false);
      const stamp = body.stamp || '';
      const stampShape = SHAPES.includes(body.stampShape) ? body.stampShape : 'stamp';
      if (stamp && !stampsOf(f).some((s) => s.shape === stampShape && s.label === stamp)) throw new HttpError(400, 'Unknown stamp.');
      const drawing = body.drawing || '';
      if (drawing && !(typeof drawing === 'string' && drawing.length <= 40_000 && /^M[ML0-9 l.-]+$/.test(drawing))) {
        throw new HttpError(400, 'That drawing is not readable.');
      }
      const ink = INKS.includes(body.ink) ? body.ink : INKS[0];
      const photo = decodePhoto(body.photo);
      const art = readArt(body.art);
      if (!text && !stamp && !drawing && !photo && !art?.strokes.length && !art?.stickers.length) throw new HttpError(400, 'The card is empty.');
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM cards WHERE farewell_id = ?').get(f.id);
      if (n >= MAX_MESSAGES) throw new HttpError(409, 'The plane is full.');
      db.prepare(`INSERT INTO cards (farewell_id, text, drawing, ink, stamp, stamp_shape, photo, photo_key, author, created_at, art)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(f.id, text, drawing, ink, stamp, stampShape, photo, photo && randomBytes(18).toString('base64url'),
          str(body.author, 40, 'Signature', false), Date.now(), art ? JSON.stringify(art) : '');
      return { ok: true };
    },

    'POST /api/jokes': async (req) => {
      const f = farewellFor(req, 'sign_token');
      limit('joke:' + ip(req), 20, 600_000);
      limit('joke-all', Number(process.env.JOKES_PER_DAY) || 500, 86_400_000);
      const { tone } = await readJson(req);
      if (!TONES.includes(tone)) throw new HttpError(400, 'Unknown tone.');
      return smartLine(f, tone);
    },

    'GET /api/reveal': (req) => {
      const f = farewellFor(req, 'reveal_token');
      if (Date.now() < f.reveal_at) return { ...publicInfo(f), locked: true };
      return { ...publicInfo(f), locked: false, messages: messagesOf(f).reverse() };
    },

    'GET /api/admin': (req) => {
      const f = farewellFor(req, 'admin_token');
      return { ...publicInfo(f), public: Boolean(f.public), sign: f.sign_token, reveal: f.reveal_token, stamps: customStamps(f), messages: messagesOf(f) };
    },

    'POST /api/admin/delete-message': async (req) => {
      const f = farewellFor(req, 'admin_token');
      const { id } = await readJson(req);
      db.prepare('DELETE FROM cards WHERE id = ? AND farewell_id = ?').run(Number(id) || 0, f.id);
      return { ok: true };
    },

    'POST /api/admin/public': async (req) => {
      const f = farewellFor(req, 'admin_token');
      const body = await readJson(req);
      db.prepare('UPDATE farewells SET public = ? WHERE id = ?').run(Number(body.public === true), f.id);
      return { public: body.public === true };
    },

    // Cards already carrying the stamp keep it; it only leaves the drawer.
    'POST /api/admin/delete-stamp': async (req) => {
      const f = farewellFor(req, 'admin_token');
      const { id } = await readJson(req);
      db.prepare('DELETE FROM stamps WHERE id = ? AND farewell_id = ?').run(Number(id) || 0, f.id);
      return { ok: true };
    },

    'POST /api/admin/delete-farewell': async (req) => {
      const f = farewellFor(req, 'admin_token');
      await readJson(req);
      db.prepare('DELETE FROM farewells WHERE id = ?').run(f.id);
      return { ok: true };
    }
  };

  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const path = req.url.split('?')[0];
      if (req.method === 'GET' && Object.hasOwn(ASSETS, path)) {
        const [content, type] = ASSETS[path];
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
        return res.end(content);
      }
      // Photos are reached by an unguessable key, handed out only with the cards.
      if (req.method === 'GET' && path.startsWith('/photo/')) {
        const row = db.prepare('SELECT photo FROM cards WHERE photo_key = ?').get(path.slice(7))
          || db.prepare('SELECT photo FROM farewells WHERE photo_key = ?').get(path.slice(7));
        if (!row) throw new HttpError(404, 'Not found.');
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-cache' });
        return res.end(Buffer.from(row.photo));
      }
      const key = `${req.method} ${path}`;
      if (!Object.hasOwn(routes, key)) throw new HttpError(404, 'Not found.');
      const result = await routes[key](req);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(result));
    } catch (error) {
      if (!error.status) console.error(error);
      res.writeHead(error.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.status ? error.message : 'Something broke on our side.' }));
    }
  });
  server.on('close', () => db.close());
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3100;
  const host = process.env.HOST || '127.0.0.1';
  createApp().listen(port, host, () => console.log(`Farewell Wall on http://${host}:${port}`));
}

// © Pejman GOHARI @ ORBii · https://orbii.fr
