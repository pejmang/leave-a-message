import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server.js';

delete process.env.ANTHROPIC_API_KEY;
const JPEG = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');

async function start() {
  const mails = [];
  const server = createApp({ dbFile: ':memory:', sendMail: async (mail) => { mails.push(mail); } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { token = '', body } = {}) => {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Token': token, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body)
    });
    return { status: res.status, data: await res.json() };
  };
  // Asks for a space, reads the code from the email to the host, opens the space.
  const open = async (revealAt) => {
    await call('/api/requests', { body: ask(revealAt) });
    const code = /Code: (\S+)/.exec(mails.at(-1).text)[1];
    return (await call('/api/confirm', { body: { code } })).data;
  };
  return { server, call, mails, open };
}

const ask = (revealAt) => ({ name: 'Alex', revealAt, reason: 'Team gift', reqName: 'Sam Doe', reqEmail: 'sam@example.com', reqPhone: '+33 6 00 00 00 00' });

test('full journey, locked until reveal, organiser moderates', async () => {
  const { server, call, mails } = await start();
  try {
    assert.equal((await call('/api/requests', { body: { ...ask('2999-01-01'), reqEmail: 'nope' } })).status, 400);
    assert.equal((await call('/api/requests', { body: { ...ask('2999-01-01'), reqPhone: '' } })).status, 400);
    assert.equal(mails.length, 0);

    assert.equal((await call('/api/requests', { body: { ...ask('2999-01-01'), photo: JPEG } })).status, 200);
    const [mail] = mails;
    assert.equal(mail.replyTo, 'sam@example.com');
    assert.match(mail.text, /Alex[^]*Team gift[^]*Sam Doe[^]*\+33 6 00 00 00 00/);
    assert.equal(mail.attachments.length, 1);
    const code = /Code: ([A-Z2-9]{4}-[A-Z2-9]{4})/.exec(mail.text)[1];
    // Nothing opens without the code; the code works once, typed loosely.
    assert.equal((await call('/api/confirm', { body: { code: 'AAAA-AAAA' } })).status, 404);
    const { data: links } = await call('/api/confirm', { body: { code: ' ' + code.toLowerCase().replace('-', ' ') } });
    // Entered again, the code gives the same links back.
    const again = await call('/api/confirm', { body: { code } });
    assert.equal(again.data.existing, true);
    assert.equal(again.data.admin, links.admin);
    // Listed on the first page only once the organiser makes it public.
    assert.deepEqual((await call('/api/public')).data.gates, []);
    await call('/api/admin/public', { token: links.admin, body: { public: true } });
    assert.equal((await call('/api/public')).data.gates[0].sign, links.sign);
    assert.equal((await call('/api/admin/public', { token: links.sign, body: { public: false } })).status, 404);
    const sign = links.sign;
    assert.ok((await call('/api/wall', { token: sign })).data.photo);
    assert.equal((await call('/api/messages', { token: sign, body: { text: 'bye', drawing: 'M1 2 l0.1 0 L3 4', stamp: 'CHAIR NOW MINE', photo: JPEG } })).status, 200);
    assert.equal((await call('/api/messages', { token: sign, body: { drawing: 'M1 2 l0.1 0 L3 4' } })).status, 200);
    assert.equal((await call('/api/messages', { token: sign, body: { drawing: '<script>' } })).status, 400);
    assert.equal((await call('/api/messages', { token: sign, body: {} })).status, 400);
    assert.equal((await call('/api/messages', { token: sign, body: { photo: 'data:image/jpeg;base64,PHN2Zz4=' } })).status, 400);
    assert.equal((await call('/api/messages', { token: sign, body: { text: 'x'.repeat(401) } })).status, 400);
    assert.equal((await call('/api/messages', { token: links.reveal, body: { text: 'no' } })).status, 404);

    // A home-made stamp joins the drawer of this wall and can then be used on a card.
    assert.equal((await call('/api/messages', { token: sign, body: { stamp: 'Santé', stampShape: 'bottle' } })).status, 400);
    assert.equal((await call('/api/stamps', { token: sign, body: { shape: 'rocket', label: 'x' } })).status, 400);
    const made = await call('/api/stamps', { token: sign, body: { shape: 'bottle', label: ' Santé ' } });
    assert.deepEqual(made.data.stamps.at(-1), { shape: 'bottle', label: 'Santé' });
    await call('/api/stamps', { token: sign, body: { shape: 'bottle', label: 'Santé' } });
    assert.equal((await call('/api/wall', { token: sign })).data.stamps.length, 5);
    assert.equal((await call('/api/messages', { token: sign, body: { stamp: 'Santé', stampShape: 'bottle' } })).status, 200);
    assert.equal((await call('/api/wall', { token: sign })).data.messages[0].stampShape, 'bottle');
    const drawer = (await call('/api/admin', { token: links.admin })).data.stamps;
    await call('/api/admin/delete-stamp', { token: links.admin, body: { id: drawer[0].id } });
    assert.equal((await call('/api/wall', { token: sign })).data.stamps.length, 4);
    await call('/api/admin/delete-message', { token: links.admin, body: { id: (await call('/api/wall', { token: sign })).data.messages[0].id } });

    // Strokes, stickers and a template travel with the card; anything unknown is refused.
    const art = { strokes: [{ d: 'M1 2 L3 4', c: '#D7263D', w: 12, h: true }], stickers: [{ e: '🎉', x: 100.4, y: 50, s: 1.234, r: -15 }], template: 'wanted' };
    assert.equal((await call('/api/messages', { token: sign, body: { art } })).status, 200);
    assert.deepEqual((await call('/api/wall', { token: sign })).data.messages[0].art,
      { strokes: [{ d: 'M1 2 L3 4', c: '#D7263D', w: 12, h: true }], stickers: [{ e: '🎉', x: 100, y: 50, s: 1.23, r: -15 }], template: 'wanted' });
    for (const wrong of [{ strokes: [{ d: 'M1 2"/><script>', c: '#D7263D', w: 12 }] }, { strokes: [{ d: 'M1 2', c: 'red', w: 12 }] },
      { stickers: [{ e: '<b>', x: 1, y: 1, s: 1, r: 0 }] }, { stickers: [{ e: '🎉', x: 999, y: 1, s: 1, r: 0 }] }, 'nope']) {
      assert.equal((await call('/api/messages', { token: sign, body: { text: 'x', art: wrong } })).status, 400);
    }
    assert.equal((await call('/api/messages', { token: sign, body: { art: { template: 'meme' } } })).status, 400);
    await call('/api/admin/delete-message', { token: links.admin, body: { id: (await call('/api/wall', { token: sign })).data.messages[0].id } });

    const reveal = await call('/api/reveal', { token: links.reveal });
    assert.equal(reveal.data.locked, true);
    assert.equal(reveal.data.messages, undefined);
    assert.equal((await call('/api/admin', { token: sign })).status, 404);

    const admin = await call('/api/admin', { token: links.admin });
    assert.equal(admin.data.messages.length, 2);
    const full = admin.data.messages[1];
    assert.ok(full.text && full.drawing && full.stamp && full.photo);
    await call('/api/admin/delete-message', { token: links.admin, body: { id: admin.data.messages[0].id } });
    assert.equal((await call('/api/wall', { token: sign })).data.messages.length, 1);

    const joke = await call('/api/jokes', { token: sign, body: { tone: 'Haiku' } });
    assert.equal(joke.data.source, 'built-in');

    await call('/api/admin/delete-farewell', { token: links.admin, body: {} });
    assert.equal((await call('/api/wall', { token: sign })).status, 404);
  } finally {
    server.close();
  }
});

