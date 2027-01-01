import { everyBeat, findBeats } from './beats.js';
import { applyFilters, autoSlides, cells, COLORS, drawFrame, filmDuration, fitDuration, isContained, mergeSlides, MONTHS, newSlide, photoRef, snapToBeats, suggest, usedIn, XFADE } from './slides.js';

const $ = (id) => document.getElementById(id);
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const coarse = matchMedia('(pointer: coarse)').matches;
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clockText = (s) => { const t = Math.floor(s + 0.05); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };

let data = null;
const emptyFilters = () => ({ people: [], places: [], cameras: [], noPeople: [], noPlaces: [], noCameras: [], partners: false });
const filters = emptyFilters();
const choice = { format: '1080x1920', ...JSON.parse(localStorage.getItem('wrapped-choice') || '{}') };
let project = null;
let sel = new Set(), multi = false;
let time = 0, playing = false, recording = false;
let music = null, audioCtx = null, audioNode = null, master = null, duck = null;
let undoStack = [], redoStack = [], snapshot = '';
const store = (key, value) => { try { localStorage.setItem(key, value); return true; } catch { return false; } };
const stored = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const quality = () => Number(localStorage.getItem('wrapped-quality') || (coarse ? 720 : 1080));

// ---------- médias : seuls les plans proches restent en mémoire ----------
const cache = new Map();
function load(url, video) {
  let item = cache.get(url);
  if (item) return item;
  const node = video ? Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto', loop: true }) : new Image();
  item = { node, url, video, done: false, failed: false };
  item.ready = new Promise((resolve) => {
    const finish = (failed) => { item.done = true; item.failed = failed; resolve(); render(); };
    node.addEventListener(video ? 'loadeddata' : 'load', () => finish(false), { once: true });
    node.addEventListener('error', () => finish(true), { once: true });
    // à l'export, mieux vaut attendre une vidéo lente que la remplacer par une image
    setTimeout(() => { if (!item.done) finish(video); }, video && !recording ? 8000 : 20000);
  });
  if (video) node.addEventListener('seeked', () => render());
  node.src = url;
  // iOS ne charge une vidéo qu'une fois la lecture demandée
  if (video) node.play().then(() => { if (!playing) node.pause(); }).catch(() => {});
  cache.set(url, item);
  return item;
}
const urlOf = (ref) => `/media/${ref.v ? 'video' : 'preview'}/${ref.id}`;
const itemOf = (ref) => {
  const item = load(urlOf(ref), ref.v);
  // vidéo illisible (codec) : son image fixe la remplace
  return item.failed && ref.v ? load(`/media/preview/${ref.id}`, false) : item;
};
const media = (ref) => itemOf(ref).node;
// vidéos : 2 diapos d'avance ; images, plus légères : 6
const around = (i) => [
  ...project.slides.slice(Math.max(0, i - 1), i + 3).flatMap((s) => s.photos),
  ...project.slides.slice(i + 3, i + 7).flatMap((s) => s.photos.filter((p) => !p.v)),
];
function trim(i) {
  const keep = new Set(around(i).flatMap((r) => [urlOf(r), `/media/preview/${r.id}`]));
  for (const [url, item] of cache) {
    if (keep.has(url) || (!item.video && cache.size <= 16)) continue;
    item.gain?.disconnect();
    if (item.video) { item.node.pause(); item.node.removeAttribute('src'); item.node.load(); }
    cache.delete(url);
  }
}

// ---------- temps et rendu ----------
const total = () => project.slides.reduce((s, x) => s + x.dur, 0);
const startOf = (index) => project.slides.slice(0, index).reduce((s, x) => s + x.dur, 0);
function at(t) {
  let start = 0;
  for (const [i, slide] of project.slides.entries()) {
    if (t < start + slide.dur || i === project.slides.length - 1) return { slide, i, local: clamp(t - start, 0, slide.dur) };
    start += slide.dur;
  }
  return null;
}
function render() {
  if (!project || $('editor').hidden) return;
  const now = at(time);
  if (!now) return ctx.clearRect(0, 0, canvas.width, canvas.height);
  trim(now.i);
  around(now.i).forEach(itemOf);
  // en pause, la diapo s'affiche une fois sa transition terminée
  const local = playing ? now.local : Math.max(now.local, Math.min(now.slide.dur, 1));
  const has = (slide, item) => slide?.photos.find((p) => p.v && urlOf(p) === item.url);
  let speaking = false;
  for (const item of cache.values()) {
    if (!item.video) continue;
    const ref = has(now.slide, item);
    const node = item.node;
    // pendant le fondu, la vidéo sortante continue de tourner
    const leaving = !ref && now.local < XFADE && now.slide.trans !== 'none' && has(project.slides[now.i - 1], item);
    if (!playing || !(ref || leaving)) {
      if (!node.paused && item.done) node.pause();
      // prête à sa première image, donc sans attente quand son tour vient
      const next = ref || has(project.slides[now.i + 1], item) || has(project.slides[now.i + 2], item);
      if (next && item.done && !item.failed && item.at !== next.start) node.currentTime = item.at = next.start;
    } else if (ref && node.paused) {
      const target = ref.start + (now.local % Math.max(0.5, (node.duration || 60) - ref.start));
      if (Math.abs(node.currentTime - target) > 0.15) node.currentTime = target;
      item.at = null;
      // lecture refusée (économie d'énergie iOS) : sans le son, sinon l'image fixe prend le relais
      node.play().catch((e) => { if (e.name === 'NotAllowedError') node.muted ? item.failed = true : node.muted = true; });
    }
    const audible = !!(playing && project.sound && ref && audioCtx && !item.failed);
    if (audible && !item.gain) {
      item.gain = audioCtx.createGain();
      item.gain.gain.value = 0;
      audioCtx.createMediaElementSource(node).connect(item.gain).connect(master);
      node.muted = false;
    }
    if (item.gain) level(item.gain, audible ? 1 : 0);
    // un clip sans piste audio ne baisse pas la musique
    if (audible && node.webkitAudioDecodedByteCount !== 0) speaking = true;
  }
  if (duck) level(duck, speaking ? 0.2 : 1);
  drawFrame(ctx, project.slides, now.i, local, media, playing);
  $('scrub').max = total();
  $('scrub').value = time;
  $('clock').textContent = `${clockText(time)} / ${clockText(total())}`;
}

// ---------- navigation ----------
// Chaque écran a son entrée d'historique : le geste retour d'Android recule d'un écran.
let view = 'start';
function show(name) {
  for (const id of ['start', 'pick', 'editor']) $(id).hidden = id !== name;
  if (view === name) return;
  view = name;
  const { screen, from, depth } = history.state;
  if (screen === name) return; // on arrive par le geste retour
  if (from === name) history.back();
  else if (name === 'start') history.go(-depth);
  else history.pushState({ screen: name, from: screen, depth: depth + 1 }, '');
}
function openDialog(dialog) {
  history.pushState({ ...history.state, from: null, depth: history.state.depth + 1, dialog: true }, '');
  dialog.showModal();
}
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('close', () => { if (history.state.dialog) history.back(); });
window.onpopstate = () => {
  const dialog = document.querySelector('dialog[open]');
  const screen = history.state?.screen || 'start';
  if (dialog) return dialog.close();
  if (screen === view) return;
  if (recording) {
    history.pushState({ screen: view, from: screen, depth: history.state.depth + 1 }, '');
    alert('Export en cours : touchez « Annuler » pour l’arrêter.');
  } else if (screen === 'pick' && data) openPicker();
  else if (screen === 'editor' && project && data?.year === project.year) {
    Object.assign(filters, emptyFilters(), structuredClone(project.filters));
    show('editor');
    refresh();
  } else backToStart();
};
window.onbeforeunload = (e) => { if (recording) e.preventDefault(); };

