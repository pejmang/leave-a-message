// All user content is inserted as text nodes or attributes, never as HTML.
const app = document.getElementById('app');
// Works at the root of a domain or under a folder (for example /Leave-a-message/).
const base = new URL('.', import.meta.url).pathname;
const path = '/' + location.pathname.slice(base.length);
// The secret token lives after '#', so it never appears in server logs.
const token = location.hash.slice(1);
// Reactions: a random id kept in this browser stands in for an account.
function voterId() {
  try {
    let id = localStorage.getItem('voter');
    if (!id) localStorage.setItem('voter', (id = crypto.randomUUID()));
    return id;
  } catch { return ''; }
}
const voter = voterId();

function h(tag, attrs = {}, ...children) {
  const svg = ['svg', 'path', 'image', 'g', 'text', 'circle'].includes(tag);
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (value !== false && value != null) el.setAttribute(key, value);
  }
  el.append(...children.filter((c) => c != null && c !== false));
  return el;
}

async function api(url, body) {
  const response = await fetch(base + url.slice(1), {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Token': token, ...(voter && { 'X-Voter': voter }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'The gate is not answering.');
  return data;
}

const when = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const link = (page, t) => `${location.origin}${base}${page}#${t}`;
const photoUrl = (key) => `${base}photo/${key}`;

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const strokeNode = (s) => h('path', { d: s.d, fill: 'none', stroke: s.c, 'stroke-width': s.w, 'stroke-opacity': s.h ? 0.45 : 1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
const stickerNode = (s) => h('text', { x: s.x, y: s.y, 'font-size': Math.round(40 * s.s), 'text-anchor': 'middle', 'dominant-baseline': 'central', transform: `rotate(${s.r} ${s.x} ${s.y})` }, s.e);
const hasPicture = (m) => Boolean(m.photo || m.drawing || m.art?.strokes.length || m.art?.stickers.length);

// A template dresses the whole card: a heading, a look, sometimes a footer.
const TEMPLATES = {
  wanted: { name: 'Wanted', head: 'WANTED', foot: 'REWARD: ONE DECENT COFFEE', hint: 'For stealing all the good mugs.' },
  diploma: { name: 'Diploma', head: 'Certificate of Escape', foot: 'Awarded with honours by the whole team', hint: 'For surviving 412 meetings without crying.' },
  postcard: { name: 'Postcard', head: 'Greetings from the office', foot: '', hint: 'Wish you were here. The printer misses you.' },
  news: { name: 'Front page', head: 'THE OFFICE TIMES', foot: '', hint: 'BREAKING: local legend leaves, coffee machine in shock.' },
  meme: { name: 'Meme', head: '', foot: '', hint: 'One does not simply leave this team' }
};

function picture(m) {
  return h('svg', { viewBox: '0 0 360 240', role: 'img', 'aria-label': m.photo ? 'A photo' : 'A drawing' },
    m.photo && h('image', { href: m.photo.startsWith('data:') ? m.photo : photoUrl(m.photo), width: 360, height: 240 }),
    m.drawing && h('path', { d: m.drawing, fill: 'none', stroke: m.ink, 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
    ...(m.art ? [...m.art.strokes.map(strokeNode), ...m.art.stickers.map(stickerNode)] : []));
}

// With "choices" (the team wall) the reactions are buttons; elsewhere only the counts are shown.
function reactions(m, choices) {
  const row = h('div', { class: 'reactions' });
  const render = () => {
    const got = (emoji) => m.reactions.find((r) => r.emoji === emoji) || { count: 0, mine: false };
    if (!choices) {
      row.replaceChildren(...m.reactions.map((r) => h('span', { class: 'react' }, r.emoji + ' ' + r.count)));
      row.hidden = !m.reactions.length;
      return;
    }
    row.replaceChildren(...choices.map(({ emoji, label }) => {
      const { count, mine } = got(emoji);
      return h('button', { type: 'button', class: 'react', title: label, 'aria-label': `${label}: ${count}`, 'aria-pressed': String(mine),
        onclick: async (event) => {
          event.currentTarget.disabled = true;
          try { m.reactions = (await api('/api/reactions', { id: m.id, emoji })).reactions; } catch (error) { alert(error.message); }
          render();
        } }, emoji + (count ? ' ' + count : ''));
    }));
  };
  render();
  return row;
}

function note(m, extra, choices) {
  const template = TEMPLATES[m.art?.template];
  return h('article', { class: 'note' + (template ? ` tpl-${m.art.template}` : '') },
    template?.head && h('div', { class: 'tpl-head' }, template.head),
    h('div', { class: 'body' },
      hasPicture(m) && picture(m),
      m.text && h('p', { class: 'line' }, m.text),
      m.stamp && h('p', { class: `stamp shape-${m.stampShape || 'stamp'}` }, m.stamp)),
    template?.foot && h('div', { class: 'tpl-foot' }, template.foot),
    h('div', { class: 'from' }, 'From: ' + (m.author || 'a mysterious colleague')), reactions(m, choices), extra);
}

// Cards hang in columns, each as tall as its own content. Every card goes to the shortest
// column, so the newest ones stay at the top. Colour follows the age of the card.
function masonry(wall) {
  let cards = [];
  let empty = null;
  let columns = 0;
  const fit = () => Math.max(1, Math.floor((wall.clientWidth + 24) / 284));
  const fill = () => {
    columns = fit();
    if (!cards.length) return wall.replaceChildren(...(empty ? [empty] : []));
    const cols = Array.from({ length: columns }, () => h('div', { class: 'col' }));
    wall.replaceChildren(...cols);
    cards.forEach((card, i) => {
      card.classList.add(`c${(cards.length - 1 - i) % 4}`);
      cols.reduce((a, b) => (b.offsetHeight < a.offsetHeight ? b : a)).append(card);
    });
  };
  new ResizeObserver(() => { if (fit() !== columns) fill(); }).observe(wall);
  return (next, none) => { cards = next; empty = none; fill(); };
}

function board(title, facts = [], photo) {
  return h('header', { class: 'board' },
    h('div', { class: 'brand' }, 'DEPARTURES'),
    photo && h('img', { class: 'face', src: photoUrl(photo), alt: '' }),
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

/* ---------- First page: ask for a space, or open it with the code received ---------- */
// Re-encoding through a canvas shrinks the picture and drops its EXIF data (location included).
async function portrait(file) {
  const bitmap = await createImageBitmap(file);
  const canvas = h('canvas', { width: 480, height: 480 });
  const scale = Math.max(480 / bitmap.width, 480 / bitmap.height);
  canvas.getContext('2d').drawImage(bitmap, (480 - bitmap.width * scale) / 2, (480 - bitmap.height * scale) / 2, bitmap.width * scale, bitmap.height * scale);
  return canvas.toDataURL('image/jpeg', 0.8);
}

async function createPage() {
  const [config, { gates }] = await Promise.all([api('/api/config'), api('/api/public')]);
  const field = (label, attrs) => {
    const input = h(attrs.rows ? 'textarea' : 'input', attrs);
    return [h('label', {}, label, input), input];
  };
  const gate = (g) => h('article', { class: 'gate' },
    g.photo ? h('img', { class: 'face', src: photoUrl(g.photo), alt: '' }) : h('div', { class: 'face blank', 'aria-hidden': 'true' }, '✈️'),
    h('div', {}, h('h2', {}, g.name),
      h('div', { class: 'muted mono' }, `GATE ${when(g.revealAt)} · ${g.messages} MESSAGE${g.messages === 1 ? '' : 'S'}`),
      h('a', { class: 'button', href: link('w', g.sign) }, 'Leave a message')));
  const home = () => app.replaceChildren(board('Make a wall for a friend, a colleague, your family, or to celebrate something.'),
    h('main', { class: 'layout' },
      h('section', { class: 'gates', 'aria-labelledby': 'gates-title' }, h('h2', { id: 'gates-title' }, 'Open gates'),
        ...(gates.length ? gates.map(gate) : [h('p', { class: 'muted' }, 'No public gate at the moment.')])),
      h('section', { class: 'panel studio' }, h('h2', {}, 'Your own gate'),
        h('button', { class: 'primary', onclick: askPage }, 'Ask for a farewell space'),
        h('button', { onclick: codePage }, 'I have a code'),
        h('div', { class: 'muted' }, 'Already opened your gate? Your code shows your links again.'))));
  const back = () => h('button', { type: 'button', onclick: home }, 'Back');

  function askPage() {
    const status = h('div', { class: 'muted', role: 'status' });
    let photo = '';
    const preview = h('img', { class: 'face', alt: 'Chosen photo', hidden: '' });
    const file = h('input', { type: 'file', accept: 'image/*', 'aria-label': 'Photo of the person (optional)' });
    file.addEventListener('change', async () => {
      photo = '';
      preview.hidden = true;
      if (!file.files[0]) return;
      try {
        photo = await portrait(file.files[0]);
        preview.src = photo;
        preview.hidden = false;
        status.textContent = '';
      } catch { file.value = ''; status.textContent = 'This picture cannot be read. Try a JPEG or PNG.'; }
    });
    const [nameL, name] = field('Who is leaving?', { required: '', maxlength: 60 });
    const [dateL, date] = field('Reveal date and time', { type: 'datetime-local', required: '' });
    const [reasonL, reason] = field('Why this space? (optional)', { rows: 3, maxlength: 500, class: 'plain' });
    const [reqNameL, reqName] = field('Your name', { required: '', maxlength: 80, autocomplete: 'name' });
    const [reqEmailL, reqEmail] = field('Your email', { type: 'email', required: '', maxlength: 120, autocomplete: 'email' });
    const [reqPhoneL, reqPhone] = field('Your phone', { type: 'tel', required: '', maxlength: 30, autocomplete: 'tel' });
    const open = h('input', { type: 'checkbox' });
    const openL = h('label', { class: 'check' }, open, h('span', {}, 'Public gate: show it on the first page so anyone can leave a message. The person leaving could find the wall there too.'));
    const send = h('button', { class: 'primary' }, 'Send my request');
    const form = h('form', { class: 'panel form', onsubmit: async (event) => {
      event.preventDefault();
      send.disabled = true;
      status.textContent = 'Sending…';
      try {
        await api('/api/requests', { name: name.value, revealAt: new Date(date.value).toISOString(), reason: reason.value, photo, public: open.checked,
          reqName: reqName.value, reqEmail: reqEmail.value, reqPhone: reqPhone.value });
        app.replaceChildren(board('Request sent.'), h('main', { class: 'panel form' },
          h('p', {}, `Once it is accepted, you will receive a code at ${reqEmail.value}. Come back here and choose "I have a code" to open the space.`),
          back()));
      } catch (error) { status.textContent = error.message; send.disabled = false; }
    } }, h('h2', {}, 'About you'), reqNameL, reqEmailL, reqPhoneL,
      h('h2', {}, 'The farewell'), nameL, h('label', {}, 'Photo of the person (optional)', file), preview, dateL, reasonL, openL,
      send, status, back());
    app.replaceChildren(board('Ask for a farewell space.'),
      config.requestsOpen ? form : h('main', { class: 'panel form' }, h('p', {}, 'Requests are not open on this server yet.'), back()));
  }

  function codePage() {
    const status = h('div', { class: 'muted', role: 'status' });
    const [codeL, code] = field('Your code', { required: '', maxlength: 20, placeholder: 'ABCD-EFGH', autocomplete: 'off', class: 'mono' });
    const form = h('form', { class: 'panel form', onsubmit: async (event) => {
      event.preventDefault();
      try {
        const links = await api('/api/confirm', { code: code.value });
        app.replaceChildren(board(`The gate is open for ${links.name}.`), h('main', { class: 'panel form' },
          h('p', {}, links.existing ? 'This gate is already open. Here are your three links again.' : 'Here are your three links. Lost them? Enter your code again on the first page.'),
          copyRow('For the team: write, draw, stamp', link('w', links.sign)),
          copyRow('For the person leaving only: opens at reveal time', link('reveal', links.reveal)),
          copyRow('For you only: remove messages, delete the farewell', link('admin', links.admin)), back()));
      } catch (error) { status.textContent = error.message; }
    } }, codeL, h('button', { class: 'primary' }, 'Open the gate'), status, back());
    app.replaceChildren(board('Enter the code you received.'), form);
  }
  home();
}

/* ---------- Team: wall and studio ---------- */

async function wallPage() {
  const [config, data] = await Promise.all([api('/api/config'), api('/api/wall')]);
  let messages = data.messages;
  let strokes = [];    // { d, c, w, h }: path, colour, width, highlighter
  let stickers = [];   // { e, x, y, s, r }: emoji, position, scale, rotation
  let template = '';
  let history = [];    // earlier states of strokes and stickers, for Undo
  let selected = -1;   // sticker being adjusted
  let tool = 'pen';
  let width = 6;
  let filter = '';
  let raw = null;      // the photo before any effect
  let ink = config.inks[0];
  let stamp = '';
  let stampShape = 'stamp';
  let stampList = data.stamps;
  let photo = '';
  let last = null;
  let stream = null;

  const count = h('b', {});
  const wall = h('section', { class: 'wall', 'aria-label': 'The wall' });
  const hang = masonry(wall);
  const status = h('div', { class: 'muted', role: 'status' });
  const notice = h('div', { class: 'muted', role: 'status' });

  function renderWall() {
    count.textContent = messages.length;
    hang(messages.map((m) => note(m, null, config.reactions)), h('p', { class: 'muted' }, 'Empty wall. Be the first to say something regrettable.'));
  }

  const defaultHint = `Dear ${data.name}, the plants have been informed…`;
  const text = h('textarea', { rows: 4, maxlength: 400, placeholder: defaultHint, oninput: () => showPreview() });
  const tones = config.tones.map((tone) => h('button', { type: 'button', onclick: async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    status.textContent = 'Thinking of something unwise…';
    try {
      text.value = (await api('/api/jokes', { tone })).line;
      showPreview();
      status.textContent = '';
    } catch (error) { status.textContent = error.message; }
    button.disabled = false;
  } }, tone));
  // The card picture: a photo, then strokes, then stickers, in a 360 x 240 frame.
  const shot = h('image', { width: 360, height: 240 });
  const strokeLayer = h('g', {});
  const stickerLayer = h('g', {});
  const pad = h('svg', { class: 'pad', viewBox: '0 0 360 240', role: 'img', 'aria-label': 'Card picture: draw and place stickers here' }, shot, strokeLayer, stickerLayer);
  const hint = h('div', { class: 'hint' }, 'Draw here, add stickers, or take a selfie and give yourself a moustache');
  const stampMark = h('div', { class: 'mark', hidden: '' });
  const video = h('video', { playsinline: '', muted: '', 'aria-label': 'Camera preview' });
  const frame = h('div', { class: 'frame' }, pad, hint, stampMark);
  const preview = h('div', { class: 'preview' });

  const inkLeft = () => 58000 - strokes.reduce((n, s) => n + s.d.length, 0);
  function remember() {
    history.push(JSON.stringify({ strokes, stickers }));
    if (history.length > 40) history.shift();
  }
  function showPreview() {
    preview.replaceChildren(note({ text: text.value.trim(), stamp, stampShape, photo, art: { strokes, stickers, template }, author: author.value.trim(), reactions: [] }));
  }
  function paint() {
    strokeLayer.replaceChildren(...strokes.map((s, i) => { const n = strokeNode(s); n.setAttribute('data-stroke', i); return n; }));
    const on = stickers[selected];
    stickerLayer.replaceChildren(
      ...stickers.map((s, i) => { const n = stickerNode(s); n.setAttribute('data-sticker', i); return n; }),
      ...(on ? [h('circle', { cx: on.x, cy: on.y, r: Math.round(26 * on.s), class: 'halo' })] : []));
    hint.hidden = Boolean(strokes.length || stickers.length || photo);
    undo.disabled = !history.length;
    clear.disabled = !strokes.length && !stickers.length;
    removePhoto.hidden = filters.hidden = !photo;
    stickerTools.hidden = !on;
    showPreview();
  }

  const point = (e) => {
    const r = pad.getBoundingClientRect();
    return [clamp(Math.round((e.clientX - r.left) * 360 / r.width), 0, 360), clamp(Math.round((e.clientY - r.top) * 240 / r.height), 0, 240)];
  };
  const pointers = new Map();   // fingers on the pad
  let live = null;              // stroke being drawn
  let drag = null;              // sticker being moved
  let pinch = null;             // two fingers resizing and turning the selected sticker
  let erasing = 0;              // 1: eraser down, 2: it has removed something
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { dist: Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
  };
  // The eraser removes the whole stroke or sticker under the finger.
  function eraseAt(e) {
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    if (!hit || !pad.contains(hit) || !(hit.dataset.stroke || hit.dataset.sticker)) return;
    if (erasing === 1) { remember(); erasing = 2; }
    if (hit.dataset.stroke) strokes.splice(Number(hit.dataset.stroke), 1);
    else stickers.splice(Number(hit.dataset.sticker), 1);
    selected = -1;
    paint();
  }
  pad.addEventListener('pointerdown', (e) => {
    pad.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, point(e));
    if (pointers.size === 2 && stickers[selected]) {
      if (live) { strokes.pop(); live = null; } else if (!drag) remember();
      drag = null;
      pinch = { ...spread(), s: stickers[selected].s, r: stickers[selected].r };
      return paint();
    }
    if (pointers.size > 1) return;
    if (tool === 'eraser') { erasing = 1; return eraseAt(e); }
    const hit = e.target.closest('[data-sticker]');
    if (hit) {
      remember();
      selected = Number(hit.dataset.sticker);
      const p = point(e);
      drag = { dx: stickers[selected].x - p[0], dy: stickers[selected].y - p[1] };
      return paint();
    }
    selected = -1;
    if (strokes.length >= 300 || inkLeft() < 200) {
      status.textContent = 'This card is full of ink. Undo or erase something first.';
      return paint();
    }
    remember();
    last = point(e);
    live = { d: `M${last.join(' ')} l0.1 0`, c: ink, w: tool === 'marker' ? 18 : width, h: tool === 'marker' };
    strokes.push(live);
    paint();
  });
  pad.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const p = point(e);
    pointers.set(e.pointerId, p);
    const on = stickers[selected];
    if (pinch && pointers.size === 2 && on) {
      const now = spread();
      on.s = Math.round(clamp(pinch.s * now.dist / pinch.dist, 0.4, 5) * 100) / 100;
      on.r = Math.round(pinch.r + (now.angle - pinch.angle) * 180 / Math.PI) % 360;
      return paint();
    }
    if (drag && on) {
      on.x = clamp(p[0] + drag.dx, 0, 360);
      on.y = clamp(p[1] + drag.dy, 0, 240);
      return paint();
    }
    if (erasing) return eraseAt(e);
    if (!live || inkLeft() < 20 || Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) < 3) return;
    last = p;
    live.d += ` L${p.join(' ')}`;
    strokeLayer.lastChild.setAttribute('d', live.d);
  });
  const lift = (e) => {
    if (!pointers.delete(e.pointerId)) return;
    if (pointers.size < 2) pinch = null;
    if (pointers.size) return;
    live = drag = null;
    erasing = 0;
    paint();
  };
  pad.addEventListener('pointerup', lift);
  pad.addEventListener('pointercancel', lift);

  // Re-encoding through a canvas shrinks the picture and drops its EXIF data (location included).
  function usePicture(source, width, height, mirror) {
    raw = h('canvas', { width: 720, height: 480 });
    const g = raw.getContext('2d');
    const scale = Math.max(720 / width, 480 / height);
    if (mirror) { g.translate(720, 0); g.scale(-1, 1); }
    g.drawImage(source, (720 - width * scale) / 2, (480 - height * scale) / 2, width * scale, height * scale);
    filter = '';
    status.textContent = '';
    develop();
  }
  // Photo effects are computed pixel by pixel, so they look the same in every browser.
  function develop() {
    const canvas = h('canvas', { width: 720, height: 480 });
    const g = canvas.getContext('2d');
    g.drawImage(raw, 0, 0);
    if (filter) {
      const image = g.getImageData(0, 0, 720, 480);
      const px = image.data;
      for (let i = 0; i < px.length; i += 4) {
        const r = px[i], gr = px[i + 1], b = px[i + 2];
        const lum = 0.299 * r + 0.587 * gr + 0.114 * b;
        if (filter === 'bw') {
          px[i] = px[i + 1] = px[i + 2] = (lum - 128) * 1.2 + 128;
        } else if (filter === 'vintage') {
          px[i] = Math.min(255, 0.393 * r + 0.769 * gr + 0.189 * b) * 0.9 + 22;
          px[i + 1] = Math.min(255, 0.349 * r + 0.686 * gr + 0.168 * b) * 0.9 + 18;
          px[i + 2] = Math.min(255, 0.272 * r + 0.534 * gr + 0.131 * b) * 0.9 + 10;
        } else {
          // Pop art: stronger colours, then only four levels per channel.
          px[i] = Math.round(clamp(lum + (r - lum) * 2, 0, 255) / 85) * 85;
          px[i + 1] = Math.round(clamp(lum + (gr - lum) * 2, 0, 255) / 85) * 85;
          px[i + 2] = Math.round(clamp(lum + (b - lum) * 2, 0, 255) / 85) * 85;
        }
      }
      g.putImageData(image, 0, 0);
    }
    photo = canvas.toDataURL('image/jpeg', 0.8);
    shot.setAttribute('href', photo);
    press(filterButtons, FILTERS.findIndex(([id]) => id === filter));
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

  const press = (buttons, on) => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === on)));
  const INK_NAMES = ['Black', 'Blue', 'Orange', 'Red', 'Green', 'Purple', 'Yellow', 'White'];
  const swatches = config.inks.map((c, i) => {
    const button = h('button', { type: 'button', class: 'swatch', title: INK_NAMES[i], 'aria-label': `${INK_NAMES[i]} ink`, 'aria-pressed': String(i === 0), onclick: () => {
      ink = c;
      press(swatches, i);
      if (tool === 'eraser') setTool('pen');
    } });
    button.style.background = c;
    return button;
  });
  const TOOLS = [['pen', 'Pen'], ['marker', 'Highlighter'], ['eraser', 'Eraser']];
  const toolButtons = TOOLS.map(([id, label]) => h('button', { type: 'button', 'aria-pressed': String(id === tool), onclick: () => setTool(id) }, label));
  function setTool(id) {
    tool = id;
    press(toolButtons, TOOLS.findIndex(([t]) => t === id));
    pad.classList.toggle('erasing', id === 'eraser');
    toolHint.textContent = id === 'eraser' ? 'Eraser: touch a line or a sticker to remove it.' : id === 'marker' ? 'Highlighter: wide and see-through.' : '';
  }
  const toolHint = h('div', { class: 'muted', role: 'status' });
  const SIZES = [[3, 'Fine'], [6, 'Medium'], [12, 'Bold']];
  const sizeButtons = SIZES.map(([w, label], i) => h('button', { type: 'button', 'aria-pressed': String(w === width), onclick: () => {
    width = w;
    press(sizeButtons, i);
    if (tool !== 'pen') setTool('pen');
  } }, label));
  const undo = h('button', { type: 'button', onclick: () => {
    const past = history.pop();
    if (!past) return;
    ({ strokes, stickers } = JSON.parse(past));
    selected = -1;
    paint();
  } }, 'Undo');
  const clear = h('button', { type: 'button', onclick: () => { remember(); strokes = []; stickers = []; selected = -1; paint(); } }, 'Clear all');
  const removePhoto = h('button', { type: 'button', onclick: () => { photo = ''; raw = null; filter = ''; shot.removeAttribute('href'); paint(); } }, 'Remove photo');

  const FILTERS = [['', 'Original'], ['bw', 'Black & white'], ['vintage', 'Vintage'], ['pop', 'Pop art']];
  const filterButtons = FILTERS.map(([id, label]) => h('button', { type: 'button', 'aria-pressed': String(!id), onclick: () => { filter = id; develop(); } }, label));
  const filters = h('div', { class: 'row', hidden: '' }, h('span', { class: 'muted' }, 'Photo effect'), ...filterButtons);

  // Stickers: tap to add, drag to move, two fingers (or the buttons) to resize and turn.
  const adjust = (change) => () => {
    if (!stickers[selected]) return;
    remember();
    change(stickers[selected]);
    paint();
  };
  const stickerTools = h('div', { class: 'row', hidden: '' },
    h('button', { type: 'button', onclick: adjust((s) => { s.s = clamp(Math.round(s.s * 125) / 100, 0.4, 5); }) }, 'Bigger'),
    h('button', { type: 'button', onclick: adjust((s) => { s.s = clamp(Math.round(s.s * 80) / 100, 0.4, 5); }) }, 'Smaller'),
    h('button', { type: 'button', onclick: adjust((s) => { s.r = (s.r - 15) % 360; }) }, 'Turn left'),
    h('button', { type: 'button', onclick: adjust((s) => { s.r = (s.r + 15) % 360; }) }, 'Turn right'),
    h('button', { type: 'button', onclick: () => { if (!stickers[selected]) return; remember(); stickers.splice(selected, 1); selected = -1; paint(); } }, 'Remove sticker'));
  const stickerRow = h('div', { class: 'row' }, ...config.stickers.map((e) => h('button', { type: 'button', class: 'sticker', 'aria-label': `Add sticker ${e}`, onclick: () => {
    if (stickers.length >= 30) { status.textContent = 'That is a lot of stickers. Remove one first.'; return; }
    remember();
    stickers.push({ e, x: 120 + Math.round(Math.random() * 120), y: 80 + Math.round(Math.random() * 80), s: 1, r: 0 });
    selected = stickers.length - 1;
    paint();
  } }, e)));
  const stickerBox = h('div', { class: 'stamps', role: 'group', 'aria-labelledby': 'stickers-title' },
    h('b', { id: 'stickers-title' }, 'Stickers'),
    h('div', { class: 'muted' }, 'Tap one to add it. Drag it on the card; pinch with two fingers to resize and turn it.'),
    stickerRow, stickerTools);

  const templateIds = ['', ...config.templates];
  const templateButtons = templateIds.map((id, i) => h('button', { type: 'button', 'aria-pressed': String(i === 0), onclick: () => setTemplate(id) }, id ? TEMPLATES[id].name : 'Plain card'));
  function setTemplate(id) {
    template = id;
    press(templateButtons, templateIds.indexOf(id));
    text.placeholder = id ? TEMPLATES[id].hint : defaultHint;
    showPreview();
  }
  const templateBox = h('div', { class: 'stamps', role: 'group', 'aria-labelledby': 'templates-title' },
    h('b', { id: 'templates-title' }, 'Start from a template (optional)'),
    h('div', { class: 'row' }, ...templateButtons));

  const tools = h('div', { class: 'tools' },
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'iconed', onclick: openCamera }, h('span', { 'aria-hidden': 'true' }, '📷'), 'Take a selfie'),
      h('button', { type: 'button', class: 'iconed', onclick: () => fileAny.click() }, h('span', { 'aria-hidden': 'true' }, '🖼️'), 'Upload photo'), removePhoto),
    filters,
    h('div', { class: 'row' }, ...toolButtons, ...sizeButtons),
    h('div', { class: 'row' }, ...swatches, undo, clear), toolHint);

  // Stamps toggle: tap again to remove.
  const SHAPE_NAMES = { stamp: 'Rubber stamp', bottle: 'Wine bottle', chocolate: 'Chocolate', plane: 'Plane' };
  const stampState = h('div', { class: 'muted', role: 'status' });
  const stampRow = h('div', { class: 'row' });
  function setStamp(s) {
    stamp = s ? s.label : '';
    stampShape = s ? s.shape : 'stamp';
    stampMark.textContent = stamp;
    stampMark.className = `mark shape-${stampShape}`;
    stampMark.hidden = !stamp;
    stampState.textContent = stamp ? `On your card: “${stamp}”. Tap it again to remove it.` : 'No stamp on your card.';
    showPreview();
    stampRow.replaceChildren(...stampList.map((item) => {
      const on = item.label === stamp && item.shape === stampShape;
      return h('button', { type: 'button', class: `chip shape-${item.shape}`, 'aria-pressed': String(on), title: SHAPE_NAMES[item.shape],
        onclick: () => setStamp(on ? null : item) }, item.label);
    }));
  }

  // Make your own: it joins the drawer for everybody on this wall.
  let newShape = 'bottle';
  const shapeButtons = config.shapes.map((shape) => h('button', { type: 'button', class: `chip shape-${shape}`, 'aria-pressed': String(shape === newShape),
    onclick: () => { newShape = shape; shapeButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(config.shapes[i] === shape))); showDraft(); } }, SHAPE_NAMES[shape]));
  const newLabel = h('input', { maxlength: 30, placeholder: 'One last glass', 'aria-label': 'Text of your stamp', oninput: () => showDraft() });
  const draft = h('p', { class: 'stamp', hidden: '' });
  function showDraft() {
    draft.textContent = newLabel.value.trim();
    draft.className = `stamp shape-${newShape}`;
    draft.hidden = !draft.textContent;
  }
  const addStamp = h('button', { type: 'button', onclick: async () => {
    if (!newLabel.value.trim()) { stampState.textContent = 'Write the text of your stamp first.'; return newLabel.focus(); }
    addStamp.disabled = true;
    try {
      const made = await api('/api/stamps', { shape: newShape, label: newLabel.value });
      stampList = made.stamps;
      newLabel.value = '';
      showDraft();
      setStamp(made.stamp);
    } catch (error) { stampState.textContent = error.message; }
    addStamp.disabled = false;
  } }, 'Add it to the drawer and use it');
  const maker = h('details', { class: 'maker' }, h('summary', {}, 'Create your own stamp'),
    h('div', { class: 'muted' }, 'Choose a shape, write a few words. Your colleagues can reuse it on their cards.'),
    h('div', { class: 'row' }, ...shapeButtons), newLabel, draft, addStamp);

  const author = h('input', { maxlength: 40, placeholder: 'Leave empty to stay mysterious', oninput: () => showPreview() });
  const send = h('button', { class: 'primary' }, 'Post your card');
  const isEmpty = () => !text.value.trim() && !stamp && !photo && !strokes.length && !stickers.length;
  // The wall comes first; the studio slides over it, and closing it keeps the card in progress.
  const openStudio = h('button', { type: 'button', class: 'primary' }, '+ Leave a message');
  const drawer = h('dialog', { class: 'drawer', 'aria-labelledby': 'studio-title' });
  openStudio.addEventListener('click', () => { notice.textContent = ''; drawer.showModal(); });
  drawer.addEventListener('close', () => {
    if (stream) closeCamera();
    openStudio.textContent = isEmpty() ? '+ Leave a message' : 'Continue your card';
  });
  // A click on the dimmed wall closes the panel, but not a drag that started inside it.
  let outside = false;
  drawer.addEventListener('pointerdown', (e) => { outside = e.target === drawer; });
  drawer.addEventListener('click', (e) => { if (outside && e.target === drawer) drawer.close(); });
  const studio = h('form', { class: 'panel studio', onsubmit: async (event) => {
    event.preventDefault();
    const card = { text: text.value.trim(), stamp, stampShape, photo, author: author.value, art: { strokes, stickers, template } };
    if (isEmpty()) {
      status.textContent = 'The card is empty. Write, draw, stick, snap or stamp something.';
      return;
    }
    send.disabled = true;
    try {
      await api('/api/messages', card);
      text.value = '';
      strokes = [];
      stickers = [];
      history = [];
      selected = -1;
      setTemplate('');
      removePhoto.click();
      const fresh = await api('/api/wall');
      messages = fresh.messages;
      stampList = fresh.stamps;
      setStamp(null);
      renderWall();
      status.textContent = '';
      drawer.close();
      notice.textContent = `Boarded. ${data.name} gets it on ${when(data.revealAt)}.`;
      scrollTo({ top: 0 });
    } catch (error) { status.textContent = error.message; }
    send.disabled = false;
  } }, h('div', { class: 'drawer-head' }, h('h2', { id: 'studio-title' }, 'Create your card'),
      h('button', { type: 'button', class: 'close', 'aria-label': 'Close', onclick: () => drawer.close() }, '✕')),
    h('label', { class: 'strong' }, 'Your name', author),
    h('div', { class: 'muted' }, 'Mix anything: words, a drawing, stickers, a selfie, a stamp. All optional.'),
    templateBox, frame, camera, tools, stickerBox, fileSelfie, fileAny,
    h('label', {}, 'Message', text),
    h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Need an idea?'), ...tones),
    h('div', { class: 'stamps', role: 'group', 'aria-labelledby': 'stamps-title' },
      h('b', { id: 'stamps-title' }, 'Stamp your card (optional)'),
      h('div', { class: 'muted' }, 'Pick one from the drawer and it is printed on your card. Or create your own for everyone.'),
      stampRow, stampState, maker),
    h('div', { class: 'stamps' }, h('b', {}, 'How it will look on the wall'), preview),
    h('div', { class: 'drawer-foot' }, send, status));
  drawer.append(studio);

  const header = board(`${data.name} is leaving. Say something you'll only slightly regret.`, [['TO', data.destination], ['GATE', when(data.revealAt)]], data.photo);
  header.querySelector('.facts').append(h('span', {}, 'MESSAGES ON BOARD: ', count));
  app.replaceChildren(header, h('main', { class: 'hall' }, h('div', { class: 'bar' }, openStudio, notice), wall, drawer));
  paint();
  setStamp(null);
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
  app.replaceChildren(board('Your colleagues have some things to declare.', [['PASSENGER', data.name], ['TO', data.destination]], data.photo),
    h('main', { class: 'stack' },
      h('div', { class: 'pass' }, h('header', {}, h('span', {}, 'BOARDING PASS'), position), slot),
      h('div', { class: 'row' }, h('button', { onclick: () => go(-1) }, 'Previous'), h('button', { class: 'primary', onclick: () => go(1) }, 'Open the next one'))));
  render();
}

