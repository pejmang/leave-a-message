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
  const server = createApp({ dbFile: ':memory:', createPassword: 'test-pass' });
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
  return { server, call };
}

const farewell = (revealAt) => ({ name: 'Alex', revealAt, roast: 'office', password: 'test-pass' });

test('full journey, locked until reveal, organiser moderates', async () => {
  const { server, call } = await start();
  try {
    assert.equal((await call('/api/farewells', { body: { ...farewell('2999-01-01'), password: 'no' } })).status, 403);

    const { data: links } = await call('/api/farewells', { body: farewell('2999-01-01') });
    const sign = links.sign;
    assert.equal((await call('/api/messages', { token: sign, body: { text: 'bye', drawing: 'M1 2 l0.1 0 L3 4', stamp: 'CHAIR NOW MINE', photo: JPEG } })).status, 200);
    assert.equal((await call('/api/messages', { token: sign, body: { drawing: 'M1 2 l0.1 0 L3 4' } })).status, 200);
    assert.equal((await call('/api/messages', { token: sign, body: { drawing: '<script>' } })).status, 400);
    assert.equal((await call('/api/messages', { token: sign, body: {} })).status, 400);
    assert.equal((await call('/api/messages', { token: sign, body: { photo: 'data:image/jpeg;base64,PHN2Zz4=' } })).status, 400);
    assert.equal((await call('/api/messages', { token: sign, body: { text: 'x'.repeat(401) } })).status, 400);
    assert.equal((await call('/api/messages', { token: links.reveal, body: { text: 'no' } })).status, 404);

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

test('reveal opens after the date', async () => {
  const { server, call } = await start();
  try {
    const { data: links } = await call('/api/farewells', { body: farewell('2000-01-01') });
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
    INSERT INTO farewells VALUES (1, 'Alex', 'x', 0, 'office', '', 's', 'r', 'a', 0);
    INSERT INTO messages VALUES (1, 1, 'draw', 'M1 2', '#121726', 'Sam', 0);`);
  db.close();
  createApp({ dbFile: file }).emit('close');
  const after = new DatabaseSync(file);
  assert.equal(after.prepare('SELECT drawing FROM cards').get().drawing, 'M1 2');
  after.close();
  rmSync(dir, { recursive: true });
});

// CC Pejman GOHARI @ ORBii · https://orbii.fr
