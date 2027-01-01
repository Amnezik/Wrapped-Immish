import { autoSlides, COLORS, cells, drawSlide, monthName, newSlide, photoRef } from './slides.js';

const $ = (id) => document.getElementById(id);
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const MIN = 0.5;

let data = { assets: [], people: {}, year: 0 };
let project = { format: '1080x1920', slides: [] };
let sel = new Set();
let time = 0;
let playing = false;
let recording = false;
let music = null;
let undoStack = [], redoStack = [], snapshot = '';

// --- médias ---
const cache = new Map();
function load(url, video = false) {
  let el = cache.get(url);
  if (!el) {
    el = video ? Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto', loop: true }) : new Image();
    el.ready = new Promise((done) => {
      el.addEventListener(video ? 'canplay' : 'load', done, { once: true });
      el.addEventListener('error', done, { once: true });
      setTimeout(done, 20000);
    });
    el.addEventListener(video ? 'seeked' : 'load', render);
    if (video) el.addEventListener('loadeddata', render);
    el.src = url;
    cache.set(url, el);
  }
  return el;
}
const media = (ref) => load(`/media/${ref.v ? 'video' : 'preview'}/${ref.id}`, ref.v);
const person = (id) => load(`/media/person/${id}`);

// --- temps ---
const total = () => project.slides.reduce((s, x) => s + x.dur, 0);
const startOf = (index) => project.slides.slice(0, index).reduce((s, x) => s + x.dur, 0);
function at(t) {
  let start = 0;
  for (const [i, slide] of project.slides.entries()) {
    if (t < start + slide.dur || i === project.slides.length - 1) return { slide, i, local: Math.min(t - start, slide.dur) };
    start += slide.dur;
  }
  return null;
}
const clockText = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function render() {
  const now = at(time);
  if (!now) return ctx.clearRect(0, 0, canvas.width, canvas.height);
  // en pause, une diapo s'affiche une fois son animation terminée
  const local = playing ? now.local : Math.max(now.local, Math.min(now.slide.dur, 2));
  for (const [url, el] of cache) {
    if (el.tagName !== 'VIDEO') continue;
    const active = now.slide.photos.some((p) => p.v && url.endsWith(p.id));
    if (active && playing && el.paused) { el.currentTime = now.local % (el.duration || 1); el.play().catch(() => {}); }
    if ((!active || !playing) && !el.paused) el.pause();
  }
  drawSlide(ctx, now.slide, local, media, person);
  $('scrub').max = total();
  $('scrub').value = time;
  $('clock').textContent = `${clockText(time)} / ${clockText(total())}`;
}

// --- historique et sauvegarde ---
const key = () => `wrapped-${data.year}`;
function commit(redrawInspector = true) {
  const next = JSON.stringify(project);
  if (next !== snapshot) {
    undoStack.push(snapshot);
    if (undoStack.length > 300) undoStack.shift();
    redoStack = [];
    snapshot = next;
    localStorage.setItem(key(), next);
  }
  refresh(redrawInspector);
}
function travel(from, to) {
  if (!from.length) return;
  to.push(snapshot);
  snapshot = from.pop();
  project = JSON.parse(snapshot);
  localStorage.setItem(key(), snapshot);
  refresh();
}
function open(next) {
  project = next;
  snapshot = JSON.stringify(project);
  undoStack = []; redoStack = [];
  localStorage.setItem(key(), snapshot);
  sel = new Set(project.slides[0] ? [project.slides[0].id] : []);
  time = 0;
  refresh();
}

function refresh(redrawInspector = true) {
  sel = new Set([...sel].filter((id) => project.slides.some((s) => s.id === id)));
  const [w, h] = project.format.split('x').map(Number);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  $('format').value = project.format;
  $('total').value = +total().toFixed(1);
  $('undo').disabled = !undoStack.length;
  $('redo').disabled = !redoStack.length;
  time = Math.min(time, total());
  timeline();
  if (redrawInspector) inspector();
  render();
}