/* ---------- Organiser: moderate ---------- */
async function adminPage() {
  const data = await api('/api/admin');
  const dropStamp = (s) => h('button', { class: `chip shape-${s.shape}`, title: 'Remove this stamp from the drawer', onclick: async () => {
    if (!confirm(`Remove the stamp “${s.label}” from the drawer? Cards that already carry it keep it.`)) return;
    await api('/api/admin/delete-stamp', { id: s.id });
    adminPage();
  } }, s.label + ' ✕');
  const open = h('input', { type: 'checkbox' });
  open.checked = data.public;
  open.addEventListener('change', () => api('/api/admin/public', { public: open.checked }).catch((error) => { open.checked = !open.checked; alert(error.message); }));
  const openL = h('label', { class: 'check' }, open, h('span', {}, 'Public gate: shown on the first page, anyone can leave a message.'));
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
  const wall = h('section', { class: 'wall' });
  app.replaceChildren(board(`Control tower: ${data.name}`, [['GATE', when(data.revealAt)], ['MESSAGES', data.messages.length]]),
    h('main', { class: 'layout' },
      h('section', { class: 'panel studio' }, copyRow('Team link', link('w', data.sign)), copyRow('Reveal link (person leaving)', link('reveal', data.reveal)), openL,
        data.stamps.length > 0 && h('div', { class: 'stamps' }, h('b', {}, 'Stamps made by the team'), h('div', { class: 'row' }, ...data.stamps.map(dropStamp))), destroy),
      wall));
  masonry(wall)(data.messages.map((m) => note(m, remove(m))));
}

const pages = { '/': createPage, '/w': wallPage, '/reveal': revealPage, '/admin': adminPage };
pages[path]().catch((error) => app.replaceChildren(board(error.message)));
// Pasting another link into the same tab only changes the part after '#'.
addEventListener('hashchange', () => location.reload());

// © Pejman GOHARI @ ORBii · https://orbii.fr