test('reactions: one of each kind per browser, taken back on the second click', async () => {
  const { server, call, open } = await start();
  try {
    const links = await open('2000-01-01');
    await call('/api/messages', { token: links.sign, body: { text: 'bye' } });
    const base = `http://127.0.0.1:${server.address().port}`;
    const react = async (voter, body, token = links.sign) => {
      const res = await fetch(base + '/api/reactions', { method: 'POST', body: JSON.stringify(body),
        headers: { 'X-Token': token, 'X-Voter': voter, 'Content-Type': 'application/json' } });
      return { status: res.status, data: await res.json() };
    };
    const [ana, ben] = ['a'.repeat(20), 'b'.repeat(20)];
    assert.deepEqual((await react(ana, { id: 1, emoji: '😂' })).data.reactions, [{ emoji: '😂', count: 1, mine: true }]);
    await react(ana, { id: 1, emoji: '👍' });
    assert.deepEqual((await react(ben, { id: 1, emoji: '😂' })).data.reactions,
      [{ emoji: '👍', count: 1, mine: false }, { emoji: '😂', count: 2, mine: true }]);
    assert.deepEqual((await react(ana, { id: 1, emoji: '😂' })).data.reactions,
      [{ emoji: '👍', count: 1, mine: true }, { emoji: '😂', count: 1, mine: false }]);
    assert.equal((await react(ana, { id: 1, emoji: '💩' })).status, 400);
    assert.equal((await react('x', { id: 1, emoji: '👍' })).status, 400);
    assert.equal((await react(ana, { id: 99, emoji: '👍' })).status, 404);
    assert.equal((await react(ana, { id: 1, emoji: '👍' }, links.reveal)).status, 404);

    const reveal = await call('/api/reveal', { token: links.reveal });
    assert.deepEqual(reveal.data.messages[0].reactions,
      [{ emoji: '👍', count: 1, mine: false }, { emoji: '😂', count: 1, mine: false }]);
    // Removing the card removes its reactions.
    await call('/api/admin/delete-message', { token: links.admin, body: { id: 1 } });
    await call('/api/messages', { token: links.sign, body: { text: 'again' } });
    assert.deepEqual((await call('/api/wall', { token: links.sign })).data.messages[0].reactions, []);
  } finally {
    server.close();
  }
});