// --- sélection ---
const selected = () => project.slides.filter((s) => sel.has(s.id));
const current = () => selected()[0];
function select(index, event) {
  const slide = project.slides[index];
  if (!slide) return;
  if (event?.ctrlKey || event?.metaKey) {
    sel.has(slide.id) ? sel.delete(slide.id) : sel.add(slide.id);
  } else if (event?.shiftKey && current()) {
    const from = project.slides.indexOf(current());
    for (let i = Math.min(from, index); i <= Math.max(from, index); i++) sel.add(project.slides[i].id);
  } else sel = new Set([slide.id]);
  playing = false;
  $('play').textContent = '▶';
  time = startOf(index);
  refresh();
}

// --- actions sur les diapos ---
function move(ids, target) {
  const moving = project.slides.filter((s) => ids.has(s.id));
  const anchor = project.slides.slice(target).find((s) => !ids.has(s.id));
  const rest = project.slides.filter((s) => !ids.has(s.id));
  rest.splice(anchor ? rest.indexOf(anchor) : rest.length, 0, ...moving);
  project.slides = rest;
  commit();
}
function duplicate() {
  const copies = selected().map((s) => ({ ...structuredClone(s), id: newSlide().id }));
  if (!copies.length) return;
  project.slides.splice(project.slides.indexOf(selected().at(-1)) + 1, 0, ...copies);
  sel = new Set(copies.map((c) => c.id));
  commit();
}
function remove() {
  const index = project.slides.indexOf(current());
  project.slides = project.slides.filter((s) => !sel.has(s.id));
  const next = project.slides[Math.min(index, project.slides.length - 1)];
  sel = new Set(next ? [next.id] : []);
  commit();
}
function setTotal(target) {
  const free = project.slides.filter((s) => !s.lock);
  const locked = total() - free.reduce((s, x) => s + x.dur, 0);
  const sum = total() - locked;
  if (!free.length || !(target > 0)) return refresh();
  const ratio = Math.max(0, target - locked) / sum;
  for (const s of free) s.dur = Math.max(MIN, +(s.dur * ratio).toFixed(2));
  commit();
}

// --- frise ---
function timeline() {
  const list = $('timeline');
  list.replaceChildren(...project.slides.map((slide, i) => {
    const li = document.createElement('li');
    li.className = sel.has(slide.id) ? 'sel' : '';
    li.draggable = true;
    li.style.width = `${Math.max(48, slide.dur * 32)}px`;
    li.style.backgroundColor = slide.color;
    if (slide.photos[0]) li.style.backgroundImage = `url(/media/thumb/${slide.photos[0].id})`;
    const label = document.createElement('span');
    label.textContent = `${slide.lock ? '🔒 ' : ''}${slide.dur.toFixed(1)}s · ${slide.title || slide.type}`;
    const handle = document.createElement('em');
    li.append(label, handle);
    li.onclick = (e) => select(i, e);
    li.ondragstart = (e) => {
      if (!sel.has(slide.id)) sel = new Set([slide.id]);
      e.dataTransfer.setData('text/plain', 'slide');
    };
    li.ondragover = (e) => e.preventDefault();
    li.ondrop = (e) => {
      e.preventDefault();
      if (e.dataTransfer.getData('text/plain') !== 'slide') return;
      const box = li.getBoundingClientRect();
      move(sel, e.clientX > box.left + box.width / 2 ? i + 1 : i);
    };
    handle.onclick = (e) => e.stopPropagation();
    handle.onpointerdown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      li.draggable = false;
      const x = e.clientX, dur = slide.dur;
      handle.setPointerCapture(e.pointerId);
      handle.onpointermove = (m) => {
        slide.dur = Math.max(MIN, Math.round((dur + (m.clientX - x) / 32) * 10) / 10);
        li.style.width = `${Math.max(48, slide.dur * 32)}px`;
        label.textContent = `${slide.dur.toFixed(1)}s`;
        $('total').value = +total().toFixed(1);
      };
      handle.onpointerup = () => commit();
    };
    return li;
  }));
}

// --- inspecteur ---
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
function field(label, input, apply) {
  // "input" met à jour l'aperçu en direct, "change" crée le point d'annulation
  input.oninput = () => { for (const s of selected()) apply(s, input); render(); };
  input.onchange = () => { for (const s of selected()) apply(s, input); commit(false); };
  return el('label', {}, label, input);
}
const dropdown = (value, options) => {
  const node = el('select', {}, ...options.map(([v, l]) => el('option', { value: v, textContent: l })));
  node.value = value;
  return node;
};