// ---------- écran de départ ----------
// Sans exclusion, la clé reste celle d'avant : les montages déjà sauvegardés sont retrouvés.
const projectKey = (year) => {
  const lists = Object.values(filters).filter(Array.isArray).map((v) => [...v].sort());
  return `wrapped2-${year}-${JSON.stringify(lists.slice(3).some((v) => v.length) ? lists : lists.slice(0, 3))}${filters.partners ? '+partenaires' : ''}`;
};
const excludedKey = (key) => `no${key[0].toUpperCase()}${key.slice(1)}`;

// Toucher : inclure (ou annuler). Appui long, clic droit ou Maj+Entrée : exclure.
function chip(button, key, value) {
  const no = excludedKey(key);
  const paint = () => {
    const on = filters[key].includes(value), off = filters[no].includes(value);
    button.classList.toggle('on', on);
    button.classList.toggle('off', off);
    button.setAttribute('aria-pressed', on);
    button.setAttribute('aria-description', off ? 'exclu' : '');
  };
  const toggle = (exclude) => {
    const had = filters[exclude ? no : key].includes(value) || (!exclude && filters[no].includes(value));
    for (const list of [key, no]) filters[list] = filters[list].filter((v) => v !== value);
    if (!had) filters[exclude ? no : key].push(value);
    paint();
    summary();
  };
  let timer, held = false, start;
  const cancel = () => clearTimeout(timer);
  const long = () => { cancel(); held = true; navigator.vibrate?.(30); toggle(true); };
  button.onpointerdown = (e) => {
    held = false;
    start = e;
    cancel();
    if (e.button === 0) timer = setTimeout(long, 500);
  };
  // le doigt qui fait défiler la liste n'est pas un appui long
  button.onpointermove = (e) => { if (start && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 10) cancel(); };
  button.onpointerup = button.onpointercancel = button.onpointerleave = cancel;
  button.oncontextmenu = (e) => { e.preventDefault(); if (!held) long(); };
  button.onclick = (e) => { if (!held) toggle(e.shiftKey); held = false; };
  paint();
  return button;
}
const filtered = () => applyFilters(data.assets, filters);

function facet(title, key, entries, faces) {
  if (!entries.length) return [];
  const box = el('div', { className: `chips facet${faces ? ' faces' : ''}` }, ...entries.map(([value, label, count]) => {
    const button = faces
      ? el('button', { title: `${label} · ${count}` }, el('img', { src: `/media/person/${value}`, alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }), el('span', { textContent: label }))
      : el('button', {}, label, el('small', { textContent: count }));
    return chip(button, key, value);
  }));
  box.onscroll = () => fadeEnd(box);
  return [el('h2', { textContent: title }), box];
}
// un fondu en bas signale qu'une liste continue
const fadeEnd = (box) => box.classList.toggle('more', box.scrollTop + box.clientHeight < box.scrollHeight - 4);
function counted(values) {
  const count = new Map();
  for (const v of values) if (v) count.set(v, (count.get(v) || 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]);
}
function facets() {
  const assets = filters.partners ? data.assets : data.assets.filter((a) => !a.p);
  const shared = data.assets.filter((a) => a.p).length;
  $('partners').checked = filters.partners;
  $('partnersHint').textContent = shared
    ? `${shared} médias de partenaires en ${data.year}.`
    : `Aucun média de partenaire en ${data.year} (dans Immich, le partenaire doit être affiché dans votre chronologie).`;
  const people = counted(assets.flatMap((a) => a.people)).map(([id, n]) => [id, data.people[id], n]);
  // villes et pays ensemble ; une ville homonyme d'un pays n'apparaît qu'une fois
  const places = [...new Map([...counted(assets.map((a) => a.city)), ...counted(assets.map((a) => a.country))].map(([v, n]) => [v, [v, v, n]])).values()].sort((a, b) => b[2] - a[2]);
  const cameras = counted(assets.map((a) => a.camera)).map(([v, n]) => [v, v, n]);
  for (const [key, entries] of Object.entries({ people, places, cameras })) {
    for (const list of [key, excludedKey(key)]) filters[list] = filters[list].filter((v) => entries.some((e) => e[0] === v));
  }
  $('facets').replaceChildren(...facet('Personnes', 'people', people, true), ...facet('Lieux', 'places', places), ...facet('Appareils photo', 'cameras', cameras));
  document.querySelectorAll('.facet:not(.faces)').forEach(fadeEnd);
}
function summary() {
  const list = data ? filtered() : [];
  const videos = list.filter((a) => a.v).length;
  $('count').textContent = !data ? '' : list.length ? `${list.length - videos} photos · ${videos} vidéos` : data.assets.some((a) => filters.partners || !a.p) ? 'Aucun média : retirez un filtre.' : `Aucun média en ${data.year}.`;
  const saved = data && localStorage.getItem(projectKey(data.year));
  if (data) store('wrapped-last', JSON.stringify({ year: data.year, filters }));
  $('create').disabled = !list.length;
  $('resume').hidden = !saved;
}
function subtitle() {
  const short = (values) => (values.length > 3 ? [...values.slice(0, 3), '…'] : values).join(', ');
  return [
    filters.people.length && `avec ${short(filters.people.map((id) => data.people[id]))}`,
    filters.places.length && short(filters.places),
    filters.cameras.length && short(filters.cameras),
  ].filter(Boolean).join(' · ');
}

let request = null;
async function loadYear(year) {
  request?.abort();
  request = new AbortController();
  const previous = data;
  data = null;
  $('facets').replaceChildren();
  summary();
  for (const b of $('years').children) b.classList.toggle('on', Number(b.textContent) === year);
  $('loading').textContent = `Lecture de ${year} dans Immich… (long la première fois sur une grosse bibliothèque)`;
  try {
    const response = await fetch(`/api/wrapped?year=${year}`, { signal: request.signal });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    data = body;
  } catch (error) {
    if (error.name !== 'AbortError') {
      data = previous;
      if (data) { facets(); summary(); }
      for (const b of $('years').children) b.classList.toggle('on', Number(b.textContent) === data?.year);
      $('loading').textContent = error.message;
    }
    return false;
  }
  $('loading').textContent = '';
  facets();
  summary();
  return true;
}

function showEditor(next, previous) {
  project = next;
  snapshot = JSON.stringify(project);
  undoStack = previous ? [previous] : [];
  redoStack = [];
  used = usedIn(project.slides);
  save();
  sel = new Set(project.slides[0] ? [project.slides[0].id] : []);
  multi = false;
  time = 0;
  show('editor');
  decodeMusic();
  $('heading').textContent = project.year;
  openTab(null);
  clearResult();
  refresh();
  rebeat();
}
function backToStart() {
  stop();
  show('start');
  if (data) facets();
  summary();
}

