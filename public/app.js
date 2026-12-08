// All user content is inserted as text nodes or attributes, never as HTML.
const app = document.getElementById('app');
const path = location.pathname;
// The secret token lives after '#', so it never appears in server logs.
const token = location.hash.slice(1);

function h(tag, attrs = {}, ...children) {
  const svg = ['svg', 'path', 'image'].includes(tag);
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (value !== false && value != null) el.setAttribute(key, value);
  }
  el.append(...children.filter((c) => c != null && c !== false));
  return el;
}

async function api(url, body) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Token': token, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'The gate is not answering.');
  return data;
}

const when = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const link = (page, t) => `${location.origin}/${page}#${t}`;
const photoUrl = (key) => `/photo/${key}`;

function picture(m) {
  return h('svg', { viewBox: '0 0 360 240', role: 'img', 'aria-label': m.photo ? 'A photo' : 'A drawing' },
    m.photo && h('image', { href: photoUrl(m.photo), width: 360, height: 240 }),
    m.drawing && h('path', { d: m.drawing, fill: 'none', stroke: m.ink, 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
}

function note(m, extra) {
  return h('article', { class: 'note' },
    h('div', {},
      (m.photo || m.drawing) && picture(m),
      m.text && h('p', { class: 'line' }, m.text),
      m.stamp && h('p', { class: 'stamp' }, m.stamp)),
    h('div', { class: 'from' }, 'From: ' + (m.author || 'a mysterious colleague')), extra);
}

function board(title, facts = []) {
  return h('header', { class: 'board' },
    h('div', { class: 'brand' }, 'DEPARTURES'),
    h('h1', {}, title),
    facts.length > 0 && h('div', { class: 'facts mono' }, ...facts.map(([k, v]) => h('span', {}, k + ': ', h('b', {}, String(v))))));
}

function copyRow(label, url) {
  const input = h('input', { value: url, readonly: '', 'aria-label': label });
  const button = h('button', { type: 'button', onclick: async () => {
    input.select();
    try { await navigator.clipboard.writeText(url); button.textContent = 'Copied'; } catch { button.textContent = 'Press Cmd/Ctrl+C'; }
  } }, 'Copy');
  return h('div', {}, h('div', { class: 'muted' }, label), input, h('div', { class: 'row' }, button));
}

/* ---------- Organiser: create ---------- */
async function createPage() {
  const config = await api('/api/config');
  const status = h('div', { class: 'muted', role: 'status' });
  const field = (label, attrs) => {
    const input = h('input', attrs);
    return [h('label', {}, label, input), input];
  };
  const [nameL, name] = field('Who is leaving?', { required: '', maxlength: 60 });
  const [destL, destination] = field('Where are they going? (jokes welcome)', { maxlength: 100, placeholder: 'A better coffee machine' });
  const [dateL, date] = field('Reveal date and time', { type: 'datetime-local', required: '' });
  const [jokesL, jokes] = field('Inside jokes the idea generator may use (no private or sensitive details)', { maxlength: 300 });
  const [passL, password] = field('Creation password', { type: 'password', required: '' });
  const roast = h('select', {},
    h('option', { value: 'gentle' }, 'Gentle: grandma could read it'),
    h('option', { value: 'office', selected: '' }, 'Office safe: teasing, no wounds'),
    h('option', { value: 'spicy' }, 'Spicy: they asked for it'));

  const form = h('form', { class: 'panel form', onsubmit: async (event) => {
    event.preventDefault();
    try {
      const links = await api('/api/farewells', {
        name: name.value, destination: destination.value, revealAt: new Date(date.value).toISOString(),
        roast: roast.value, jokes: jokes.value, password: password.value
      });
      app.replaceChildren(board('The gate is open.'), h('main', { class: 'panel form' },
        h('p', {}, 'Save these three links now. They cannot be recovered later.'),
        copyRow('For the team: write, draw, stamp', link('w', links.sign)),
        copyRow('For the person leaving only: opens at reveal time', link('reveal', links.reveal)),
        copyRow('For you only: remove messages', link('admin', links.admin))));
    } catch (error) { status.textContent = error.message; }
  } }, nameL, destL, dateL, h('label', {}, 'Roast level allowed', roast), jokesL,
    config.passwordRequired && passL,
    h('button', { class: 'primary' }, 'Open the gate'), status);
  app.replaceChildren(board("Someone's leaving? Open their gate."), form);
}

/* ---------- Team: wall and studio ---------- */
const TOPICS = ['coffee', 'chair', 'meeting', 'plant', 'mug', 'printer'];

async function wallPage() {
  const [config, data] = await Promise.all([api('/api/config'), api('/api/wall')]);
  let messages = data.messages;
  let strokes = [];
  let ink = config.inks[0];
  let stamp = '';
  let photo = '';
  let drawing_ = false;
  let last = null;
  let stream = null;

  const count = h('b', {});
  const wall = h('section', { class: 'wall', 'aria-label': 'The wall' });
  const status = h('div', { class: 'muted', role: 'status' });
  const spiceLabel = h('span', {});
  const spice = h('meter', { min: 0, max: 100, low: 35, high: 70, optimum: 0, 'aria-label': 'Spice level' });
  const echo = h('div', { class: 'muted' });

  function renderWall() {
    count.textContent = messages.length;
    wall.replaceChildren(...(messages.length ? messages.map((m) => note(m)) : [h('p', { class: 'muted' }, 'Empty wall. Be the first to say something regrettable.')]));
  }

  function judge() {
    const t = text.value.toLowerCase();
    const level = Math.min(100, 12 + (t.match(/\b(boss|hate|stupid|fired|salary|worst|idiot)\b|!/g) || []).length * 28);
    spice.value = level;
    spiceLabel.textContent = level < 35 ? 'SAFE FOR HR' : level < 70 ? 'SPICY' : 'LEGAL IS TYPING…';
    const topic = TOPICS.find((w) => t.includes(w));
    const same = topic ? messages.filter((m) => m.text.toLowerCase().includes(topic)).length : 0;
    echo.textContent = same ? `${same} message(s) already joke about the ${topic}. Find a fresher victim?`
      : t ? 'No repeat spotted.' : 'I check spice level and repeated jokes as you type.';
  }

  const text = h('textarea', { rows: 4, maxlength: 400, placeholder: `Dear ${data.name}, the plants have been informed…`, oninput: judge });
  const tones = config.tones.map((tone) => h('button', { type: 'button', onclick: async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    status.textContent = 'Thinking of something unwise…';
    try {
      text.value = (await api('/api/jokes', { tone })).line;
      status.textContent = '';
      judge();
    } catch (error) { status.textContent = error.message; }
    button.disabled = false;
  } }, tone));
  const stroke = h('path', { fill: 'none', stroke: ink, 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  const shot = h('image', { width: 360, height: 240 });
  const pad = h('svg', { class: 'pad', viewBox: '0 0 360 240', role: 'img', 'aria-label': 'Card picture: draw here' }, shot, stroke);
  const hint = h('div', { class: 'hint' }, 'Draw here, or add a selfie and give yourself a moustache');
  const stampMark = h('div', { class: 'mark', hidden: '' });
  const video = h('video', { playsinline: '', muted: '', 'aria-label': 'Camera preview' });
  const frame = h('div', { class: 'frame' }, pad, hint, stampMark);

  const path = () => strokes.join(' ');
  function paint() {
    stroke.setAttribute('d', path());
    hint.hidden = Boolean(strokes.length || photo);
    undo.disabled = clear.disabled = !strokes.length;
    removePhoto.hidden = !photo;
  }

  const point = (e) => {
    const r = pad.getBoundingClientRect();
    const x = Math.round((e.clientX - r.left) * 360 / r.width);
    const y = Math.round((e.clientY - r.top) * 240 / r.height);
    return [Math.max(0, Math.min(360, x)), Math.max(0, Math.min(240, y))];
  };
  const stop = () => { drawing_ = false; };
  pad.addEventListener('pointerdown', (e) => {
    if (path().length > 39000) return;
    pad.setPointerCapture(e.pointerId);
    drawing_ = true;
    last = point(e);
    strokes.push(`M${last.join(' ')} l0.1 0`);
    paint();
  });
  pad.addEventListener('pointermove', (e) => {
    if (!drawing_ || path().length > 39000) return;
    const p = point(e);
    if (Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) < 3) return;
    last = p;
    strokes[strokes.length - 1] += ` L${p.join(' ')}`;
    paint();
  });
  pad.addEventListener('pointerup', stop);
  pad.addEventListener('pointercancel', stop);

  // Re-encoding through a canvas shrinks the picture and drops its EXIF data (location included).
  function usePicture(source, width, height, mirror) {
    const canvas = h('canvas', { width: 720, height: 480 });
    const g = canvas.getContext('2d');
    const scale = Math.max(720 / width, 480 / height);
    if (mirror) { g.translate(720, 0); g.scale(-1, 1); }
    g.drawImage(source, (720 - width * scale) / 2, (480 - height * scale) / 2, width * scale, height * scale);
    photo = canvas.toDataURL('image/jpeg', 0.8);
    shot.setAttribute('href', photo);
    status.textContent = '';
    paint();
  }

  function closeCamera() {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    camera.hidden = true;
    frame.hidden = tools.hidden = false;
  }
  async function openCamera() {
    if (!navigator.mediaDevices?.getUserMedia) return fileSelfie.click();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
      video.srcObject = stream;
      video.muted = true;
      camera.hidden = false;
      frame.hidden = tools.hidden = true;
      await video.play();
    } catch {
      closeCamera();
      status.textContent = 'No camera access. Use "Upload photo" instead.';
    }
  }
  const camera = h('div', { hidden: '' }, video, h('div', { class: 'row grow' },
    h('button', { type: 'button', class: 'primary', onclick: () => {
      if (!video.videoWidth) return;
      usePicture(video, video.videoWidth, video.videoHeight, true);
      closeCamera();
    } }, 'Snap'),
    h('button', { type: 'button', onclick: closeCamera }, 'Cancel')));

  const fileInput = (capture) => {
    const input = h('input', { type: 'file', accept: 'image/*', capture, hidden: '' });
    input.addEventListener('change', async () => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      try {
        const bitmap = await createImageBitmap(file);
        usePicture(bitmap, bitmap.width, bitmap.height, false);
      } catch { status.textContent = 'That file is not a picture I can read.'; }
    });
    return input;
  };
  const fileSelfie = fileInput('user');
  const fileAny = fileInput(null);

  const swatches = config.inks.map((c, i) => h('button', { type: 'button', class: `swatch ink${i}`, 'aria-label': ['Black ink', 'Blue ink', 'Orange ink'][i], 'aria-pressed': String(i === 0), onclick: () => {
    ink = c;
    stroke.setAttribute('stroke', c);
    swatches.forEach((s, j) => s.setAttribute('aria-pressed', String(i === j)));
  } }));
  const undo = h('button', { type: 'button', onclick: () => { strokes.pop(); paint(); } }, 'Undo');
  const clear = h('button', { type: 'button', onclick: () => { strokes = []; paint(); } }, 'Erase');
  const removePhoto = h('button', { type: 'button', onclick: () => { photo = ''; shot.removeAttribute('href'); paint(); } }, 'Remove photo');
  const tools = h('div', { class: 'tools' },
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: openCamera }, 'Take a selfie'),
      h('button', { type: 'button', onclick: () => fileAny.click() }, 'Upload photo'), removePhoto),
    h('div', { class: 'row' }, ...swatches, undo, clear));

  // Stamps toggle: tap again to remove.
  function setStamp(value) {
    stamp = value;
    stampMark.textContent = value;
    stampMark.hidden = !value;
    stamps.forEach((s) => s.setAttribute('aria-pressed', String(s.textContent === value)));
  }
  const stamps = config.stamps.map((label) => h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', onclick: () => setStamp(stamp === label ? '' : label) }, label));

  const author = h('input', { maxlength: 40, placeholder: 'Leave empty to stay mysterious' });
  const send = h('button', { class: 'primary' }, 'Send it to the gate');
  const studio = h('form', { class: 'panel studio', onsubmit: async (event) => {
    event.preventDefault();
    const card = { text: text.value.trim(), drawing: path(), ink, stamp, photo, author: author.value };
    if (!card.text && !card.drawing && !card.stamp && !card.photo) {
      status.textContent = 'The card is empty. Write, draw, snap or stamp something.';
      return;
    }
    send.disabled = true;
    try {
      await api('/api/messages', card);
      text.value = '';
      strokes = [];
      removePhoto.click();
      setStamp('');
      messages = (await api('/api/wall')).messages;
      renderWall();
      judge();
      status.textContent = `Boarded. ${data.name} gets it on ${when(data.revealAt)}.`;
    } catch (error) { status.textContent = error.message; }
    send.disabled = false;
  } }, h('h2', {}, 'Your card'), h('div', { class: 'muted' }, 'Mix anything: words, a drawing, a selfie, a stamp. All optional.'),
    frame, camera, tools, fileSelfie, fileAny,
    h('label', {}, 'Message', text),
    h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Need an idea?'), ...tones),
    h('div', { class: 'row' }, ...stamps),
    h('div', { class: 'meter' }, h('div', { class: 'mono row' }, h('b', {}, 'HR-O-METER '), spiceLabel), spice, echo),
    h('label', {}, 'Signed by', author), send, status);

  const header = board(`${data.name} is leaving. Say something you'll only slightly regret.`, [['TO', data.destination], ['GATE', when(data.revealAt)]]);
  header.querySelector('.facts').append(h('span', {}, 'MESSAGES ON BOARD: ', count));
  app.replaceChildren(header, h('main', { class: 'layout' }, studio, wall));
  paint();
  judge();
  renderWall();
}

