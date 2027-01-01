import { everyBeat, findBeats } from './beats.js';
import { applyFilters, autoSlides, cells, COLORS, drawFrame, filmDuration, fitDuration, isContained, mergeSlides, MONTHS, newSlide, photoRef, recaption, snapToBeats, suggest, usedIn, XFADE } from './slides.js';

const $ = (id) => document.getElementById(id);
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const coarse = matchMedia('(pointer: coarse)').matches;
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const icon = (name) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  node.setAttribute('class', 'i');
  node.setAttribute('aria-hidden', 'true');
  node.innerHTML = `<use href="#i-${name}"/>`;
  return node;
};
const SHORT = ['Janv.', 'Févr.', 'Mars', 'Avril', 'Mai', 'Juin', 'Juil.', 'Août', 'Sept.', 'Oct.', 'Nov.', 'Déc.'];
const secs = (s) => `${s.toFixed(1).replace('.', ',')} s`;
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
// redessine une zone sans perdre le focus du clavier
function keepFocus(box, redraw) {
  const all = () => [...box.querySelectorAll('button, input, select')];
  const i = all().indexOf(document.activeElement);
  redraw();
  if (i >= 0) all().at(Math.min(i, all().length - 1))?.focus({ preventScroll: true });
}
// Message posé sur l'aperçu. `brief` : il s'efface seul ; `action` : bouton à côté.
let sayTimer;
function say(text = '', { label, action, brief } = {}) {
  clearTimeout(sayTimer);
  if ($('status').textContent !== text) $('status').textContent = text;
  Object.assign($('statusAction'), { hidden: !action, textContent: label || '', onclick: action || null });
  if (brief) sayTimer = setTimeout(() => say(), 4000);
}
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
    setTimeout(() => { if (!item.done) finish(true); }, video && !recording ? 8000 : 20000);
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
    else if (!item.done) item.node.removeAttribute('src'); // libère le réseau pour l'image demandée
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
      if (next && item.done && !item.failed && item.at !== next.start && !node.seeking) node.currentTime = item.at = next.start;
    } else if (ref && (node.paused || item.ref !== ref)) { // deux diapos voisines peuvent partager un clip
      item.ref = ref;
      const target = ref.start + (now.local % Math.max(0.5, (node.duration || 60) - ref.start));
      if (Math.abs(node.currentTime - target) > 0.15) node.currentTime = target;
      item.at = null;
      // lecture refusée (économie d'énergie iOS) : sans le son, sinon l'image fixe prend le relais
      node.play().catch((e) => { if (e.name === 'NotAllowedError') node.muted ? item.failed = true : node.muted = true; });
    }
    const audible = !!(playing && ref?.sound && audioCtx && !item.failed);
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
// Le second toucher d'un double appui ne doit pas agir sur l'écran qui vient d'apparaître dessous.
let switched = false, lastClick = { timeStamp: -1e9 };
document.addEventListener('click', (e) => {
  const twice = switched && e.detail && e.timeStamp - lastClick.timeStamp < 350 && Math.hypot(e.clientX - lastClick.clientX, e.clientY - lastClick.clientY) < 40;
  if (twice) { e.stopPropagation(); e.preventDefault(); return; }
  switched = false;
  lastClick = e;
  if (!e.target.closest('#timeline')) firstTap = { timeStamp: -1e9 }; // un autre bouton entre deux : pas un double toucher
}, true);
function show(name) {
  for (const id of ['start', 'pick', 'editor']) $(id).hidden = id !== name;
  if (view === name) return;
  view = name;
  switched = true;
  $(name).querySelector('h1').focus({ preventScroll: true });
  const { screen, from, depth } = history.state;
  if (screen === name) return; // on arrive par le geste retour
  if (name === 'pick' && screen === 'editor' && from !== 'pick') history.replaceState({ screen: name, from: 'start', depth }, '');
  else if (from === name) history.back();
  else if (name === 'start') history.go(-depth);
  else history.pushState({ screen: name, from: screen, depth: depth + 1 }, '');
}
function openDialog(dialog) {
  switched = true;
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
    armStop();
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
const projectKey = (year, f = filters) => {
  const lists = Object.values({ ...emptyFilters(), ...f }).filter(Array.isArray).map((v) => [...v].sort());
  return `wrapped2-${year}-${JSON.stringify(lists.slice(3).some((v) => v.length) ? lists : lists.slice(0, 3))}${f.partners ? '+partenaires' : ''}`;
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
  const long = () => { cancel(); held = !!start; navigator.vibrate?.(30); toggle(true); };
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
  button.onclick = (e) => { if (!held) toggle(e.shiftKey); held = false; start = null; };
  paint();
  return button;
}
const filtered = () => applyFilters(data.assets, filters);

function facet(title, key, entries, faces) {
  if (!entries.length) return [];
  const box = el('div', { className: `chips facet${faces ? ' faces' : ''}` }, ...entries.map(([value, label, count]) => {
    const button = faces
      ? el('button', { title: plural(count, 'média') }, el('img', { src: `/media/person/${value}`, alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }), el('span', { textContent: label }))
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
    ? `${plural(shared, 'média')} de partenaires en ${data.year}.`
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
  $('count').textContent = !data ? '' : list.length ? `${plural(list.length - videos, 'photo')}, ${plural(videos, 'vidéo')}` : data.assets.some((a) => filters.partners || !a.p) ? 'Aucun média : retirez un filtre.' : `Aucun média en ${data.year}.`;
  const saved = data && localStorage.getItem(projectKey(data.year));
  if (data) store('wrapped-last', JSON.stringify({ year: data.year, filters }));
  $('create').disabled = !list.length;
  $('resume').hidden = !saved;
  // un seul bouton plein par écran
  $('resume').classList.toggle('primary', !!saved);
  $('create').className = `big ${saved ? 'outline' : 'primary'}`;
  savedFilms();
}
// Tous les montages de l'année : un changement de filtre ne les rend pas introuvables.
function savedFilms() {
  const keys = data ? Object.keys(localStorage).filter((k) => k.startsWith(`wrapped2-${data.year}-`)).sort() : [];
  $('saved').hidden = !keys.length;
  $('saved').querySelector('summary').textContent = `Montages de ${data?.year} (${keys.length})`;
  $('saved').querySelector('ul').replaceChildren(...keys.map((key) => {
    const film = stored(key);
    if (!film) return '';
    const without = [...(film.filters.noPeople || []).map((id) => data.people[id]), ...(film.filters.noPlaces || []), ...(film.filters.noCameras || [])].filter(Boolean);
    const name = [subtitle(film.filters), without.length && `sans ${without.join(', ')}`, film.filters.partners && 'partenaires inclus'].filter(Boolean).join(', ') || 'Toute l’année';
    return el('li', {},
      el('button', { onclick: () => { Object.assign(filters, emptyFilters(), structuredClone(film.filters)); facets(); showEditor(film); } },
        name, el('small', { textContent: `${plural(film.slides.length, 'diapo')}, ${clockText(film.slides.reduce((t, x) => t + x.dur, 0))}` })),
      el('button', { className: 'icon', title: 'Supprimer', ariaLabel: `Supprimer ${name}`, onclick: () => {
        if (!confirm(`Supprimer définitivement ce montage (${name}) ?`)) return;
        for (const k of [key, `picks-${key}`, `picks-${key}-month`]) localStorage.removeItem(k);
        if (project && projectKey(project.year, project.filters) === key) project = null;
        summary();
      } }, icon('delete')));
  }));
}
function subtitle(f = filters) {
  const short = (values) => (values.length > 3 ? [...values.slice(0, 3), '…'] : values).join(', ');
  return [
    f.people.length && `avec ${short(f.people.map((id) => data.people[id]).filter(Boolean))}`,
    f.places.length && short(f.places),
    f.cameras.length && short(f.cameras),
  ].filter(Boolean).join(' · ');
}

let request = null;
async function loadYear(year) {
  request?.abort();
  request = new AbortController();
  const previous = data;
  data = null;
  $('facets').replaceChildren();
  $('retry').hidden = true;
  summary();
  for (const b of $('years').children) { b.classList.toggle('on', Number(b.textContent) === year); b.setAttribute('aria-pressed', Number(b.textContent) === year); }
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
      $('loading').textContent = error.name === 'TypeError' ? 'Application injoignable : vérifiez que le conteneur tourne.' : error.message;
      $('retry').hidden = false;
      $('retry').onclick = () => loadYear(year);
    }
    return false;
  }
  $('loading').textContent = '';
  facets();
  summary();
  return true;
}

// avant le son réglé vidéo par vidéo, une seule case valait pour tout le film
function soundPerVideo(film) {
  if (film.sound) for (const s of film.slides) for (const p of s.photos) if (p.v) p.sound = true;
  delete film.sound;
  return film;
}
function showEditor(next, previous, fresh) {
  if (previous) previous = JSON.stringify(soundPerVideo(JSON.parse(previous)));
  project = soundPerVideo(next);
  snapshot = JSON.stringify(project);
  undoStack = previous ? [previous] : [];
  redoStack = [];
  used = usedIn(project.slides);
  save();
  sel = new Set(project.slides[0] ? [project.slides[0].id] : []);
  time = 0;
  show('editor');
  $('heading').textContent = project.year;
  openTab(null);
  clearResult();
  $('result').className = 'file primary';
  setMulti(false);
  rebeat(fresh ? 'new' : 'open');
}
function backToPhotos() {
  if (!data) return backToStart();
  Object.assign(filters, emptyFilters(), structuredClone(project.filters));
  openPicker();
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
const pickKey = (f = filters) => `picks-${projectKey(data.year, f)}`;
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
  const made = picksFrom(project.slides), saved = stored(pickKey(project.filters)) || {};
  for (const [m, ids] of Object.entries(made)) {
    saved[m] = saved[m] ? [...saved[m].filter((id) => !before.has(id) || used.has(id)), ...ids.filter((id) => !before.has(id) && !saved[m].includes(id))] : ids;
  }
  store(pickKey(project.filters), JSON.stringify(saved));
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
  lastPick = null;
  $('days').replaceChildren();
  $('days').scrollTop = 0;
  if (!localStorage.getItem('wrapped-tip')) $('days').append(el('p', { id: 'tip', className: 'hint', textContent: `${coarse ? 'Toucher : choisir. Appui long' : 'Cliquer : choisir. Maj + clic : toute une série. Clic droit'} : agrandir.` }));
  if (!monthList.length) $('days').append(el('div', { className: 'empty' }, `Aucun ${only.fav ? 'favori' : 'média'}${only.video ? ' vidéo' : ''} en ${MONTHS[month - 1].toLowerCase()}.`, button('Tout afficher', () => { only = { fav: false, video: false }; paintOnly(); fillDays(); })));
  fillScreen();
  paintPicks();
}
function paintOnly() {
  for (const [id, key] of [['onlyFav', 'fav'], ['onlyVideo', 'video']]) { $(id).classList.toggle('on', only[key]); $(id).setAttribute('aria-pressed', only[key]); }
}
function fillScreen() {
  const d = $('days');
  while (shown < monthList.length && d.scrollTop + d.clientHeight > d.scrollHeight - 600) moreDays();
}
// par paquets : un mois peut compter des milliers de médias
function moreDays() {
  const ids = picksOf(month);
  for (const a of monthList.slice(shown, shown + 120)) {
    const day = a.t.slice(0, 10);
    if ($('days').lastElementChild?.dataset.day !== day) {
      const label = new Date(`${day}T12:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric' });
      $('days').append(el('h2', { textContent: [label, a.city].filter(Boolean).join(', ') }), el('div', { className: 'day' }));
      $('days').lastElementChild.dataset.day = day;
    }
    $('days').lastElementChild.append(tile(a, ids.has(a.id)));
  }
  shown += 120;
}
function tile(a, on) {
  const node = el('button', { className: on ? 'tile on' : 'tile', ariaPressed: on }, el('img', { src: `/media/thumb/${a.id}`, alt: a.t.replace('T', ' '), loading: 'lazy' }));
  node.dataset.id = a.id;
  if (a.v) node.append(el('i', {}, icon('video'), clockText(a.dur)));
  let timer, held = false, start;
  const cancel = () => clearTimeout(timer);
  const long = () => { cancel(); held = !!start; navigator.vibrate?.(30); preview(a); };
  node.onpointerdown = (e) => { held = false; start = e; cancel(); if (e.button === 0) timer = setTimeout(long, 500); };
  node.onpointermove = (e) => { if (start && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 10) cancel(); };
  node.onpointerup = node.onpointercancel = node.onpointerleave = cancel;
  node.oncontextmenu = (e) => { e.preventDefault(); if (!held) long(); };
  node.onclick = (e) => {
    if (!held) e.shiftKey && lastPick ? pickRange(lastPick, a) : togglePick(a.id);
    held = false;
    start = null;
    lastPick = a;
  };
  return node;
}
let lastPick = null;
function togglePick(id) {
  store('wrapped-tip', '1');
  keepUndo(null);
  const ids = picksOf(month);
  ids.has(id) ? ids.delete(id) : ids.add(id);
  setPicks([...ids]);
}
function pickRange(from, to) {
  const [a, b] = [monthList.indexOf(from), monthList.indexOf(to)].sort((x, y) => x - y);
  setAllPicks([...new Set([...picksOf(month), ...monthList.slice(a, b + 1).map((x) => x.id)])]);
}
function preview(a) {
  const i = monthList.indexOf(a);
  const node = a.v
    ? el('video', { src: `/media/video/${a.id}`, controls: true, autoplay: true, muted: true, playsInline: true })
    : el('img', { src: `/media/preview/${a.id}`, alt: '' });
  $('previewBox').replaceChildren(node);
  const label = () => { $('previewPick').textContent = picksOf(month).has(a.id) ? 'Retirer' : 'Choisir'; };
  $('previewPick').onclick = () => { togglePick(a.id); label(); };
  for (const [id, other] of [['before', monthList[i - 1]], ['after', monthList[i + 1]]]) {
    $(id).disabled = !other;
    $(id).onclick = () => preview(other);
  }
  label();
  if (!$('preview').open) openDialog($('preview'));
}
function paintPicks() {
  const ids = picksOf(month);
  for (const node of $('days').querySelectorAll('.tile')) {
    node.classList.toggle('on', ids.has(node.dataset.id));
    node.setAttribute('aria-pressed', ids.has(node.dataset.id));
  }
  const keys = [...byMonth.keys()];
  keepFocus($('months'), () => $('months').replaceChildren(...keys.map((m) => {
    const own = picks[m] && new Set(picks[m]);
    const count = own ? byMonth.get(m).filter((a) => own.has(a.id)).length : null;
    return button(SHORT[m - 1], () => showMonth(m), { className: m === month ? 'on' : '', ariaPressed: m === month }, ...(count === null ? [] : [el('small', { textContent: count })]));
  })));
  $('months').querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  const all = chosenAssets();
  $('tally').textContent = `${plural(byMonth.get(month).filter((a) => ids.has(a.id)).length, 'choisi')} ce mois. Film : ${plural(all.length, 'média')}, environ ${clockText(filmDuration(all))}`;
  $('now').disabled = !all.length;
  const i = keys.indexOf(month);
  $('prev').disabled = i === 0;
  $('next').replaceChildren(...(i === keys.length - 1 ? ['Créer la vidéo'] : [MONTHS[keys[i + 1] - 1], icon('next')]));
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
  showEditor({ ...stored(projectKey(data.year)), v: 2, year: data.year, filters: structuredClone(filters), format: choice.format, beat: stored(projectKey(data.year))?.beat ?? (music ? 1 : 0), ...(!old?.length && music ? { track: trackOf() } : {}), slides }, previous, !old?.length);
}

// ---------- historique et sauvegarde ----------
function clearResult() {
  $('result').hidden = true;
  say();
}
// après une retouche, la vidéo déjà exportée reste accessible
function staleResult() {
  say();
  $('result').textContent = 'Vidéo d’avant vos retouches';
  $('result').classList.remove('primary');
}
function save() {
  const ok = store(projectKey(project.year, project.filters), snapshot);
  $('unsaved').textContent = ok ? '' : 'Stockage du navigateur plein : montage non enregistré. Supprimez un ancien montage à l’accueil, ou Film > Sauvegarder.';
  syncPicks();
  choice.format = project.format;
  paintChoice();
}
function commit(redrawInspector = true) {
  if (recording) return;
  stop();
  onBeat();
  const next = JSON.stringify(project);
  if (next !== snapshot) {
    staleResult();
    undoStack.push(snapshot);
    while (undoStack.length > 1 && (undoStack.length > 300 || undoStack.length * snapshot.length > 1e7)) undoStack.shift();
    redoStack = [];
    snapshot = next;
    save();
  }
  refresh(redrawInspector);
}
function travel(from, to) {
  if (!from.length || recording) return;
  stop();
  staleResult();
  to.push(snapshot);
  snapshot = from.pop();
  project = JSON.parse(snapshot);
  save();
  refresh();
}
const undo = () => travel(undoStack, redoStack);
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
  for (const id of ['earlier', 'later', 'copy', 'remove', 'select']) $(id).disabled = !project.slides.length;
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
  if (multi) sayMulti();
  else if ($('statusAction').textContent !== 'Recaler') say();
}
const selectAll = () => { sel = new Set(project.slides.map((s) => s.id)); refresh(); sayMulti(); };
const sayMulti = () => say(plural(sel.size, 'diapo'), { label: 'Tout sélectionner', action: selectAll });
function setMulti(on) {
  multi = on;
  if (!on && current()) sel = new Set([current().id]);
  $('select').classList.toggle('on', on);
  $('select').lastChild.textContent = on ? 'Terminer' : 'Sélection';
  refresh();
  on ? sayMulti() : say();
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
  const count = selected().length;
  if (!count || recording) return;
  const index = project.slides.indexOf(current());
  project.slides = project.slides.filter((s) => !sel.has(s.id));
  const next = project.slides[Math.min(index, project.slides.length - 1)];
  sel = new Set(next ? [next.id] : []);
  time = next ? startOf(project.slides.indexOf(next)) : 0;
  commit();
  if (multi) setMulti(false);
  say(count > 1 ? `${count} diapos supprimées` : 'Diapo supprimée', { label: 'Annuler', action: undo });
}
function addSlide(type) {
  const slide = newSlide(type, type === 'title' ? { title: 'Titre', dur: 3 } : {});
  const after = current() ? project.slides.indexOf(selected().at(-1)) + 1 : project.slides.length;
  project.slides.splice(after, 0, slide);
  sel = new Set([slide.id]);
  time = startOf(after);
  if (type === 'photos') { added = slide.id; refresh(); pickMedia(slide); } // enregistrée une fois le média choisi
  else { commit(); openTab('text'); }
}

// ---------- frise ----------
// Appui long au doigt : supprime la diapo (ou toute la sélection si elle en fait partie).
// Double toucher sur une diapo : changer son média. Le premier toucher redessine la frise,
// « dblclick » n'y arrive donc pas : on compare le temps et l'endroit.
let firstTap = { timeStamp: -1e9 };
function again(e) {
  const twice = !multi && !e.shiftKey && !e.ctrlKey && !e.metaKey && e.timeStamp - firstTap.timeStamp < 400 && Math.hypot(e.clientX - firstTap.clientX, e.clientY - firstTap.clientY) < 30;
  firstTap = twice ? { timeStamp: -1e9 } : e;
  return twice;
}
// mosaïque : on choisit l'ensemble ; sinon un toucher dans la grille remplace
function replaceCurrent(index) {
  const slide = current();
  if (slide) pickMedia(slide, index ?? (slide.photos.length > 1 ? null : 0));
}
let lifted = false; // le doigt qui se lève après un appui long ne sélectionne rien
function longPressDelete(li, slide) {
  let timer, start, held = [];
  const cancel = () => { clearTimeout(timer); for (const node of held) node.classList.remove('hold'); held = []; };
  li.onpointerdown = (e) => {
    cancel();
    lifted = false;
    if (e.pointerType === 'mouse' || recording) return;
    start = e;
    // ce qui rougit est ce qui sera supprimé
    const ids = new Set(sel.has(slide.id) ? sel : [slide.id]);
    held = [...$('timeline').children].filter((_, i) => ids.has(project.slides[i].id));
    for (const node of held) node.classList.add('hold');
    timer = setTimeout(() => {
      navigator.vibrate?.(30);
      lifted = true;
      for (const node of held) { node.style.width = 0; node.classList.add('gone'); }
      held = [];
      setTimeout(() => { if (view !== 'editor') return; sel = ids; remove(); }, 200);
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
    li.ariaLabel = `Diapo ${i + 1}, ${secs(slide.dur)} ${slide.title}`;
    li.ariaCurrent = sel.has(slide.id);
    if (grid) ticks(li, start, grid);
    start += slide.dur;
    li.style.backgroundColor = slide.color;
    if (slide.photos[0]) {
      li.dataset.thumb = slide.photos[0].id;
      seen.has(li.dataset.thumb) ? thumb(li) : thumbs.observe(li);
    }
    const label = el('span', {}, ...(slide.lock ? [icon('lock')] : []), ...(slide.photos.some((p) => p.sound) ? [icon('sound')] : []), `${secs(slide.dur)} ${slide.title}`);
    const handle = el('em');
    li.append(label, handle);
    li.onclick = (e) => { if (!lifted) again(e) ? replaceCurrent() : select(i, e); lifted = false; };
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
        label.textContent = secs(slide.dur);
      };
      handle.onpointerup = handle.onpointercancel = () => commit();
    };
    return li;
  }));
  list.querySelector('.sel')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---------- panneau de réglages ----------
const wide = matchMedia('(min-width: 720px) and (min-height: 600px)');
let tab = null;
function openTab(name) {
  if (wide.matches) name ||= tab || 'media'; // grand écran : panneau toujours ouvert
  tab = name;
  $('inspector').classList.toggle('open', !!name);
  $('inspector').dataset.show = name || '';
  for (const b of $('tabs').children) b.setAttribute('aria-expanded', b.dataset.tab === name);
}
wide.onchange = () => openTab(tab);
const button = (textContent, onclick, extra = {}, ...children) => el('button', { textContent, onclick, ...extra }, ...children);
const actions = (...nodes) => el('div', { className: 'chips actions' }, ...nodes);
const group = (name, ...nodes) => {
  const box = el('div', {}, ...nodes);
  box.dataset.tab = name;
  return box;
};
function field(label, input, apply) {
  // "input" met à jour l'aperçu en direct, "change" crée le point d'annulation
  input.oninput = () => { for (const s of selected()) apply(s, input); render(); };
  input.onchange = () => { for (const s of selected()) apply(s, input); commit(false); };
  return el('label', {}, label, input);
}
// réglage du film entier : appliqué une fois, même sans diapo
function setting(label, input, apply) {
  input.onchange = () => { apply(input); commit(); };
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
// project.track : morceau du calage. Avec un autre morceau, les durées réglées ne bougent pas.
const trackOf = () => `${music.name}|${music.bytes.byteLength}`;
function rhythm() {
  if (!project?.beat || !music?.buffer || project.track !== trackOf()) return null;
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
// 'new' : montage tout juste créé ; 'open' : rouvert ; 'change' : morceau ou rythme choisi dans l'éditeur (annulable).
async function rebeat(why) {
  const ready = () => project?.beat && music && view === 'editor' && !recording;
  if (!ready()) return;
  const same = project.track === trackOf();
  if (why === 'open' && project.track && !same) {
    return say(`Ce montage est calé sur « ${project.track.split('|')[0]} ».`, { label: 'Recaler', action: () => rebeat('change') });
  }
  const key = projectKey(project.year, project.filters);
  say('Recherche du rythme…');
  await decodeMusic();
  await new Promise((resolve) => setTimeout(resolve, 50)); // laisse le message s'afficher
  if (!project || projectKey(project.year, project.filters) !== key) return; // un autre montage est ouvert
  if (!ready()) return recording || say(music ? '' : 'Fichier audio illisible.');
  stop();
  const adopt = why === 'open' && !project.track; // montage d'avant ce lien : gardé tel quel
  project.track = trackOf();
  const found = rhythm();
  if (!found) project.beat = 0;
  if (why === 'change') commit();
  else {
    if (!adopt) onBeat();
    snapshot = JSON.stringify(project);
    save();
    refresh();
  }
  if (adopt) return say();
  say(found ? `Diapos calées sur ${music.rhythm.bpm} BPM.` : 'Aucun rythme net dans ce morceau : durées libres.', { brief: true });
}
function setBeat(n) {
  stop();
  project.beat = n;
  n ? rebeat('change') : commit();
}

function setTotal(target) {
  fitDuration(project.slides, target, longest());
  const least = total();
  commit();
  say(least > target + 0.5
    ? `Minimum ${clockText(Math.ceil(total()))} avec ${project.slides.length} diapos (1 s chacune) : supprimez-en pour raccourcir.`
    : rhythm() && total() > target + 2 * rhythm().step
      ? `Minimum ${clockText(total())} à ce rythme : choisissez plus de battements ou supprimez des diapos.`
      : '');
}

const inspector = () => keepFocus($('inspector'), drawInspector);
function drawInspector() {
  const slide = current();
  const box = $('inspector');
  const scroll = box.scrollTop;
  const bpm = !music ? ' (ajoutez une musique)' : music.rhythm ? ` (${music.rhythm.bpm} BPM)` : '';
  const film = group('film',
    el('h2', { textContent: 'Musique' }),
    actions(button(music ? music.name : 'Ajouter une musique', chooseMusic), ...(music ? [button('Retirer', removeMusic, { ariaLabel: 'Retirer la musique' })] : [])),
    el('label', {}, `Caler sur le rythme${bpm}`,
      Object.assign(dropdown(String((music && project.beat) || 0), [['0', 'Non, durées libres'], ['1', 'Chaque battement'], ['2', 'Un battement sur 2'], ['4', 'Un battement sur 4']]), { disabled: !music, onchange: (e) => setBeat(Number(e.target.value)) })),
    ...(music && project.beat && project.track && project.track !== trackOf() ? [actions(button('Recaler sur ce morceau', () => rebeat('change')))] : []),
    el('h2', { textContent: `Durée totale : ${clockText(total())}` }),
    actions(...[30, 60, 90, 180].map((s) => button(s < 60 ? `${s} s` : clockText(s), () => setTotal(s)))),
    el('label', {}, 'Autre durée (secondes)', el('input', { type: 'number', inputMode: 'numeric', min: 3, value: Math.round(total()), onchange: (e) => setTotal(Number(e.target.value)) })),
    el('h2', { textContent: 'Image' }),
    setting('Format', dropdown(project.format, [['1080x1920', '9:16 vertical'], ['1920x1080', '16:9 paysage'], ['1080x1080', '1:1 carré']]), (i) => { project.format = i.value; }),
    setting('Qualité', dropdown(String(quality()), [['720', '720p (conseillé sur téléphone)'], ['1080', '1080p']]), (i) => { store('wrapped-quality', i.value); }),
    el('h2', { textContent: 'Montage' }),
    actions(
      button('Ajouter une carte titre', () => addSlide('title')),
      button('Sauvegarder', () => download(new Blob([snapshot], { type: 'application/json' }), `wrapped-${project.year}.json`)),
      button('Importer', () => $('projectFile').click())));
  if (!slide) return box.replaceChildren(film);
  const many = sel.size > 1;
  const title = slide.type === 'title';

  const mediaBox = group('media', ...(many ? [el('p', { className: 'hint', textContent: `${sel.size} diapos sélectionnées : gardez-en une seule pour changer ses médias.` }), soundBox(selected().flatMap((s) => s.photos))] : [
    el('div', { className: 'media' }, ...slide.photos.map((ref, i) => el('figure', {},
      el('button', { className: 'swap', title: 'Remplacer', ariaLabel: `Remplacer le média ${i + 1}`, onclick: () => pickMedia(slide, i) }, el('img', { src: `/media/thumb/${ref.id}`, alt: '' })),
      ...(title || slide.photos.length > 1 ? [button('', () => { slide.photos.splice(i, 1); commit(); }, { className: 'drop', title: 'Retirer', ariaLabel: `Retirer le média ${i + 1}` }, icon('close'))] : [])))),
    slide.photos.length ? el('p', { className: 'hint', textContent: `${coarse ? 'Toucher la vignette, ou deux fois la diapo,' : 'Cliquer sur la vignette, ou deux fois sur la diapo,'} pour remplacer le média. Sur l’aperçu : glisser pour recadrer, ${coarse ? 'pincer' : 'molette'} pour zoomer.` }) : '',
    ...slide.photos.filter((ref) => ref.v).flatMap((ref) => [soundBox([ref]), extract(slide, ref)]),
    actions(button(title ? (slide.photos.length ? '' : 'Choisir un fond…') : slide.photos.length ? 'Mosaïque…' : 'Choisir…', () => pickMedia(slide, title ? 0 : null), { hidden: title && !!slide.photos.length })),
  ]),
  field('Cadrage', dropdown(slide.fit, [['auto', 'Automatique'], ['cover', 'Remplir l’écran'], ['contain', 'Image entière']]), (s, i) => { s.fit = i.value; }));

  const names = many ? [] : title ? [['title', 'Titre'], ['sub', 'Sous-titre'], ['kicker', 'Surtitre']] : [['title', 'Légende'], ['sub', 'Deuxième ligne']];
  const textBox = group('text', ...names.map(([k, label]) => field(label, el('input', { value: slide[k], id: `in-${k}`, autocomplete: 'off' }), (s, i) => { if (s[k] !== i.value) delete s.auto; s[k] = i.value; })),
    ...(many ? [el('p', { className: 'hint', textContent: 'Gardez une seule diapo sélectionnée pour modifier son texte.' })] : []));

  const unit = rhythm()?.step || 0.5; // un battement, ou une demi-seconde
  const step = (sign) => () => { for (const s of selected()) s.dur = Math.max(0.5, +(s.dur + sign * unit).toFixed(2)); commit(); };
  const slideBox = group('slide',
    el('h2', { textContent: many ? `Durée (${sel.size} diapos)` : 'Durée' }),
    actions(button('−', step(-1), { ariaLabel: 'Raccourcir' }), el('b', { textContent: secs(slide.dur) }), button('+', step(1), { ariaLabel: 'Allonger' })),
    field('Verrouiller cette durée ', el('input', { type: 'checkbox', checked: slide.lock }), (s, i) => { s.lock = i.checked; }),
    field('Transition avec la précédente', dropdown(slide.trans, [['fade', 'Fondu enchaîné'], ['black', 'Fondu au noir'], ['none', 'Coupe franche']]), (s, i) => { s.trans = i.value; }),
    actions(button('Cette transition partout', () => { for (const s of project.slides) s.trans = slide.trans; commit(); say('Transition appliquée à tout le film.', { brief: true }); })),
    el('h2', { textContent: 'Fond' }),
    actions(...COLORS.map((c, i) => {
      const name = ['noir', 'blanc', 'indigo', 'rouge', 'rose', 'jaune', 'bleu', 'vert'][i];
      const b = button('', () => { for (const s of selected()) s.color = c; commit(); }, { className: 'swatch', title: `Fond ${name}`, ariaLabel: `Fond ${name}`, ariaPressed: slide.color === c });
      b.style.background = c;
      b.style.borderColor = slide.color === c ? 'var(--primary)' : 'var(--line)';
      return b;
    })));

  box.replaceChildren(mediaBox, textBox, slideBox, film);
  box.scrollTop = scroll;
}
// Son gardé ou non, pour une vidéo ou pour toutes celles de la sélection.
function soundBox(refs) {
  const videos = refs.filter((ref) => ref.v);
  if (!videos.length) return '';
  const on = videos.filter((ref) => ref.sound).length;
  const input = el('input', { type: 'checkbox', checked: on === videos.length, indeterminate: on > 0 && on < videos.length });
  input.onchange = () => { for (const ref of videos) ref.sound = input.checked; commit(); };
  return el('label', {}, `${videos.length > 1 ? `Garder le son des ${videos.length} vidéos` : 'Garder le son de la vidéo'} (musique baissée)`, input);
}
// Début de l'extrait gardé dans une vidéo ; la fin est donnée par la durée de la diapo.
function extract(slide, ref) {
  const clip = data?.assets.find((a) => a.id === ref.id)?.dur || 0;
  const most = Math.max(0, clip - slide.dur);
  if (most < 0.1) return '';
  const input = el('input', { type: 'range', min: 0, max: most, step: 0.1, value: ref.start });
  const text = el('span');
  const paint = () => { text.textContent = `Début de l’extrait : ${clockText(ref.start)} sur ${clockText(clip)}`; input.setAttribute('aria-valuetext', `${Number(ref.start).toFixed(1)} secondes`); };
  input.oninput = () => { stop(); ref.start = Number(input.value); time = startOf(project.slides.indexOf(slide)); paint(); render(); };
  input.onchange = () => commit(false);
  paint();
  return el('label', {}, text, input);
}
const pool = (all) => (all ? data.assets.filter((a) => project.filters.partners || !a.p) : applyFilters(data.assets, project.filters));

// ---------- sélecteur de médias ----------
// swap : position du média à remplacer en un toucher ; null : mosaïque, plusieurs médias à valider.
let added = null, picking = null, swap = null, chosen = [], page = 0, list = [];
function pickMedia(slide, index = null) {
  if (!data) return;
  picking = slide;
  chosen = slide.photos.map((p) => ({ ...p }));
  swap = index ?? (slide.photos.length ? null : 0);
  const old = data.assets.find((a) => a.id === slide.photos[index ?? 0]?.id);
  $('fMonth').value = old ? monthOf(old) : '';
  $('ok').hidden = swap !== null;
  openDialog($('picker'));
  showGrid(true);
}
// Un toucher remplace : durée, transition et texte retouché restent, la légende automatique suit le nouveau média.
function replaceMedia(a) {
  const ref = photoRef(a);
  if (a.v) {
    ref.start = clamp(ref.start, 0, Math.max(0, a.dur - picking.dur));
    picking.dur = Math.max(0.5, Math.min(picking.dur, a.dur || picking.dur));
  }
  if (a.v && picking.photos[swap]?.sound) ref.sound = true;
  picking.photos[swap] = ref;
  project.slides = recaption(project.slides, new Map(data.assets.map((x) => [x.id, x])));
  added = null;
  $('picker').close();
  commit();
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
    if (a.v) tile.append(el('i', {}, icon('video'), clockText(a.dur)));
    tile.dataset.id = a.id;
    tile.onclick = () => {
      if (swap !== null) return replaceMedia(a);
      const i = chosen.findIndex((c) => c.id === a.id);
      i < 0 ? chosen.push(photoRef(a)) : chosen.splice(i, 1);
      marks();
    };
    return tile;
  }));
  page++;
  if (!list.length) $('grid').append(el('p', { className: 'hint', textContent: 'Aucun média avec ces critères.' }));
  const g = $('grid');
  if (page * 120 < list.length && g.scrollHeight <= g.clientHeight + 400) return showGrid(false);
  marks();
}
function marks() {
  for (const tile of $('grid').children) {
    const i = chosen.findIndex((c) => c.id === tile.dataset.id);
    tile.classList.toggle('on', i >= 0);
    tile.ariaPressed = i >= 0;
    tile.querySelector('b')?.remove();
    if (i >= 0 && swap === null) tile.append(el('b', { textContent: i + 1 }));
  }
  $('picked').textContent = swap !== null ? 'Touchez le média voulu.' : plural(chosen.length, 'choisi');
}
$('fMonth').replaceChildren(el('option', { value: '', textContent: 'Tous les mois' }), ...MONTHS.map((m, i) => el('option', { value: String(i + 1).padStart(2, '0'), textContent: m })));
$('grid').onscroll = (e) => { const g = e.target; if (g.scrollTop + g.clientHeight > g.scrollHeight - 400 && page * 120 < list.length) showGrid(false); };
for (const id of ['fMonth', 'fFav', 'fVideo', 'fAll']) $(id).onchange = () => showGrid(true);
$('cancel').onclick = () => $('picker').close();
$('ok').onclick = () => { added = null; picking.photos = chosen; $('picker').close(); commit(); };
$('picker').addEventListener('close', () => {
  if (added && !picking.photos.length) { project.slides = project.slides.filter((s) => s.id !== added); refresh(); }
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
  if (!slide?.photos.length || recording || document.fullscreenElement) return null;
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
canvas.ondblclick = (e) => {
  const ref = refUnder(e), slide = at(time)?.slide;
  if (!ref) return;
  sel = new Set([slide.id]);
  refresh();
  replaceCurrent(slide.photos.indexOf(ref));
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
const needsAudio = () => !!music || project.slides.some((s) => s.photos.some((p) => p.sound));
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
      if ($('status').textContent !== message) say(message);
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
  paintPlay();
  frame = requestAnimationFrame(tick);
}
function stop() {
  if (!playing) return;
  playing = false;
  waiting = false;
  paintPlay();
  stopAudio();
  render();
}
function paintPlay() {
  $('play').replaceChildren(icon(playing ? 'pause' : 'play'));
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Lecture');
}
async function toggle() {
  if (recording || !project.slides.length) return;
  if (playing) return stop();
  if (time >= total() - 0.05) time = 0;
  if (needsAudio()) audio();
  if (music && !music.buffer) {
    say('Préparation de la musique…');
    await decodeMusic();
    say();
    if (playing || recording || view !== 'editor') return;
  }
  startAudio(time);
  run();
}

// ---------- export ----------
const locked = () => ['strip', 'actions', 'tabs', 'inspector', 'transport', 'back', 'undo', 'redo'].map($);
function endExport(message) {
  job++;
  stop();
  recording = false;
  recorder = null;
  if (output) master.disconnect(output);
  output = null;
  audioCtx?.resume();
  for (const node of locked()) node.inert = false;
  clearInterval(pulse);
  disarm();
  $('export').textContent = 'Exporter';
  refresh();
  $('status').setAttribute('aria-live', 'polite');
  say(message);
}
// Arrêt en deux appuis : un enregistrement de plusieurs minutes ne se perd pas d'un doigt qui glisse.
let armed = 0, pulse = 0;
function armStop() {
  $('export').textContent = 'Confirmer l’arrêt';
  clearTimeout(armed);
  armed = setTimeout(disarm, 6000);
}
function disarm() {
  clearTimeout(armed);
  armed = 0;
  if (recording) $('export').textContent = 'Arrêter';
}
async function exportVideo() {
  if (recording) {
    if (!armed) return armStop();
    if (recorder && recorder.state !== 'inactive') { recorder.onstop = null; recorder.stop(); }
    return endExport('Export arrêté.');
  }
  if (!project.slides.length) return;
  const type = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find((t) => window.MediaRecorder?.isTypeSupported(t));
  if (!type || !canvas.captureStream) return alert('Ce navigateur ne sait pas enregistrer de vidéo.');
  clearTimeout(wheelTimer);
  commit(false); // un recadrage à la molette encore en attente
  if (needsAudio()) {
    output = audio().createMediaStreamDestination();
    master.connect(output);
  }
  const mine = ++job;
  recording = true;
  openTab(null);
  say(); // la vidéo précédente reste accessible jusqu'à la fin de celle-ci
  disarm();
  $('status').setAttribute('aria-live', 'off'); // le décompte ne doit pas être lu chaque seconde
  // signale l'export au serveur : une mise à jour lancée ailleurs attendra
  const beat = () => fetch('/api/version?busy').catch(() => {});
  beat();
  pulse = setInterval(beat, 20000);
  for (const node of locked()) node.inert = true;
  say('Préparation…');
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
      Object.assign($('result'), { href: URL.createObjectURL(blob), download: name, hidden: false, textContent: 'Télécharger la vidéo', className: 'file primary' });
      $('result').click(); // si le navigateur bloque, le bouton reste affiché
    };
    recorder.start(1000);
    startAudio(0);
    // page masquée pendant la préparation : l'enregistrement attend son retour
    waiting = false;
    if (document.hidden) hold(true);
    else audioCtx?.resume();
    run(() => recorder.stop());
  } catch (error) {
    endExport(`Export impossible : ${error.message}`);
  }
}
document.addEventListener('visibilitychange', () => { stalled = 0; if (document.hidden) recording ? hold(true) : stop(); });
// un texte en cours de saisie est gardé si la page est quittée
document.addEventListener('visibilitychange', () => { if (document.hidden && view === 'editor' && project && !added) commit(false); });

function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
function theme() {
  const dark = document.documentElement.classList.toggle('dark');
  store('theme', dark ? 'dark' : 'light');
  paintTheme();
}
function paintTheme() {
  document.querySelector('meta[name=theme-color]').content = document.documentElement.classList.contains('dark') ? '#0a0a0a' : '#ffffff';
}

// ---------- commandes ----------
$('partners').onchange = (e) => {
  filters.partners = e.target.checked;
  if (data) facets();
  summary();
};
function paintChoice() {
  for (const b of document.querySelectorAll('[data-group] button')) { b.classList.toggle('on', b.dataset.value === choice.format); b.setAttribute('aria-pressed', b.dataset.value === choice.format); }
  store('wrapped-choice', JSON.stringify(choice));
}
for (const b of document.querySelectorAll('[data-group] button')) b.onclick = () => { choice.format = b.dataset.value; paintChoice(); };
paintChoice();
$('create').onclick = openPicker;
$('resume').onclick = () => showEditor(stored(projectKey(data.year)));
$('pickBack').onclick = backToStart;
$('now').onclick = createVideo;
$('prev').onclick = () => { const keys = [...byMonth.keys()]; showMonth(keys[keys.indexOf(month) - 1]); };
$('next').onclick = () => { const keys = [...byMonth.keys()]; const next = keys[keys.indexOf(month) + 1]; next ? showMonth(next) : createVideo(); };
$('propose').onclick = () => setAllPicks(proposal(month));
// avec ★ ou ▶, seuls les médias affichés sont concernés
$('all').onclick = () => setAllPicks([...new Set([...picksOf(month), ...monthList.map((a) => a.id)])]);
$('none').onclick = () => { const ids = picksOf(month); for (const a of monthList) ids.delete(a.id); setAllPicks([...ids]); };
$('undoPick').onclick = () => undoPick();
for (const [id, key] of [['onlyFav', 'fav'], ['onlyVideo', 'video']]) $(id).onclick = () => { only[key] = !only[key]; paintOnly(); fillDays(); };
$('days').onscroll = fillScreen;
window.onresize = () => { if (view === 'pick') fillScreen(); };
$('previewClose').onclick = () => $('preview').close();
$('preview').addEventListener('close', () => $('previewBox').replaceChildren());
$('back').onclick = backToPhotos;
$('play').onclick = toggle;
$('scrub').oninput = (e) => {
  stop();
  time = Number(e.target.value);
  const now = at(time);
  if (now && !multi && !sel.has(now.slide.id)) {
    sel = new Set([now.slide.id]);
    [...$('timeline').children].forEach((li, i) => { li.classList.toggle('sel', i === now.i); li.ariaCurrent = i === now.i; });
    $('timeline').children[now.i].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  render();
};
$('scrub').onchange = () => inspector();
$('undo').onclick = undo;
$('redo').onclick = () => travel(redoStack, undoStack);
$('export').onclick = exportVideo;
$('add').onclick = () => addSlide('photos');
$('earlier').onclick = () => shift(-1);
$('later').onclick = () => shift(1);
$('copy').onclick = duplicate;
$('remove').onclick = remove;
$('select').onclick = () => setMulti(!multi);
// plein écran : aperçu seul, toucher l'image lance ou arrête la lecture, le geste retour en sort
const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : $('stage').requestFullscreen({ navigationUI: 'hide' }).catch(() => {}));
$('full').hidden = !document.fullscreenEnabled;
$('full').onclick = fullscreen;
$('screen').onclick = (e) => { if (document.fullscreenElement && e.target.id !== 'statusAction') toggle(); };
document.addEventListener('fullscreenchange', () => { $('full').replaceChildren(icon(document.fullscreenElement ? 'close' : 'fullscreen')); render(); });
// la molette fait défiler les rangées horizontales
document.addEventListener('wheel', (e) => {
  const row = e.target.closest?.('.row, .faces, #timeline');
  if (!row || e.deltaX || e.ctrlKey) return;
  const before = row.scrollLeft;
  row.scrollLeft += e.deltaY;
  if (row.scrollLeft !== before) e.preventDefault();
}, { passive: false });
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
const chooseMusic = () => document.querySelector('.music').click();
$('pickMusic').onclick = chooseMusic;
document.querySelector('.music').onchange = (e) => {
  useMusic(e.target.files[0]);
  e.target.value = ''; // le même fichier peut être rechoisi
};
// un fichier déposé n'importe où sert de musique, au lieu d'être ouvert par le navigateur
for (const type of ['dragover', 'drop']) document.addEventListener(type, (e) => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  if (type === 'drop' && !recording) useMusic([...e.dataTransfer.files].find((f) => f.type.startsWith('audio/')));
});
async function useMusic(file) {
  if (!file) return;
  const why = view === 'editor' ? 'change' : 'open'; // choisi à l'accueil : un montage repris n'est pas recalé d'office
  stop();
  const mine = music = { name: file.name, bytes: await file.arrayBuffer() };
  paintMusic();
  await decodeMusic();
  if (music !== mine) return;
  rebeat(why);
  try { await disk('readwrite', (files) => files.put({ name: mine.name, bytes: mine.bytes }, 'music')); }
  catch { paintMusic(`${mine.name} (à rajouter à la prochaine visite : stockage refusé)`); }
}
disk('readonly', (files) => files.get('music')).then((saved) => { if (saved && !music) { music = saved; paintMusic(); if (view === 'editor') rebeat('open'); } }).catch(() => {});

$('load').onclick = () => $('projectFile').click();
$('projectFile').onchange = async (e) => {
  try {
    const next = JSON.parse(await e.target.files[0].text());
    if (next.v !== 2 || !Array.isArray(next.slides) || !/^\d+x\d+$/.test(next.format)) throw new Error('format inattendu');
    stop();
    if (data?.year !== next.year && !(await loadYear(next.year))) throw new Error(`année ${next.year} illisible`);
    Object.assign(filters, emptyFilters(), structuredClone(next.filters));
    facets();
    next.filters = { ...emptyFilters(), ...next.filters };
    store(pickKey(next.filters), JSON.stringify(picksFrom(next.slides)));
    showEditor(next, localStorage.getItem(projectKey(next.year, next.filters)));
  } catch (error) { alert(`Projet illisible : ${error.message}`); }
  e.target.value = '';
};

// un bouton qui disparaît ou se désactive rend le focus au titre de l'écran, pas au néant
document.addEventListener('click', (e) => {
  if (e.target.closest('button')) setTimeout(() => { if (document.activeElement === document.body) $(view).querySelector('h1').focus({ preventScroll: true }); }, 50);
});
document.addEventListener('keydown', (e) => {
  if (recording || e.target.matches('input:not([type=range], [type=checkbox]), select')) return;
  const arrow = { ArrowLeft: 'before', ArrowRight: 'after' }[e.key];
  if ($('preview').open && arrow && !e.target.matches('video')) return $(arrow).click();
  if (document.querySelector('dialog[open]')) return;
  if (view === 'pick' && undoPick && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); return undoPick(); }
  if (view !== 'editor' || (e.key === ' ' && e.target.matches('button, a, input')) || (arrow && e.target.matches('[type=range]'))) return;
  const mod = e.ctrlKey || e.metaKey;
  const i = project.slides.indexOf(current());
  const k = e.key.toLowerCase();
  if (k === ' ') toggle();
  else if (mod && k === 'z') e.shiftKey ? travel(redoStack, undoStack) : undo();
  else if (mod && k === 'y') travel(redoStack, undoStack);
  else if (mod && k === 'd') duplicate();
  else if (mod && k === 'a') selectAll();
  else if (k === 'f' && !mod && document.fullscreenEnabled) fullscreen();
  else if (k === 'delete' || k === 'backspace') remove();
  else if (e.altKey && k === 'arrowleft') shift(-1);
  else if (e.altKey && k === 'arrowright') shift(1);
  else if (k === 'arrowleft') select(i - 1);
  else if (k === 'arrowright') select(i + 1);
  else return;
  e.preventDefault();
});

// ---------- démarrage ----------
if (!coarse) $('gestures').innerHTML = '<b>Cliquer</b> : inclure. <b>Clic droit</b> : exclure.';
document.documentElement.classList.toggle('dark', localStorage.getItem('theme') !== 'light');
paintTheme();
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

// ---------- mise à jour ----------
// Le serveur s'arrête, Docker le relance et il retélécharge la dernière version.
const version = async () => (await fetch('/api/version', { cache: 'no-store' })).json();
version().then((now) => {
  $('version').textContent = now.sha ? `Version du ${new Date(`${now.date}T12:00`).toLocaleDateString('fr-FR')} (${now.sha})` : '';
  $('news').hidden = !now.notes.length;
  $('notes').replaceChildren(...now.notes.map((textContent) => el('li', { textContent })));
  $('news').onclick = () => openDialog($('update'));
  $('updateLater').onclick = () => $('update').close();
  $('updateNow').onclick = async () => {
    const tell = (text) => { $('update').querySelector('.hint').textContent = text; };
    $('updateNow').disabled = true;
    tell('Vérification de la nouvelle version…');
    try {
      const answer = await fetch('/api/update', { method: 'POST', headers: { 'X-Wrapped': '1' } });
      if (!answer.ok) throw new Error((await answer.json()).error);
      tell('Redémarrage en cours, gardez cette page ouverte…');
      for (let i = 0; i < 60; i++) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const next = await version().catch(() => null);
        if (!next || next.boot === now.boot) continue;
        if (next.sha !== now.sha) return location.reload();
        throw new Error('L’ancienne version a été conservée. Réessayez plus tard.');
      }
      throw new Error('L’application ne répond pas : redémarrez le conteneur dans Container Manager.');
    } catch (error) {
      tell(error.message);
      $('updateNow').disabled = false;
    }
  };
}).catch(() => {});