function inspector() {
  const box = $('inspector');
  const slide = current();
  if (!slide) return box.replaceChildren(el('p', { className: 'hint', textContent: 'Sélectionnez une diapo dans la frise.' }));
  const many = sel.size > 1;
  const nodes = [el('h2', { textContent: many ? `${sel.size} diapos sélectionnées` : 'Diapo' })];
  if (!many) {
    const names = slide.type === 'title' || slide.type === 'stat'
      ? [['kicker', 'Surtitre'], ['title', 'Texte principal'], ['sub', 'Sous-titre']]
      : [['title', 'Titre'], ...(slide.type === 'chart' ? [['sub', 'Légende']] : [])];
    for (const [k, label] of names) nodes.push(field(label, el('input', { value: slide[k], id: `in-${k}` }), (s, i) => { s[k] = i.value; }));
    if (slide.type === 'ranking' || slide.type === 'chart') {
      const area = el('textarea', { rows: Math.min(13, slide.items.length + 2), value: slide.items.map((i) => `${i.label} | ${i.value}`).join('\n') });
      nodes.push(field('Lignes « libellé | valeur »', area, (s, input) => {
        const people = new Map(s.items.map((i) => [i.label, i.person]));
        s.items = input.value.split('\n').filter((l) => l.trim()).map((line) => {
          const [label, value] = line.split('|');
          return { label: label.trim(), value: Number((value || '').replace(/\s/g, '')) || 0, person: people.get(label.trim()) };
        });
      }));
    }
  }
  nodes.push(field('Durée (s)', el('input', { type: 'number', min: MIN, step: 0.1, value: slide.dur }), (s, i) => { s.dur = Math.max(MIN, Number(i.value) || MIN); }));
  nodes.push(field('Transition', dropdown(slide.trans, [['fade', 'Fondu'], ['slide', 'Glissement'], ['zoom', 'Zoom'], ['none', 'Aucune']]), (s, i) => { s.trans = i.value; }));
  const lock = el('input', { type: 'checkbox', checked: slide.lock });
  nodes.push(field('Verrouiller la durée ', lock, (s, i) => { s.lock = i.checked; }));
  nodes.push(el('div', { className: 'actions' }, ...COLORS.map((c) => {
    const b = el('button', { title: c, onclick: () => { for (const s of selected()) s.color = c; commit(); } });
    b.style.cssText = `background:${c};width:28px;height:28px;padding:0;${slide.color === c ? 'border:2px solid var(--fg)' : ''}`;
    return b;
  })));

  if (!many && slide.type !== 'ranking' && slide.type !== 'chart') {
    const figures = slide.photos.map((ref, i) => {
      const fig = el('figure', { draggable: true, title: 'Glisser pour réordonner' },
        el('img', { src: `/media/thumb/${ref.id}`, alt: '', draggable: false }),
        el('button', { textContent: '×', title: 'Retirer', onclick: () => { slide.photos.splice(i, 1); commit(); } }));
      fig.ondragstart = (e) => e.dataTransfer.setData('text/plain', `photo:${i}`);
      fig.ondragover = (e) => e.preventDefault();
      fig.ondrop = (e) => {
        const [kind, from] = e.dataTransfer.getData('text/plain').split(':');
        if (kind !== 'photo') return;
        e.preventDefault();
        slide.photos.splice(i, 0, ...slide.photos.splice(Number(from), 1));
        commit();
      };
      return fig;
    });
    nodes.push(el('h2', { textContent: 'Médias' }), el('div', { className: 'media' }, ...figures));
    nodes.push(el('div', { className: 'actions' },
      el('button', { textContent: 'Choisir…', onclick: () => pickMedia(slide) }),
      el('button', {
        textContent: 'Mélanger', title: 'Tirer d’autres médias au hasard',
        onclick: () => {
          const pool = data.assets.filter((a) => !a.v);
          slide.photos = Array.from({ length: slide.photos.length || 1 }, () => pool.splice(Math.floor(Math.random() * pool.length), 1)[0]).filter(Boolean).map(photoRef);
          commit();
        },
      })));
  }
  nodes.push(el('div', { className: 'actions' },
    el('button', { textContent: 'Dupliquer', onclick: duplicate }),
    el('button', { textContent: 'Supprimer', onclick: remove })));
  box.replaceChildren(...nodes);
}