/* ---------- Person leaving: reveal ---------- */
async function revealPage() {
  const data = await api('/api/reveal');
  if (data.locked) {
    app.replaceChildren(board(`Not yet, ${data.name}. Your gate opens ${when(data.revealAt)}.`),
      h('div', { class: 'stack' }, h('button', { class: 'primary', onclick: () => location.reload() }, 'Check again')));
    return;
  }
  if (!data.messages.length) {
    app.replaceChildren(board(`${data.name}, the gate is oddly quiet. No messages yet.`));
    return;
  }
  let i = 0;
  const position = h('span', {});
  const slot = h('div', { 'aria-live': 'polite' });
  const render = () => {
    position.textContent = `${i + 1} OF ${data.messages.length}`;
    slot.replaceChildren(note(data.messages[i]));
  };
  const go = (step) => { i = (i + step + data.messages.length) % data.messages.length; render(); };
  app.replaceChildren(board('Your colleagues have some things to declare.', [['PASSENGER', data.name], ['TO', data.destination]]),
    h('main', { class: 'stack' },
      h('div', { class: 'pass' }, h('header', {}, h('span', {}, 'BOARDING PASS'), position), slot),
      h('div', { class: 'row' }, h('button', { onclick: () => go(-1) }, 'Previous'), h('button', { class: 'primary', onclick: () => go(1) }, 'Open the next one'))));
  render();
}

