import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { TONES, smartLine } from './jokes.js';

const here = dirname(fileURLToPath(import.meta.url));
export const STAMPS = ['APPROVED FOR ESCAPE', 'TRAITOR (AFFECTIONATE)', 'CHAIR NOW MINE', 'DO NOT REPLY ALL'];
const INKS = ['#121726', '#1546C0', '#B84300'];
const ROASTS = ['gentle', 'office', 'spicy'];
const MAX_MESSAGES = 300;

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
  `);
  migrate(db);
  return db;
}

// A card combines any of: text, photo, drawing (on top of the photo), stamp.
const CARDS = `CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY, farewell_id INTEGER NOT NULL REFERENCES farewells(id) ON DELETE CASCADE,
  text TEXT NOT NULL, drawing TEXT NOT NULL, ink TEXT NOT NULL, stamp TEXT NOT NULL,
  photo BLOB, photo_key TEXT UNIQUE, author TEXT NOT NULL, created_at INTEGER NOT NULL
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
    if (size > 500_000) throw new HttpError(413, 'That is too big. Draw a smaller potato.');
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

const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

export function createApp({ dbFile = process.env.DB_FILE || join(here, 'data', 'farewell.db'), createPassword = process.env.CREATE_PASSWORD || '' } = {}) {
  const db = openDb(dbFile);
  const limit = limiter();

  const ip = (req) => (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-for']?.split(',').pop().trim())
    || req.socket.remoteAddress;

  function farewellFor(req, column) {
    const token = String(req.headers['x-token'] || '');
    const row = token && db.prepare(`SELECT * FROM farewells WHERE ${column} = ?`).get(token);
    if (!row) throw new HttpError(404, 'This link does not lead to any gate.');
    return row;
  }

  const publicInfo = (f) => ({ name: f.name, destination: f.destination, revealAt: f.reveal_at });
  const messagesOf = (f) => db.prepare('SELECT id, text, drawing, ink, stamp, photo_key AS photo, author FROM cards WHERE farewell_id = ? ORDER BY id DESC').all(f.id);

  const routes = {
    'GET /api/config': () => ({ passwordRequired: Boolean(createPassword), stamps: STAMPS, inks: INKS, tones: TONES }),

    'POST /api/farewells': async (req) => {
      limit('create:' + ip(req), 10, 3_600_000);
      const body = await readJson(req);
      if (createPassword && !same(String(body.password || ''), createPassword)) throw new HttpError(403, 'Wrong creation password.');
      const revealAt = Date.parse(body.revealAt);
      if (!Number.isFinite(revealAt)) throw new HttpError(400, 'Reveal date is required.');
      if (!ROASTS.includes(body.roast)) throw new HttpError(400, 'Unknown roast level.');
      const tokens = [0, 1, 2].map(() => randomBytes(18).toString('base64url'));
      db.prepare(`INSERT INTO farewells (name, destination, reveal_at, roast, jokes, sign_token, reveal_token, admin_token, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        str(body.name, 60, 'Name'), str(body.destination, 100, 'Destination', false) || 'Somewhere better',
        revealAt, body.roast, str(body.jokes, 300, 'Inside jokes', false), ...tokens, Date.now());
      return { sign: tokens[0], reveal: tokens[1], admin: tokens[2] };
    },

    'GET /api/wall': (req) => {
      const f = farewellFor(req, 'sign_token');
      return { ...publicInfo(f), messages: messagesOf(f) };
    },

    'POST /api/messages': async (req) => {
      const f = farewellFor(req, 'sign_token');
      limit('post:' + ip(req), 60, 600_000);
      const body = await readJson(req);
      const text = str(body.text, 400, 'Message', false);
      const stamp = body.stamp || '';
      if (stamp && !STAMPS.includes(stamp)) throw new HttpError(400, 'Unknown stamp.');
      const drawing = body.drawing || '';
      if (drawing && !(typeof drawing === 'string' && drawing.length <= 40_000 && /^M[ML0-9 l.-]+$/.test(drawing))) {
        throw new HttpError(400, 'That drawing is not readable.');
      }
      const ink = INKS.includes(body.ink) ? body.ink : INKS[0];
      const photo = decodePhoto(body.photo);
      if (!text && !stamp && !drawing && !photo) throw new HttpError(400, 'The card is empty.');
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM cards WHERE farewell_id = ?').get(f.id);
      if (n >= MAX_MESSAGES) throw new HttpError(409, 'The plane is full.');
      db.prepare(`INSERT INTO cards (farewell_id, text, drawing, ink, stamp, photo, photo_key, author, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(f.id, text, drawing, ink, stamp, photo, photo && randomBytes(18).toString('base64url'),
          str(body.author, 40, 'Signature', false), Date.now());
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
      return { ...publicInfo(f), sign: f.sign_token, reveal: f.reveal_token, messages: messagesOf(f) };
    },

    'POST /api/admin/delete-message': async (req) => {
      const f = farewellFor(req, 'admin_token');
      const { id } = await readJson(req);
      db.prepare('DELETE FROM cards WHERE id = ? AND farewell_id = ?').run(Number(id) || 0, f.id);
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
        const row = db.prepare('SELECT photo FROM cards WHERE photo_key = ?').get(path.slice(7));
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

// CC Pejman GOHARI @ ORBii · https://orbii.fr