// --- sélecteur de médias ---
let picking = null, chosen = [], page = 0;
function pickMedia(slide) {
  picking = slide;
  chosen = slide.photos.map((p) => ({ ...p }));
  showGrid(true);
  $('picker').showModal();
}
function showGrid(reset) {
  if (reset) { page = 0; $('grid').replaceChildren(); $('grid').scrollTop = 0; }
  const month = $('fMonth').value, city = $('fCity').value, who = $('fPerson').value;
  const list = data.assets.filter((a) => (!month || a.t.slice(5, 7) === month) && (!city || a.city === city)
    && (!who || a.people.includes(who)) && (!$('fFav').checked || a.fav) && (!$('fVideo').checked || a.v));
  $('grid').append(...list.slice(page * 200, (page + 1) * 200).map((a) => {
    const button = el('button', { title: `${a.t.replace('T', ' ')} ${a.city}` }, el('img', { src: `/media/thumb/${a.id}`, loading: 'lazy', alt: '' }));
    if (a.v) button.append(el('i', { textContent: `▶ ${clockText(a.dur)}` }));
    button.dataset.id = a.id;
    button.onclick = () => {
      const i = chosen.findIndex((c) => c.id === a.id);
      i < 0 ? chosen.push(photoRef(a)) : chosen.splice(i, 1);
      marks();
    };
    return button;
  }));
  page++;
  marks();
}
function marks() {
  for (const button of $('grid').children) {
    const i = chosen.findIndex((c) => c.id === button.dataset.id);
    button.classList.toggle('on', i >= 0);
    button.querySelector('b')?.remove();
    if (i >= 0) button.append(el('b', { textContent: i + 1 }));
  }
  $('picked').textContent = `${chosen.length} sélectionné(s)`;
}
$('grid').onscroll = (e) => { const g = e.target; if (g.scrollTop + g.clientHeight > g.scrollHeight - 300 && g.childElementCount === page * 200) showGrid(false); };
for (const id of ['fMonth', 'fCity', 'fPerson', 'fFav', 'fVideo']) $(id).onchange = () => showGrid(true);
$('cancel').onclick = () => $('picker').close();
$('ok').onclick = () => {
  picking.photos = chosen;
  $('picker').close();
  commit();
};

// --- recadrage sur l'aperçu ---
function refUnder(e) {
  const slide = at(time)?.slide;
  if (!slide?.photos.length) return null;
  if (slide.type !== 'photos') return slide.photos[0];
  const box = canvas.getBoundingClientRect();
  const x = (e.clientX - box.left) / box.width * canvas.width;
  const y = (e.clientY - box.top) / box.height * canvas.height;
  return cells(slide, canvas.width, canvas.height).find((c) => x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h)?.ref;
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
canvas.onpointerdown = (e) => {
  const ref = refUnder(e);
  if (!ref || recording) return;
  canvas.setPointerCapture(e.pointerId);
  let { clientX: x, clientY: y } = e;
  canvas.onpointermove = (m) => {
    const box = canvas.getBoundingClientRect();
    ref.fx = clamp(ref.fx - (m.clientX - x) / box.width * 2, 0, 1);
    ref.fy = clamp(ref.fy - (m.clientY - y) / box.height * 2, 0, 1);
    ({ clientX: x, clientY: y } = m);
    render();
  };
  canvas.onpointerup = () => { canvas.onpointermove = null; commit(false); };
};
let wheelTimer;
canvas.onwheel = (e) => {
  const ref = refUnder(e);
  if (!ref || recording) return;
  e.preventDefault();
  ref.z = clamp(ref.z * (e.deltaY < 0 ? 1.05 : 0.95), 1, 4);
  render();
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => commit(false), 300);
};
canvas.ondblclick = () => $('in-title')?.select();