test('without email settings, requests are refused', async () => {
  const server = createApp({ dbFile: ':memory:' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/requests`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ask('2999-01-01')) });
    assert.equal(res.status, 503);
  } finally {
    server.close();
  }
});

test('a request marked public opens a gate listed on the first page', async () => {
  const { server, call, mails } = await start();
  try {
    await call('/api/requests', { body: { ...ask('2999-01-01'), public: true } });
    assert.match(mails[0].text, /Public: yes/);
    assert.deepEqual((await call('/api/public')).data.gates, []);
    const { data: links } = await call('/api/confirm', { body: { code: /Code: (\S+)/.exec(mails[0].text)[1] } });
    const [gate] = (await call('/api/public')).data.gates;
    assert.deepEqual([gate.name, gate.sign, gate.messages], ['Alex', links.sign, 0]);
  } finally {
    server.close();
  }
});

test('reveal opens after the date', async () => {
  const { server, call, open } = await start();
  try {
    const links = await open('2000-01-01');
    await call('/api/messages', { token: links.sign, body: { stamp: 'CHAIR NOW MINE' } });
    const reveal = await call('/api/reveal', { token: links.reveal });
    assert.equal(reveal.data.locked, false);
    assert.equal(reveal.data.messages.length, 1);
  } finally {
    server.close();
  }
});

test('version 1 messages are carried over to cards', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fw-'));
  const file = join(dir, 'old.db');
  createApp({ dbFile: file }).emit('close');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE messages (id INTEGER PRIMARY KEY, farewell_id INTEGER, kind TEXT, body TEXT, ink TEXT, author TEXT, created_at INTEGER);
    INSERT INTO farewells (id, name, destination, reveal_at, roast, jokes, sign_token, reveal_token, admin_token, created_at)
      VALUES (1, 'Alex', 'x', 0, 'office', '', 's', 'r', 'a', 0);
    INSERT INTO messages VALUES (1, 1, 'draw', 'M1 2', '#121726', 'Sam', 0);`);
  db.close();
  createApp({ dbFile: file }).emit('close');
  const after = new DatabaseSync(file);
  assert.equal(after.prepare('SELECT drawing FROM cards').get().drawing, 'M1 2');
  after.close();
  rmSync(dir, { recursive: true });
});

// © Pejman GOHARI @ ORBii · https://orbii.fr