/* ---------- Organiser: moderate ---------- */
async function adminPage() {
  const data = await api('/api/admin');
  const remove = (m) => h('button', { onclick: async () => {
    if (!confirm('Remove this message for good?')) return;
    await api('/api/admin/delete-message', { id: m.id });
    adminPage();
  } }, 'Remove');
  const destroy = h('button', { onclick: async () => {
    if (!confirm('Delete this farewell and every message? This cannot be undone.')) return;
    await api('/api/admin/delete-farewell', {});
    app.replaceChildren(board('Gate closed. Everything was deleted.'));
  } }, 'Delete the whole farewell');
  app.replaceChildren(board(`Control tower: ${data.name}`, [['GATE', when(data.revealAt)], ['MESSAGES', data.messages.length]]),
    h('main', { class: 'layout' },
      h('section', { class: 'panel studio' }, copyRow('Team link', link('w', data.sign)), copyRow('Reveal link (person leaving)', link('reveal', data.reveal)), destroy),
      h('section', { class: 'wall' }, ...data.messages.map((m) => note(m, remove(m))))));
}

const pages = { '/': createPage, '/w': wallPage, '/reveal': revealPage, '/admin': adminPage };
pages[path]().catch((error) => app.replaceChildren(board(error.message)));
// Pasting another link into the same tab only changes the part after '#'.
addEventListener('hashchange', () => location.reload());

// CC Pejman GOHARI @ ORBii · https://orbii.fr