// --- lecture et export ---
let audioCtx = null, audioNode = null;
function stopAudio() { audioNode?.stop(); audioNode = null; }
function startAudio(from, extraOutput) {
  stopAudio();
  if (!music) return;
  audioCtx ??= new AudioContext();
  audioCtx.resume();
  const gain = audioCtx.createGain();
  const left = total() - from;
  gain.gain.setValueAtTime(1, audioCtx.currentTime + Math.max(0, left - 2));
  gain.gain.linearRampToValueAtTime(0, audioCtx.currentTime + left);
  audioNode = audioCtx.createBufferSource();
  audioNode.buffer = music;
  audioNode.loop = true;
  audioNode.connect(gain);
  gain.connect(extraOutput || audioCtx.destination);
  if (extraOutput) gain.connect(audioCtx.destination);
  audioNode.start(0, from % music.duration);
}
function run(onEnd) {
  let last = performance.now();
  const tick = (now) => {
    if (!playing) return;
    // onglet masqué : on ne saute pas de temps au retour
    time = Math.min(total(), time + Math.min(0.1, (now - last) / 1000));
    last = now;
    render();
    if (time < total()) requestAnimationFrame(tick);
    else { stop(); onEnd?.(); }
  };
  playing = true;
  $('play').textContent = '❚❚';
  requestAnimationFrame(tick);
}
function stop() {
  playing = false;
  $('play').textContent = '▶';
  stopAudio();
  render();
}
function toggle() {
  if (recording || !project.slides.length) return;
  if (playing) return stop();
  if (time >= total() - 0.05) time = 0;
  startAudio(time);
  run();
}

let recorder = null;
async function exportVideo() {
  if (recording) { recorder?.stop(); return; }
  if (!project.slides.length) return;
  const type = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find((t) => window.MediaRecorder?.isTypeSupported(t));
  if (!type) return alert('Ce navigateur ne sait pas enregistrer de vidéo.');
  stop();
  recording = true;
  document.body.classList.add('recording');
  for (const node of document.querySelectorAll('button, input, select, textarea')) if (node.id !== 'export') node.disabled = true;
  $('timeline').inert = $('inspector').inert = true;
  $('status').textContent = 'Préchargement des médias…';
  await Promise.all([...project.slides.flatMap((s) => [...s.photos.map(media), ...s.items.filter((i) => i.person).map((i) => person(i.person))].map((m) => m.ready)), document.fonts.ready]);

  time = 0;
  playing = true;
  render();
  const stream = canvas.captureStream(30);
  let output = null;
  if (music) {
    audioCtx ??= new AudioContext();
    output = audioCtx.createMediaStreamDestination();
    stream.addTrack(output.stream.getAudioTracks()[0]);
  }
  const chunks = [];
  recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 12e6 });
  recorder.ondataavailable = (e) => chunks.push(e.data);
  recorder.onstop = () => {
    const completed = time >= total();
    stop();
    recording = false;
    document.body.classList.remove('recording');
    for (const node of document.querySelectorAll('button, input, select, textarea')) node.disabled = false;
    $('timeline').inert = $('inspector').inert = false;
    $('export').textContent = 'Exporter la vidéo';
    $('status').textContent = '';
    if (completed) download(new Blob(chunks, { type }), `wrapped-${data.year}.${type.includes('mp4') ? 'mp4' : 'webm'}`);
    refresh();
  };
  $('export').textContent = 'Arrêter l’export';
  $('status').textContent = 'Enregistrement en temps réel : gardez cet onglet visible.';
  recorder.start();
  if (output) startAudio(0, output);
  run(() => recorder.stop());
}
document.addEventListener('visibilitychange', () => {
  if (!recording || recorder?.state === 'inactive') return;
  if (document.hidden) { recorder?.pause(); audioCtx?.suspend(); }
  else { recorder?.resume(); audioCtx?.resume(); }
});