// ---------- choix mois par mois ----------
// Chaque jeu de filtres a sa sélection, comme il a son montage.
let picks = {}, month = '', byMonth = new Map(), only = { fav: false, video: false }, shown = 0, monthList = [];
let used = new Set(), undoPick = null;
const pickKey = () => `picks-${projectKey(data.year)}`;
const monthOf = (a) => a.t.slice(5, 7);
// un mois jamais ouvert garde la proposition (mémorisée : elle sert à chaque toucher)
let proposals = new Map();
const proposal = (m) => proposals.get(m) ?? proposals.set(m, suggest(byMonth.get(m), filters).map((a) => a.id)).get(m);
const picksOf = (m) => new Set(picks[m] ?? proposal(m));
const chosenAssets = () => [...byMonth.keys()].flatMap((m) => { const ids = picksOf(m); return byMonth.get(m).filter((a) => ids.has(a.id)); });

function openPicker() {
  stop();
  byMonth = new Map();
  proposals = new Map();
  for (const a of filtered()) {
    if (!byMonth.has(monthOf(a))) byMonth.set(monthOf(a), []);
    byMonth.get(monthOf(a)).push(a);
  }
  if (!byMonth.size) return backToStart();
  const made = stored(projectKey(data.year));
  picks = stored(pickKey()) || (made ? picksFrom(made.slides) : {});
  const saved = localStorage.getItem(`${pickKey()}-month`);
  show('pick');
  showMonth(byMonth.has(saved) ? saved : byMonth.keys().next().value);
}
function savePicks() {
  return store(pickKey(), JSON.stringify(picks));
}
// Sélection correspondant à un montage.
function picksFrom(slides) {
  const ids = usedIn(slides), out = {};
  for (const a of data.assets) {
    out[monthOf(a)] ??= [];
    if (ids.has(a.id)) out[monthOf(a)].push(a.id);
  }
  return out;
}
// Ce qui est ajouté ou supprimé dans l'éditeur l'est aussi dans la sélection.
function syncPicks() {
  const before = used;
  used = usedIn(project.slides);
  if (!data || (before.size === used.size && [...used].every((id) => before.has(id)))) return;
  const made = picksFrom(project.slides), saved = stored(pickKey()) || {};
  for (const [m, ids] of Object.entries(made)) {
    saved[m] = saved[m] ? [...saved[m].filter((id) => !before.has(id) || used.has(id)), ...ids.filter((id) => !before.has(id) && !saved[m].includes(id))] : ids;
  }
  store(pickKey(), JSON.stringify(saved));
}
// les choix masqués par les filtres du moment sont conservés
function setPicks(ids) {
  const visible = new Set(byMonth.get(month).map((a) => a.id));
  picks[month] = [...(picks[month] || []).filter((id) => !visible.has(id)), ...ids.filter((id) => visible.has(id))];
  const ok = savePicks();
  paintPicks();
  if (!ok) $('tally').textContent = 'Stockage du navigateur plein : sélection non enregistrée.';
}
// Proposition, Tout, Aucun : annulables, car ils touchent tout le mois.
function setAllPicks(ids) {
  const before = picks[month];
  setPicks(ids);
  keepUndo(() => { picks[month] = before; savePicks(); keepUndo(null); paintPicks(); });
}
function keepUndo(action) {
  undoPick = action;
  $('undoPick').hidden = !action;
}
function showMonth(next) {
  month = next;
  keepUndo(null);
  store(`${pickKey()}-month`, month);
  if (!picks[month]) { picks[month] = [...picksOf(month)]; savePicks(); }
  $('pickTitle').textContent = `${MONTHS[month - 1]} ${data.year}`;
  fillDays();
}
function fillDays() {
  monthList = byMonth.get(month).filter((a) => (!only.fav || a.fav) && (!only.video || a.v));
  shown = 0;
  $('days').replaceChildren();
  $('days').scrollTop = 0;
  moreDays();
  paintPicks();
}
// par paquets : un mois peut compter des milliers de médias
function moreDays() {
  for (const a of monthList.slice(shown, shown + 120)) {
    const day = a.t.slice(0, 10);
    if ($('days').lastElementChild?.dataset.day !== day) {
      const label = new Date(`${day}T12:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric' });
      $('days').append(el('h2', { textContent: [label, a.city].filter(Boolean).join(' · ') }), el('div', { className: 'day' }));
      $('days').lastElementChild.dataset.day = day;
    }
    $('days').lastElementChild.append(tile(a));
  }
  shown += 120;
}
function tile(a) {
  const node = el('button', { className: 'tile' }, el('img', { src: `/media/thumb/${a.id}`, alt: a.t.replace('T', ' '), loading: 'lazy' }));
  node.dataset.id = a.id;
  if (a.v) node.append(el('i', { textContent: `▶ ${clockText(a.dur)}` }));
  let timer, held = false, start;
  const cancel = () => clearTimeout(timer);
  const long = () => { cancel(); held = true; navigator.vibrate?.(30); preview(a); };
  node.onpointerdown = (e) => { held = false; start = e; cancel(); if (e.button === 0) timer = setTimeout(long, 500); };
  node.onpointermove = (e) => { if (start && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 10) cancel(); };
  node.onpointerup = node.onpointercancel = node.onpointerleave = cancel;
  node.oncontextmenu = (e) => { e.preventDefault(); if (!held) long(); };
  node.onclick = () => { if (!held) togglePick(a.id); held = false; };
  return node;
}
function togglePick(id) {
  keepUndo(null);
  const ids = picksOf(month);
  ids.has(id) ? ids.delete(id) : ids.add(id);
  setPicks([...ids]);
}
function preview(a) {
  const node = a.v
    ? el('video', { src: `/media/video/${a.id}`, controls: true, autoplay: true, muted: true, playsInline: true })
    : el('img', { src: `/media/preview/${a.id}`, alt: '' });
  $('previewBox').replaceChildren(node);
  const label = () => { $('previewPick').textContent = picksOf(month).has(a.id) ? 'Retirer' : 'Choisir'; };
  $('previewPick').onclick = () => { togglePick(a.id); label(); };
  label();
  openDialog($('preview'));
}
function paintPicks() {
  const ids = picksOf(month);
  for (const node of $('days').querySelectorAll('.tile')) {
    node.classList.toggle('on', ids.has(node.dataset.id));
    node.setAttribute('aria-pressed', ids.has(node.dataset.id));
  }
  const keys = [...byMonth.keys()];
  $('months').replaceChildren(...keys.map((m) => {
    const own = picks[m] && new Set(picks[m]);
    const count = own ? byMonth.get(m).filter((a) => own.has(a.id)).length : null;
    return button(MONTHS[m - 1].slice(0, 4), () => showMonth(m), { className: m === month ? 'on' : '' }, el('small', { textContent: count ?? '·' }));
  }));
  $('months').querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  const all = chosenAssets();
  $('tally').textContent = `${byMonth.get(month).filter((a) => ids.has(a.id)).length} choisis ce mois · film : ${all.length} médias, ≈ ${clockText(filmDuration(all))}`;
  $('now').disabled = !all.length;
  const i = keys.indexOf(month);
  $('prev').disabled = i === 0;
  $('next').textContent = i === keys.length - 1 ? 'Créer la vidéo' : `${MONTHS[keys[i + 1] - 1]} ›`;
}
function createVideo() {
  const list = chosenAssets();
  if (!list.length) return;
  for (const m of byMonth.keys()) picks[m] ??= proposal(m);
  savePicks();
  const previous = localStorage.getItem(projectKey(data.year));
  const old = stored(projectKey(data.year))?.slides;
  const slides = old?.length
    ? mergeSlides(old, list, new Set([...byMonth.values()].flat().map((a) => a.id)), new Map(data.assets.map((a) => [a.id, a])))
    : autoSlides(list, { year: data.year, subtitle: subtitle() });
  showEditor({ ...stored(projectKey(data.year)), v: 2, year: data.year, filters: structuredClone(filters), format: choice.format, beat: stored(projectKey(data.year))?.beat ?? (music ? 1 : 0), slides }, previous);
}

// ---------- historique et sauvegarde ----------
function clearResult() {
  $('result').hidden = true;
  $('status').textContent = '';
}
function save() {
  if (!store(projectKey(project.year), snapshot)) $('status').textContent = 'Stockage du navigateur plein : exportez le projet (Plus > Sauvegarder).';
  syncPicks();
  choice.format = project.format;
  paintChoice();
}
function commit(redrawInspector = true) {
  onBeat();
  const next = JSON.stringify(project);
  if (next !== snapshot) {
    clearResult();
    undoStack.push(snapshot);
    if (undoStack.length > 300) undoStack.shift();
    redoStack = [];
    snapshot = next;
    save();
  }
  refresh(redrawInspector);
}
function travel(from, to) {
  if (!from.length) return;
  clearResult();
  to.push(snapshot);
  snapshot = from.pop();
  project = JSON.parse(snapshot);
  save();
  refresh();
}
function refresh(redrawInspector = true) {
  sel = new Set([...sel].filter((id) => project.slides.some((s) => s.id === id)));
  if (!sel.size && project.slides[0]) sel.add(at(time).slide.id);
  const scale = quality() / 1080;
  const [w, h] = project.format.split('x').map((n) => Math.round(Number(n) * scale));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  $('undo').disabled = !undoStack.length;
  $('redo').disabled = !redoStack.length;
  time = Math.min(time, total());
  timeline();
  if (redrawInspector) inspector();
  render();
}

// ---------- sélection et actions ----------
const selected = () => project.slides.filter((s) => sel.has(s.id));
const current = () => selected()[0];
function select(index, event) {
  const slide = project.slides[index];
  if (!slide) return;
  if (multi || event?.ctrlKey || event?.metaKey) {
    sel.has(slide.id) && sel.size > 1 ? sel.delete(slide.id) : sel.add(slide.id);
  } else if (event?.shiftKey && current()) {
    const from = project.slides.indexOf(current());
    for (let i = Math.min(from, index); i <= Math.max(from, index); i++) sel.add(project.slides[i].id);
  } else sel = new Set([slide.id]);
  stop();
  time = startOf(index);
  refresh();
}
function move(ids, target) {
  const moving = project.slides.filter((s) => ids.has(s.id));
  const anchor = project.slides.slice(target).find((s) => !ids.has(s.id));
  const rest = project.slides.filter((s) => !ids.has(s.id));
  rest.splice(anchor ? rest.indexOf(anchor) : rest.length, 0, ...moving);
  project.slides = rest;
  if (moving[0]) time = startOf(rest.indexOf(moving[0]));
  commit();
}
const shift = (step) => {
  const first = project.slides.indexOf(current());
  move(sel, step < 0 ? Math.max(0, first - 1) : project.slides.indexOf(selected().at(-1)) + 2);
};
function duplicate() {
  const copies = selected().map((s) => ({ ...structuredClone(s), id: newSlide().id }));
  if (!copies.length) return;
  project.slides.splice(project.slides.indexOf(selected().at(-1)) + 1, 0, ...copies);
  sel = new Set(copies.map((c) => c.id));
  commit();
}
function remove() {
  stop();
  const index = project.slides.indexOf(current());
  project.slides = project.slides.filter((s) => !sel.has(s.id));
  const next = project.slides[Math.min(index, project.slides.length - 1)];
  sel = new Set(next ? [next.id] : []);
  time = next ? startOf(project.slides.indexOf(next)) : 0;
  commit();
}
function addSlide(type) {
  const slide = newSlide(type, type === 'title' ? { title: 'Titre', dur: 3 } : {});
  const after = current() ? project.slides.indexOf(selected().at(-1)) + 1 : project.slides.length;
  project.slides.splice(after, 0, slide);
  sel = new Set([slide.id]);
  time = startOf(after);
  commit();
  if (type === 'photos') { added = slide.id; pickMedia(slide); }
  else openTab('text');
}

// ---------- frise ----------
// Appui long au doigt : supprime la diapo (ou toute la sélection si elle en fait partie).
function longPressDelete(li, slide) {
  let timer, start;
  const cancel = () => clearTimeout(timer);
  li.onpointerdown = (e) => {
    cancel();
    if (e.pointerType === 'mouse' || recording) return;
    start = e;
    timer = setTimeout(() => {
      navigator.vibrate?.(30);
      if (!sel.has(slide.id)) sel = new Set([slide.id]);
      const count = sel.size;
      multi = false;
      remove();
      $('status').textContent = `${count > 1 ? `${count} diapos supprimées` : 'Diapo supprimée'} · ↶ pour annuler.`;
    }, 600);
  };
  // le doigt qui fait défiler la frise n'est pas un appui long
  li.onpointermove = (e) => { if (start && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 10) cancel(); };
  li.onpointerup = li.onpointercancel = li.onpointerleave = cancel;
  li.oncontextmenu = (e) => e.preventDefault();
}
// les vignettes ne sont demandées qu'à l'approche : un montage peut compter des milliers de diapos
const seen = new Set();
const thumb = (li) => { li.style.backgroundImage = `url(/media/thumb/${li.dataset.thumb})`; seen.add(li.dataset.thumb); };
const thumbs = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { thumb(e.target); thumbs.unobserve(e.target); }
}, { root: $('timeline'), rootMargin: '0px 800px' });
const SCALE = 44; // pixels par seconde
const width = (slide) => `${Math.max(56, slide.dur * SCALE)}px`;
// repères des battements sur la vignette
function ticks(li, start, grid) {
  const at = start % music.buffer.duration;
  const next = grid.beats.find((b) => b >= at - 0.01) ?? grid.beats[0] + music.buffer.duration;
  li.style.setProperty('--beat', `${grid.step * SCALE}px`);
  li.style.setProperty('--first', `${(next - at - grid.step / 2) * SCALE - 3}px`);
}
function timeline() {
  const list = $('timeline');
  thumbs.disconnect();
  const grid = rhythm();
  let start = 0;
  list.classList.toggle('beats', !!grid);
  list.replaceChildren(...project.slides.map((slide, i) => {
    const li = el('li', { className: sel.has(slide.id) ? 'sel' : '', draggable: !coarse });
    li.style.width = width(slide);
    if (grid) ticks(li, start, grid);
    start += slide.dur;
    li.style.backgroundColor = slide.color;
    if (slide.photos[0]) {
      li.dataset.thumb = slide.photos[0].id;
      seen.has(li.dataset.thumb) ? thumb(li) : thumbs.observe(li);
    }
    const label = el('span', { textContent: `${slide.lock ? '🔒' : ''}${slide.dur.toFixed(1)}s ${slide.title}` });
    const handle = el('em');
    li.append(label, handle);
    li.onclick = (e) => select(i, e);
    longPressDelete(li, slide);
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
        const before = slide.dur;
        slide.dur = magnet(i, dur + (m.clientX - x) / SCALE);
        if (grid && slide.dur !== before) navigator.vibrate?.(8);
        li.style.width = width(slide);
        label.textContent = `${slide.dur.toFixed(1)}s`;
      };
      handle.onpointerup = handle.onpointercancel = () => commit();
    };
    return li;
  }));
  list.querySelector('.sel')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---------- panneau de réglages ----------
let tab = null;
function openTab(name) {
  tab = name;
  $('inspector').classList.toggle('open', !!name);
  $('inspector').dataset.show = name || '';
  for (const b of $('tabs').children) b.classList.toggle('on', b.dataset.tab === name);
}
const button = (textContent, onclick, extra = {}, ...children) => el('button', { textContent, onclick, ...extra }, ...children);
const actions = (...nodes) => el('div', { className: 'chips actions' }, ...nodes);
const group = (name, title, ...nodes) => {
  const box = el('div', {}, el('h2', { textContent: title }), ...nodes);
  box.dataset.tab = name;
  return box;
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
function setAll(key, value) {
  for (const s of selected()) s[key] = value;
  commit();
}

// une vidéo n'est pas allongée au-delà de ce qu'elle contient : elle bouclerait
function longest() {
  const length = new Map(data?.assets.filter((a) => a.v).map((a) => [a.id, a.dur]));
  return (s) => {
    const clip = s.photos.length === 1 && s.photos[0].v && length.get(s.photos[0].id);
    return clip ? Math.max(s.dur, clip - s.photos[0].start) : Infinity;
  };
}
// project.beat : un changement de diapo tous les n battements au plus serré, 0 = libre.
// Recalé à chaque modification : le rythme tient quand on retouche le montage.
function rhythm() {
  if (!project?.beat || !music?.buffer) return null;
  if (music.rhythm === undefined) {
    const { buffer } = music;
    music.rhythm = findBeats(Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i)), buffer.sampleRate);
  }
  if (!music.rhythm) return null;
  const n = Number(project.beat);
  if (music.grid?.n !== n) music.grid = { n, step: music.rhythm.step * n, beats: everyBeat(music.rhythm, n) };
  return music.grid;
}
function onBeat(slides = project.slides) {
  const grid = rhythm();
  if (grid) snapToBeats(slides, grid.beats, music.buffer.duration, longest());
}
// Durée aimantée d'une diapo pendant qu'on tire sa poignée.
function magnet(i, dur) {
  if (!rhythm()) return Math.max(0.5, Math.round(dur * 10) / 10);
  const slides = project.slides.slice(0, i + 2).map((s) => ({ ...s }));
  slides[i].dur = Math.max(0.5, dur);
  onBeat(slides);
  return slides[i].dur;
}
// Musique choisie, changée ou montage rouvert : calage sur le morceau présent, sans étape d'annulation.
async function rebeat() {
  if (!project?.beat || !music || view !== 'editor' || recording) return;
  $('status').textContent = 'Recherche du rythme…';
  await decodeMusic();
  await new Promise((resolve) => setTimeout(resolve, 50)); // laisse le message s'afficher
  if (view !== 'editor' || recording) return;
  const found = rhythm();
  if (!found) project.beat = 0;
  onBeat();
  snapshot = JSON.stringify(project);
  save();
  refresh();
  $('status').textContent = found ? `Diapos calées sur ${music.rhythm.bpm} BPM.` : 'Aucun rythme net dans ce morceau : durées libres.';
}
async function setBeat(n) {
  stop();
  project.beat = n;
  if (n && music.rhythm === undefined) return rebeat();
  commit();
  if (n && !rhythm()) rebeat();
}

function setTotal(target) {
  fitDuration(project.slides, target, longest());
  const least = total();
  commit();
  $('status').textContent = least > target + 0.5
    ? `Minimum ${clockText(Math.ceil(total()))} avec ${project.slides.length} diapos (1 s chacune) : supprimez-en pour raccourcir.`
    : rhythm() && total() > target + 2 * rhythm().step
      ? `Minimum ${clockText(total())} à ce rythme : choisissez plus de battements ou supprimez des diapos.`
      : '';
}

function inspector() {
  const slide = current();
  const box = $('inspector');
  const scroll = box.scrollTop;
  const general = group('more', 'Vidéo',
    field('Format', dropdown(project.format, [['1080x1920', '9:16 vertical'], ['1920x1080', '16:9 paysage'], ['1080x1080', '1:1 carré']]), (_, i) => { project.format = i.value; }),
    field('Qualité', dropdown(String(quality()), [['720', '720p (conseillé sur téléphone)'], ['1080', '1080p']]), (_, i) => { localStorage.setItem('wrapped-quality', i.value); }),
    field('Son des vidéos (musique baissée) ', el('input', { type: 'checkbox', checked: !!project.sound }), (_, i) => { project.sound = i.checked; }),
    actions(
      button(music ? `Musique : ${music.name}` : 'Ajouter une musique', () => document.querySelector('.music').click()),
      ...(music ? [button('Retirer la musique', removeMusic)] : []),
      button('Modifier ma sélection', editPicks, { disabled: !data }),
      button('Sauvegarder', () => download(new Blob([snapshot], { type: 'application/json' }), `wrapped-${project.year}.json`)),
      button('Importer', () => $('projectFile').click()),
      button('Thème', theme)));
  if (!slide) return box.replaceChildren(general);
  const many = sel.size > 1;

  const figures = many ? [] : slide.photos.map((ref, i) => el('figure', {},
    el('img', { src: `/media/thumb/${ref.id}`, alt: '' }),
    button('×', () => { slide.photos.splice(i, 1); commit(); }, { title: 'Retirer' })));
  const mediaBox = group('media', many ? `${sel.size} diapos` : 'Médias',
    ...(many ? [el('p', { className: 'hint', textContent: 'Sélectionnez une seule diapo pour changer ses médias.' })] : [
      actions(button('Choisir…', () => pickMedia(slide), { className: 'primary' }), button('Au hasard', () => shuffle(slide))),
      el('div', { className: 'media' }, ...figures),
    ]),
    field('Cadrage', dropdown(slide.fit, [['auto', 'Automatique'], ['cover', 'Remplir l’écran'], ['contain', 'Image entière']]), (s, i) => { s.fit = i.value; }),
    el('p', { className: 'hint', textContent: 'Sur l’aperçu : glisser pour recadrer, pincer ou molette pour zoomer.' }));

  const names = many ? [] : slide.type === 'title' ? [['kicker', 'Surtitre'], ['title', 'Titre'], ['sub', 'Sous-titre']] : [['title', 'Légende'], ['sub', 'Deuxième ligne']];
  const textBox = group('text', 'Texte', ...names.map(([k, label]) => field(label, el('input', { value: slide[k], id: `in-${k}` }), (s, i) => { if (s[k] !== i.value) delete s.auto; s[k] = i.value; })),
    ...(many ? [el('p', { className: 'hint', textContent: 'Sélectionnez une seule diapo pour modifier son texte.' })] : []));

  const unit = rhythm()?.step || 0.5; // un battement, ou une demi-seconde
  const step = (sign) => () => { for (const s of selected()) s.dur = Math.max(0.5, +(s.dur + sign * unit).toFixed(2)); commit(); };
  const lock = el('input', { type: 'checkbox', checked: slide.lock });
  const timeBox = group('time', 'Durée et ordre',
    actions(button('−', step(-1)), el('b', { textContent: `${slide.dur.toFixed(1)} s` }), button('+', step(1))),
    field('Verrouiller ', lock, (s, i) => { s.lock = i.checked; }),
    actions(button('◀ Avancer', () => shift(-1)), button('Reculer ▶', () => shift(1))),
    el('h2', { textContent: `Durée totale : ${clockText(total())}` }),
    actions(...[15, 30, 60, 90, 180].map((s) => button(s < 60 ? `${s} s` : clockText(s), () => setTotal(s)))),
    el('label', {}, `Aimanter au rythme${!music ? ' (ajoutez une musique)' : music.rhythm ? ` (${music.rhythm.bpm} BPM)` : ''}`,
      Object.assign(dropdown(String((music && project.beat) || 0), [['0', 'Non, durées libres'], ['1', 'Chaque battement'], ['2', 'Un battement sur 2'], ['4', 'Un battement sur 4']]), { disabled: !music, onchange: (e) => setBeat(Number(e.target.value)) })),
    el('label', {}, 'Durée libre (secondes)', el('input', { type: 'number', inputMode: 'numeric', min: 3, value: Math.round(total()), onchange: (e) => setTotal(Number(e.target.value)) })),
    field('Transition', dropdown(slide.trans, [['fade', 'Fondu enchaîné'], ['black', 'Fondu au noir'], ['none', 'Coupe franche']]), (s, i) => { s.trans = i.value; }));

  const more = group('more', 'Diapo',
    actions(
      button(multi ? 'Terminer la sélection' : 'Sélection multiple', () => { multi = !multi; if (!multi) sel = new Set([slide.id]); refresh(); }),
      button('Tout sélectionner', () => { sel = new Set(project.slides.map((s) => s.id)); refresh(); }),
      button('Ajouter une carte titre', () => addSlide('title')),
      button('Dupliquer', duplicate),
      button('Supprimer', remove)),
    actions(...COLORS.map((c) => {
      const b = button('', () => setAll('color', c), { className: 'swatch', title: `Fond ${c}` });
      b.style.background = c;
      b.style.borderColor = slide.color === c ? 'var(--primary)' : 'var(--line)';
      return b;
    })));

  box.replaceChildren(mediaBox, textBox, timeBox, more, general);
  box.scrollTop = scroll;
}
function editPicks() {
  Object.assign(filters, emptyFilters(), structuredClone(project.filters));
  store(pickKey(), JSON.stringify(picksFrom(project.slides)));
  openPicker();
}
const pool = (all) => (all ? data.assets.filter((a) => project.filters.partners || !a.p) : applyFilters(data.assets, project.filters));
function shuffle(slide) {
  const list = pool(false).filter((a) => !a.v);
  const n = slide.photos.length || 1;
  slide.photos = Array.from({ length: Math.min(n, list.length) }, () => photoRef(list.splice(Math.floor(Math.random() * list.length), 1)[0]));
  commit();
}

// ---------- sélecteur de médias ----------
let added = null, picking = null, chosen = [], page = 0, list = [];
function pickMedia(slide) {
  if (!data) return;
  picking = slide;
  chosen = slide.photos.map((p) => ({ ...p }));
  $('fMonth').value = '';
  showGrid(true);
  openDialog($('picker'));
}
function showGrid(reset) {
  if (reset) {
    page = 0;
    $('grid').replaceChildren();
    $('grid').scrollTop = 0;
    const month = $('fMonth').value;
    list = pool($('fAll').checked).filter((a) => (!month || a.t.slice(5, 7) === month) && (!$('fFav').checked || a.fav) && (!$('fVideo').checked || a.v));
  }
  $('grid').append(...list.slice(page * 120, (page + 1) * 120).map((a) => {
    const tile = el('button', { title: `${a.t.replace('T', ' ')} ${a.city}` }, el('img', { src: `/media/thumb/${a.id}`, loading: 'lazy', alt: '' }));
    if (a.v) tile.append(el('i', { textContent: `▶ ${clockText(a.dur)}` }));
    tile.dataset.id = a.id;
    tile.onclick = () => {
      const i = chosen.findIndex((c) => c.id === a.id);
      i < 0 ? chosen.push(photoRef(a)) : chosen.splice(i, 1);
      marks();
    };
    return tile;
  }));
  page++;
  marks();
}
function marks() {
  for (const tile of $('grid').children) {
    const i = chosen.findIndex((c) => c.id === tile.dataset.id);
    tile.classList.toggle('on', i >= 0);
    tile.querySelector('b')?.remove();
    if (i >= 0) tile.append(el('b', { textContent: i + 1 }));
  }
  $('picked').textContent = `${chosen.length} choisi(s)`;
}
$('fMonth').replaceChildren(el('option', { value: '', textContent: 'Tous les mois' }), ...MONTHS.map((m, i) => el('option', { value: String(i + 1).padStart(2, '0'), textContent: m })));
$('grid').onscroll = (e) => { const g = e.target; if (g.scrollTop + g.clientHeight > g.scrollHeight - 400 && page * 120 < list.length) showGrid(false); };
for (const id of ['fMonth', 'fFav', 'fVideo', 'fAll']) $(id).onchange = () => showGrid(true);
$('cancel').onclick = () => $('picker').close();
$('ok').onclick = () => { added = null; picking.photos = chosen; $('picker').close(); commit(); };
$('picker').addEventListener('close', () => {
  if (added && !picking.photos.length) { sel = new Set([added]); remove(); }
  added = null;
});

// ---------- recadrage et zoom sur l'aperçu ----------
const pointers = new Map();
let moved = false;
const toCanvas = (e) => {
  const box = canvas.getBoundingClientRect();
  return { x: ((e.clientX - box.left) / box.width) * canvas.width, y: ((e.clientY - box.top) / box.height) * canvas.height };
};
function refUnder(e) {
  const slide = at(time)?.slide;
  if (!slide?.photos.length || recording) return null;
  if (slide.type !== 'photos' || slide.photos.length === 1) return slide.photos[0];
  const { x, y } = toCanvas(e);
  return cells(slide, canvas.width, canvas.height).find((c) => x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h)?.ref;
}
canvas.onpointerdown = (e) => {
  const ref = refUnder(e);
  if (!ref) return;
  stop();
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, ref });
  moved = false;
};
canvas.onpointermove = (e) => {
  const from = pointers.get(e.pointerId);
  if (!from) return;
  const box = canvas.getBoundingClientRect();
  const other = [...pointers].find(([id]) => id !== e.pointerId)?.[1];
  if (other) {
    const ratio = Math.hypot(e.clientX - other.x, e.clientY - other.y) / (Math.hypot(from.x - other.x, from.y - other.y) || 1);
    from.ref.z = clamp(from.ref.z * ratio, 1, 4);
  } else {
    const slide = at(time).slide;
    const node = media(from.ref);
    let sx = -1, sy = -1;
    if (slide.photos.length === 1 && isContained(slide, node, canvas.width, canvas.height)) {
      const mw = node.videoWidth || node.naturalWidth, mh = node.videoHeight || node.naturalHeight;
      const s = Math.min(canvas.width / mw, canvas.height / mh) * from.ref.z;
      if (mw * s < canvas.width) sx = 1;
      if (mh * s < canvas.height) sy = 1;
    }
    from.ref.fx = clamp(from.ref.fx + (sx * (e.clientX - from.x) * 2) / box.width, 0, 1);
    from.ref.fy = clamp(from.ref.fy + (sy * (e.clientY - from.y) * 2) / box.height, 0, 1);
  }
  moved = true;
  Object.assign(from, { x: e.clientX, y: e.clientY });
  render();
};
canvas.onpointerup = canvas.onpointercancel = (e) => {
  if (pointers.delete(e.pointerId) && !pointers.size && moved) commit(false);
};
let wheelTimer;
canvas.onwheel = (e) => {
  const ref = refUnder(e);
  if (!ref) return;
  e.preventDefault();
  ref.z = clamp(ref.z * (e.deltaY < 0 ? 1.05 : 0.95), 1, 4);
  render();
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => commit(false), 300);
};

// ---------- lecture ----------
// À appeler dans le geste de l'utilisateur, sinon iOS reste muet.
function audio() {
  if (!audioCtx) {
    audioCtx = new AudioContext();
    master = audioCtx.createGain();
    master.connect(audioCtx.destination);
    duck = audioCtx.createGain();
    duck.connect(master);
  }
  audioCtx.resume();
  return audioCtx;
}
function level(gain, target) {
  if (gain.target === target) return;
  gain.target = target;
  gain.gain.setTargetAtTime(target, audioCtx.currentTime, 0.08);
}
const needsAudio = () => !!music || (project.sound && project.slides.some((s) => s.photos.some((p) => p.v)));
function stopAudio() { audioNode?.stop(); audioNode = null; }
function startAudio(from) {
  stopAudio();
  if (!music?.buffer) return;
  const gain = audioCtx.createGain();
  const now = audioCtx.currentTime;
  const left = total() - from;
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(1, now + Math.min(0.5, left / 2));
  gain.gain.setValueAtTime(1, now + Math.max(0.5, left - 2));
  gain.gain.linearRampToValueAtTime(0, now + Math.max(0.6, left));
  audioNode = audioCtx.createBufferSource();
  audioNode.buffer = music.buffer;
  audioNode.loop = true;
  audioNode.connect(gain);
  gain.connect(duck);
  audioNode.start(0, from % music.buffer.duration);
  audioNode.origin = now - from;
}
let recorder = null, output = null, waiting = false, stalled = 0, frame = 0, job = 0;
let replaced = new Set();
function hold(on) {
  if (waiting === on) return;
  waiting = on;
  if (on) { audioCtx?.suspend(); if (recorder?.state === 'recording') recorder.pause(); }
  else { audioCtx?.resume(); if (recorder?.state === 'paused') recorder.resume(); }
}
function run(onEnd) {
  let last = performance.now();
  cancelAnimationFrame(frame);
  const tick = (now) => {
    if (!playing) return;
    const { slide, i } = at(time);
    const late = slide.photos.map(itemOf).filter((item) => !item.done || (item.video && item.node.seeking));
    stalled = late.length ? stalled || now : 0;
    // réseau coupé au milieu d'une vidéo : son image fixe prend le relais au lieu de tout bloquer
    if (stalled && now - stalled > 20000) for (const item of late) if (item.video && item.done) item.failed = true;
    hold(late.length > 0 || document.hidden);
    if (recording) {
      if (slide.photos.some((ref) => load(urlOf(ref), ref.v).failed)) replaced.add(i + 1);
      const message = `Enregistrement : reste ${clockText(total() - time)}. Gardez l’écran allumé et cette page au premier plan.`;
      if ($('status').textContent !== message) $('status').textContent = message;
    }
    if (!waiting) {
      let next = time + Math.min(0.25, (now - last) / 1000);
      // l'image suit l'horloge du son ; à l'écoute, on compte le retard du haut-parleur ou du casque
      if (audioNode && audioCtx.state === 'running') next += 0.1 * (audioCtx.currentTime - audioNode.origin - (recording ? 0 : audioCtx.outputLatency || 0) - next);
      time = Math.min(total(), Math.max(time, next));
    }
    last = now;
    render();
    if (time < total()) frame = requestAnimationFrame(tick);
    else { stop(); onEnd?.(); }
  };
  playing = true;
  stalled = 0;
  $('play').textContent = '❚❚';
  frame = requestAnimationFrame(tick);
}
function stop() {
  if (!playing) return;
  playing = false;
  waiting = false;
  $('play').textContent = '▶';
  stopAudio();
  render();
}
async function toggle() {
  if (recording || !project.slides.length) return;
  if (playing) return stop();
  if (time >= total() - 0.05) time = 0;
  if (needsAudio()) audio();
  if (music && !music.buffer) {
    $('status').textContent = 'Préparation de la musique…';
    await decodeMusic();
    $('status').textContent = '';
    if (playing || recording || view !== 'editor') return;
  }
  startAudio(time);
  run();
}

// ---------- export ----------
const locked = () => ['strip', 'tabs', 'inspector', 'transport', 'back', 'undo', 'redo'].map($);
function endExport(message) {
  job++;
  stop();
  recording = false;
  recorder = null;
  if (output) master.disconnect(output);
  output = null;
  audioCtx?.resume();
  for (const node of locked()) node.inert = false;
  $('export').textContent = 'Exporter';
  refresh();
  $('status').textContent = message;
}
async function exportVideo() {
  if (recording) {
    if (recorder && recorder.state !== 'inactive') { recorder.onstop = null; recorder.stop(); }
    return endExport('Export annulé.');
  }
  if (!project.slides.length) return;
  const type = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find((t) => window.MediaRecorder?.isTypeSupported(t));
  if (!type || !canvas.captureStream) return alert('Ce navigateur ne sait pas enregistrer de vidéo.');
  stop();
  if (needsAudio()) {
    output = audio().createMediaStreamDestination();
    master.connect(output);
  }
  const mine = ++job;
  recording = true;
  openTab(null);
  clearResult();
  $('export').textContent = 'Annuler';
  for (const node of locked()) node.inert = true;
  $('status').textContent = 'Préparation…';
  time = 0;
  replaced = new Set();
  // une vidéo abandonnée pendant l'aperçu a droit à un nouvel essai
  for (const [url, item] of cache) if (item.failed) { item.gain?.disconnect(); cache.delete(url); }
  playing = true;
  render();
  await Promise.all([decodeMusic(), ...around(0).map((r) => itemOf(r).ready), document.fonts.ready]);
  if (mine !== job) return;
  onBeat();

  try {
    const stream = canvas.captureStream(30);
    if (output) stream.addTrack(output.stream.getAudioTracks()[0]);
    const chunks = [];
    recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: quality() === 720 ? 6e6 : 12e6 });
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.onstop = () => {
      const blob = new Blob(chunks, { type });
      const name = `wrapped-${project.year}.${type.includes('mp4') ? 'mp4' : 'webm'}`;
      const completed = time >= total() - 0.01;
      endExport(completed ? `Vidéo prête (dossier Téléchargements ou Fichiers).${replaced.size ? ` Média illisible ou trop lent, remplacé si possible par une image : diapo ${[...replaced].join(', ')}.` : ''}` : 'Enregistrement interrompu : vidéo incomplète, relancez l’export.');
      URL.revokeObjectURL($('result').href);
      Object.assign($('result'), { href: URL.createObjectURL(blob), download: name, hidden: false });
      $('result').click(); // si le navigateur bloque, le bouton reste affiché
    };
    recorder.start(1000);
    startAudio(0);
    run(() => recorder.stop());
  } catch (error) {
    endExport(`Export impossible : ${error.message}`);
  }
}
document.addEventListener('visibilitychange', () => { stalled = 0; if (document.hidden) recording ? hold(true) : stop(); });

function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
function theme() {
  const dark = document.documentElement.classList.toggle('dark');
  localStorage.setItem('theme', dark ? 'dark' : 'light');
}

// ---------- commandes ----------
$('partners').onchange = (e) => {
  filters.partners = e.target.checked;
  if (data) facets();
  summary();
};
function paintChoice() {
  for (const b of document.querySelectorAll('[data-group] button')) b.classList.toggle('on', b.dataset.value === choice.format);
  store('wrapped-choice', JSON.stringify(choice));
}
for (const b of document.querySelectorAll('[data-group] button')) b.onclick = () => { choice.format = b.dataset.value; paintChoice(); };
paintChoice();
$('create').onclick = openPicker;
$('resume').onclick = () => showEditor(JSON.parse(localStorage.getItem(projectKey(data.year))));
$('pickBack').onclick = backToStart;
$('now').onclick = createVideo;
$('prev').onclick = () => { const keys = [...byMonth.keys()]; showMonth(keys[keys.indexOf(month) - 1]); };
$('next').onclick = () => { const keys = [...byMonth.keys()]; const next = keys[keys.indexOf(month) + 1]; next ? showMonth(next) : createVideo(); };
$('propose').onclick = () => setAllPicks(proposal(month));
// avec ★ ou ▶, seuls les médias affichés sont concernés
$('all').onclick = () => setAllPicks([...new Set([...picksOf(month), ...monthList.map((a) => a.id)])]);
$('none').onclick = () => { const ids = picksOf(month); for (const a of monthList) ids.delete(a.id); setAllPicks([...ids]); };
$('undoPick').onclick = () => undoPick();
for (const [id, key] of [['onlyFav', 'fav'], ['onlyVideo', 'video']]) $(id).onclick = () => { only[key] = !only[key]; $(id).classList.toggle('on', only[key]); fillDays(); };
$('days').onscroll = (e) => { const d = e.target; if (d.scrollTop + d.clientHeight > d.scrollHeight - 600 && shown < monthList.length) moreDays(); };
$('previewClose').onclick = () => $('preview').close();
$('preview').addEventListener('close', () => $('previewBox').replaceChildren());
$('back').onclick = backToStart;
$('play').onclick = toggle;
$('scrub').oninput = (e) => {
  stop();
  time = Number(e.target.value);
  const now = at(time);
  if (now && !multi && !sel.has(now.slide.id)) { sel = new Set([now.slide.id]); timeline(); inspector(); }
  render();
};
$('undo').onclick = () => travel(undoStack, redoStack);
$('redo').onclick = () => travel(redoStack, undoStack);
$('export').onclick = exportVideo;
$('add').onclick = () => {
  addSlide('photos');
};
for (const b of $('tabs').children) b.onclick = () => openTab(tab === b.dataset.tab ? null : b.dataset.tab);
for (const b of document.querySelectorAll('.theme')) b.onclick = theme;
new ResizeObserver(() => render()).observe($('screen'));

// ---------- musique ----------
// Gardée dans IndexedDB : elle est retrouvée à la prochaine visite.
const disk = (mode, use) => new Promise((resolve, reject) => {
  const open = indexedDB.open('wrapped', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('files');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const action = open.result.transaction('files', mode);
    const request = use(action.objectStore('files'));
    action.oncomplete = () => { open.result.close(); resolve(request.result); };
    action.onerror = action.onabort = () => { open.result.close(); reject(action.error); };
  };
});
function paintMusic(message) {
  $('musicName').textContent = message || music?.name || 'Aucune';
  $('noMusic').hidden = !music;
  if (view === 'editor' && !recording) inspector();
}
// Décodée seulement au montage : un morceau occupe environ 80 Mo une fois décodé.
function decodeMusic() {
  const mine = music;
  if (!mine) return Promise.resolve();
  mine.ready ??= new OfflineAudioContext(2, 1, 48000).decodeAudioData(mine.bytes.slice(0))
    .then((buffer) => { mine.buffer = buffer; }, () => { if (music === mine) { music = null; paintMusic('Fichier audio illisible'); } });
  return mine.ready;
}
function removeMusic() {
  stop();
  music = null;
  disk('readwrite', (files) => files.delete('music')).catch(() => {});
  paintMusic();
}
$('noMusic').onclick = removeMusic;
document.querySelector('.music').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  stop();
  const mine = music = { name: file.name, bytes: await file.arrayBuffer() };
  e.target.value = ''; // le même fichier peut être rechoisi
  paintMusic();
  await decodeMusic();
  if (music !== mine) return;
  rebeat();
  try { await disk('readwrite', (files) => files.put({ name: mine.name, bytes: mine.bytes }, 'music')); }
  catch { paintMusic(`${mine.name} (à rajouter à la prochaine visite : stockage refusé)`); }
};
disk('readonly', (files) => files.get('music')).then((saved) => { if (saved && !music) { music = saved; paintMusic(); if (view === 'editor') rebeat(); } }).catch(() => {});

$('load').onclick = () => $('projectFile').click();
$('projectFile').onchange = async (e) => {
  try {
    const next = JSON.parse(await e.target.files[0].text());
    if (next.v !== 2 || !Array.isArray(next.slides) || !/^\d+x\d+$/.test(next.format)) throw new Error('format inattendu');
    stop();
    if (data?.year !== next.year && !(await loadYear(next.year))) throw new Error(`année ${next.year} illisible`);
    Object.assign(filters, emptyFilters(), structuredClone(next.filters));
    facets();
    showEditor(next, localStorage.getItem(projectKey(next.year)));
  } catch (error) { alert(`Projet illisible : ${error.message}`); }
  e.target.value = '';
};

document.addEventListener('keydown', (e) => {
  if ($('editor').hidden || recording || $('picker').open || e.target.matches('input:not([type=range]), select')) return;
  const mod = e.ctrlKey || e.metaKey;
  const i = project.slides.indexOf(current());
  const k = e.key.toLowerCase();
  if (k === ' ') toggle();
  else if (mod && k === 'z') travel(e.shiftKey ? redoStack : undoStack, e.shiftKey ? undoStack : redoStack);
  else if (mod && k === 'y') travel(redoStack, undoStack);
  else if (mod && k === 'd') duplicate();
  else if (mod && k === 'a') { sel = new Set(project.slides.map((s) => s.id)); refresh(); }
  else if (k === 'delete' || k === 'backspace') remove();
  else if (e.altKey && k === 'arrowleft') shift(-1);
  else if (e.altKey && k === 'arrowright') shift(1);
  else if (k === 'arrowleft') select(i - 1);
  else if (k === 'arrowright') select(i + 1);
  else return;
  e.preventDefault();
});

// ---------- démarrage ----------
document.documentElement.classList.toggle('dark', localStorage.getItem('theme') !== 'light');
const today = new Date();
const lastFull = today.getMonth() < 2 ? today.getFullYear() - 1 : today.getFullYear();
$('years').replaceChildren(...Array.from({ length: 30 }, (_, i) => {
  const year = today.getFullYear() - i;
  return button(String(year), () => loadYear(year));
}));
document.fonts.load('700 20px GoogleSans');
// après un rechargement, l'historique repart de l'écran de départ
if (history.state?.depth) history.go(-history.state.depth);
else history.replaceState({ screen: 'start', from: null, depth: 0 }, '');
const last = stored('wrapped-last');
Object.assign(filters, last?.filters);
loadYear(last?.year || lastFull);
$('years').querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