function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// --- barre d'outils ---
$('play').onclick = toggle;
$('scrub').oninput = (e) => {
  if (playing) stop();
  time = Number(e.target.value);
  const now = at(time);
  if (now && !sel.has(now.slide.id)) { sel = new Set([now.slide.id]); timeline(); inspector(); }
  render();
};
$('undo').onclick = () => travel(undoStack, redoStack);
$('redo').onclick = () => travel(redoStack, undoStack);
$('format').onchange = (e) => { project.format = e.target.value; commit(); };
$('total').onchange = (e) => setTotal(Number(e.target.value));
for (const b of document.querySelectorAll('[data-total]')) b.onclick = () => setTotal(Number(b.dataset.total));
for (const b of document.querySelectorAll('[data-type]')) b.onclick = () => {
  const type = b.dataset.type;
  const slide = newSlide(type, {
    title: type === 'stat' ? '100' : 'Nouveau titre',
    items: type === 'ranking' || type === 'chart' ? [{ label: 'A', value: 3 }, { label: 'B', value: 2 }] : [],
  });
  const after = current() ? project.slides.indexOf(selected().at(-1)) + 1 : project.slides.length;
  project.slides.splice(after, 0, slide);
  sel = new Set([slide.id]);
  time = startOf(after);
  commit();
  if (type === 'photos') pickMedia(slide);
};
$('reset').onclick = () => { project.slides = autoSlides(data); sel = new Set([project.slides[0]?.id]); time = 0; commit(); };
$('export').onclick = exportVideo;
$('save').onclick = () => download(new Blob([snapshot], { type: 'application/json' }), `wrapped-${data.year}.json`);
$('load').onclick = () => $('projectFile').click();
$('projectFile').onchange = async (e) => {
  try {
    const next = JSON.parse(await e.target.files[0].text());
    if (!Array.isArray(next.slides) || !/^\d+x\d+$/.test(next.format)) throw new Error('format inattendu');
    project = next;
    commit();
  } catch (error) { alert(`Projet illisible : ${error.message}`); }
  e.target.value = '';
};
$('music').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  audioCtx ??= new AudioContext();
  try {
    music = await audioCtx.decodeAudioData(await file.arrayBuffer());
    $('musicName').textContent = file.name;
  } catch { $('musicName').textContent = 'Fichier audio illisible'; }
};
$('theme').onclick = () => localStorage.setItem('theme', document.documentElement.classList.toggle('dark') ? 'dark' : 'light');
document.documentElement.classList.toggle('dark', localStorage.getItem('theme') !== 'light');

document.addEventListener('keydown', (e) => {
  if (recording || $('picker').open || e.target.matches('input:not([type=range]), textarea, select')) return;
  const mod = e.ctrlKey || e.metaKey;
  const i = project.slides.indexOf(current());
  const k = e.key.toLowerCase();
  if (k === ' ') toggle();
  else if (mod && k === 'z') travel(e.shiftKey ? redoStack : undoStack, e.shiftKey ? undoStack : redoStack);
  else if (mod && k === 'y') travel(redoStack, undoStack);
  else if (mod && k === 'd') duplicate();
  else if (mod && k === 'a') { sel = new Set(project.slides.map((s) => s.id)); refresh(); }
  else if (k === 'delete' || k === 'backspace') remove();
  else if (e.altKey && k === 'arrowleft') move(sel, Math.max(0, i - 1));
  else if (e.altKey && k === 'arrowright') move(sel, i + sel.size + 1);
  else if (k === 'arrowleft') select(i - 1);
  else if (k === 'arrowright') select(i + 1);
  else return;
  e.preventDefault();
});

// --- chargement ---
async function loadYear(year) {
  stop();
  $('status').textContent = `Lecture de ${year} dans Immich…`;
  try {
    const response = await fetch(`/api/wrapped?year=${year}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    data = body;
  } catch (error) {
    $('status').textContent = error.message;
    return;
  }
  $('status').textContent = data.assets.length ? '' : `Aucun média en ${year}.`;
  const option = (value, textContent) => el('option', { value, textContent });
  $('fMonth').replaceChildren(option('', 'Tous les mois'), ...Array.from({ length: 12 }, (_, i) => option(String(i + 1).padStart(2, '0'), monthName(i))));
  $('fCity').replaceChildren(option('', 'Tous les lieux'), ...[...new Set(data.assets.map((a) => a.city).filter(Boolean))].sort().map((c) => option(c, c)));
  $('fPerson').replaceChildren(option('', 'Toutes les personnes'), ...Object.entries(data.people).sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => option(id, name)));
  const saved = localStorage.getItem(key());
  open(saved ? JSON.parse(saved) : { format: $('format').value, slides: autoSlides(data) });
}

const now = new Date();
const lastFull = now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear();
$('year').replaceChildren(...Array.from({ length: 30 }, (_, i) => el('option', { value: now.getFullYear() - i, textContent: now.getFullYear() - i })));
$('year').value = lastFull;
$('year').onchange = (e) => loadYear(Number(e.target.value));
await document.fonts.load('700 20px GoogleSans');
loadYear(lastFull);
