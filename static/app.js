import { applyFilters, autoSlides, cells, COLORS, drawFrame, filmDuration, fitDuration, isContained, mergeSlides, MONTHS, newSlide, photoRef, suggest } from './slides.js';

const $ = (id) => document.getElementById(id);
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const coarse = matchMedia('(pointer: coarse)').matches;
const app = window.Android; // présent uniquement dans l'APK
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clockText = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

let data = null;
const emptyFilters = () => ({ people: [], places: [], cameras: [], noPeople: [], noPlaces: [], noCameras: [], partners: false });
const filters = emptyFilters();
const choice = { format: '1080x1920', ...JSON.parse(localStorage.getItem('wrapped-choice') || '{}') };
let project = null;
let sel = new Set(), multi = false;
let time = 0, playing = false, recording = false;
let music = null, audioCtx = null, audioNode = null;
let undoStack = [], redoStack = [], snapshot = '';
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
    setTimeout(() => { if (!item.done) finish(video); }, video ? 8000 : 20000);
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
const around = (i) => project.slides.slice(Math.max(0, i - 1), i + 3).flatMap((s) => s.photos);
function trim(i) {
  const keep = new Set(around(i).flatMap((r) => [urlOf(r), `/media/preview/${r.id}`]));
  for (const [url, item] of cache) {
    if (keep.has(url) || (!item.video && cache.size <= 16)) continue;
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
  for (const item of cache.values()) {
    if (!item.video) continue;
    const ref = now.slide.photos.find((p) => p.v && urlOf(p) === item.url);
    const node = item.node;
    if (ref && playing && node.paused) {
      node.currentTime = ref.start + (now.local % Math.max(0.5, (node.duration || 60) - ref.start));
      // lecture refusée (économie d'énergie iOS) : l'image fixe prend le relais
      node.play().catch((e) => { if (e.name === 'NotAllowedError') item.failed = true; });
    } else if ((!ref || !playing) && !node.paused && item.done) node.pause();
    else if (ref && !playing && item.done && item.at !== ref.start) node.currentTime = item.at = ref.start;
    if (playing) item.at = null;
  }
  drawFrame(ctx, project.slides, now.i, local, media);
  $('scrub').max = total();
  $('scrub').value = time;
  $('clock').textContent = `${clockText(time)} / ${clockText(total())}`;
}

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
  return [el('h2', { textContent: title }), box];
}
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
}
function summary() {
  const list = data ? filtered() : [];
  const videos = list.filter((a) => a.v).length;
  $('count').textContent = !data ? '' : list.length ? `${list.length - videos} photos · ${videos} vidéos` : data.assets.some((a) => filters.partners || !a.p) ? 'Aucun média : retirez un filtre.' : `Aucun média en ${data.year}.`;
  const saved = data && localStorage.getItem(projectKey(data.year));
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
  save();
  sel = new Set(project.slides[0] ? [project.slides[0].id] : []);
  multi = false;
  time = 0;
  $('start').hidden = true;
  $('editor').hidden = false;
  $('heading').textContent = project.year;
  openTab(null);
  clearResult();
  refresh();
}
function backToStart() {
  stop();
  $('editor').hidden = true;
  $('pick').hidden = true;
  $('start').hidden = false;
  summary();
}

// ---------- choix mois par mois ----------
// Chaque jeu de filtres a sa sélection, comme il a son montage.
let picks = {}, month = '', byMonth = new Map(), only = { fav: false, video: false }, shown = 0, monthList = [];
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
  picks = JSON.parse(localStorage.getItem(pickKey()) || '{}');
  const saved = localStorage.getItem(`${pickKey()}-month`);
  $('start').hidden = true;
  $('editor').hidden = true;
  $('pick').hidden = false;
  showMonth(byMonth.has(saved) ? saved : byMonth.keys().next().value);
}
function savePicks() {
  try { localStorage.setItem(pickKey(), JSON.stringify(picks)); }
  catch { $('tally').textContent = 'Stockage du navigateur plein : sélection non enregistrée.'; }
}
// les choix masqués par les filtres du moment sont conservés
function setPicks(ids) {
  const visible = new Set(byMonth.get(month).map((a) => a.id));
  picks[month] = [...(picks[month] || []).filter((id) => !visible.has(id)), ...ids.filter((id) => visible.has(id))];
  savePicks();
  paintPicks();
}
function showMonth(next) {
  month = next;
  localStorage.setItem(`${pickKey()}-month`, month);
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
  $('preview').showModal();
}
function paintPicks() {
  const ids = picksOf(month);
  for (const node of $('days').querySelectorAll('.tile')) {
    node.classList.toggle('on', ids.has(node.dataset.id));
    node.setAttribute('aria-pressed', ids.has(node.dataset.id));
  }
  const keys = [...byMonth.keys()];
  $('months').replaceChildren(...keys.map((m) => {
    const count = picks[m] ? byMonth.get(m).filter((a) => picks[m].includes(a.id)).length : null;
    return button(MONTHS[m - 1].slice(0, 4), () => showMonth(m), { className: m === month ? 'on' : '' }, el('small', { textContent: count ?? '·' }));
  }));
  $('months').querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  const all = chosenAssets();
  $('tally').textContent = `${byMonth.get(month).filter((a) => ids.has(a.id)).length} choisis ce mois · film : ${all.length} médias, ≈ ${clockText(filmDuration(all))}`;
  $('now').disabled = !all.length;
  const i = keys.indexOf(month);
  $('prev').disabled = i === 0;
  $('next').textContent = i === keys.length - 1 ? 'Créer la vidéo' : `${MONTHS[keys[i + 1] - 1]} ›`;
}
function createVideo() {
  const list = chosenAssets();
  if (!list.length) return;
  const previous = localStorage.getItem(projectKey(data.year));
  const fresh = autoSlides(list, { year: data.year, subtitle: subtitle() });
  const old = previous && JSON.parse(previous);
  $('pick').hidden = true;
  showEditor({ v: 2, year: data.year, filters: structuredClone(filters), format: choice.format, slides: old ? mergeSlides(old.slides, fresh) : fresh }, previous);
}

// ---------- historique et sauvegarde ----------
function clearResult() {
  $('share').hidden = true;
  $('result').hidden = true;
  $('status').textContent = '';
}
function save() {
  try { localStorage.setItem(projectKey(project.year), snapshot); }
  catch { $('status').textContent = 'Stockage du navigateur plein : exportez le projet (Plus > Sauvegarder).'; }
}
function commit(redrawInspector = true) {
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
const width = (slide) => `${Math.max(56, slide.dur * 28)}px`;
function timeline() {
  const list = $('timeline');
  list.replaceChildren(...project.slides.map((slide, i) => {
    const li = el('li', { className: sel.has(slide.id) ? 'sel' : '', draggable: !coarse });
    li.style.width = width(slide);
    li.style.backgroundColor = slide.color;
    if (slide.photos[0]) li.style.backgroundImage = `url(/media/thumb/${slide.photos[0].id})`;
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
        slide.dur = Math.max(0.5, Math.round((dur + (m.clientX - x) / 28) * 10) / 10);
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

function setTotal(target) {
  fitDuration(project.slides, target);
  commit();
  $('status').textContent = total() > target + 0.5
    ? `Minimum ${clockText(Math.ceil(total()))} avec ${project.slides.length} diapos (1 s chacune) : supprimez-en pour raccourcir.`
    : '';
}

function inspector() {
  const slide = current();
  const box = $('inspector');
  const scroll = box.scrollTop;
  const general = group('more', 'Vidéo',
    field('Format', dropdown(project.format, [['1080x1920', '9:16 vertical'], ['1920x1080', '16:9 paysage'], ['1080x1080', '1:1 carré']]), (_, i) => { project.format = i.value; }),
    field('Qualité', dropdown(String(quality()), [['720', '720p (conseillé sur téléphone)'], ['1080', '1080p']]), (_, i) => { localStorage.setItem('wrapped-quality', i.value); }),
    actions(
      button(music ? `Musique : ${music.name}` : 'Ajouter une musique', () => document.querySelector('.music').click()),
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

  const step = (delta) => () => { for (const s of selected()) s.dur = Math.max(0.5, +(s.dur + delta).toFixed(1)); commit(); };
  const lock = el('input', { type: 'checkbox', checked: slide.lock });
  const timeBox = group('time', 'Durée et ordre',
    actions(button('−', step(-0.5)), el('b', { textContent: `${slide.dur.toFixed(1)} s` }), button('+', step(0.5))),
    field('Verrouiller ', lock, (s, i) => { s.lock = i.checked; }),
    actions(button('◀ Avancer', () => shift(-1)), button('Reculer ▶', () => shift(1))),
    el('h2', { textContent: `Durée totale : ${clockText(total())}` }),
    actions(...[15, 30, 60, 90, 180].map((s) => button(s < 60 ? `${s} s` : clockText(s), () => setTotal(s)))),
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
  const used = new Set(project.slides.flatMap((s, i) => (i === 0 && s.type === 'title' ? [] : s.photos.map((p) => p.id))));
  const current = {};
  for (const a of data.assets) {
    current[monthOf(a)] ??= [];
    if (used.has(a.id)) current[monthOf(a)].push(a.id);
  }
  localStorage.setItem(pickKey(), JSON.stringify(current));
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
  $('picker').showModal();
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
  audioCtx ??= new AudioContext();
  audioCtx.resume();
  return audioCtx;
}
function stopAudio() { audioNode?.stop(); audioNode = null; }
function startAudio(from, output) {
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
  gain.connect(audioCtx.destination);
  if (output) gain.connect(output);
  audioNode.start(0, from % music.buffer.duration);
}
let recorder = null, waiting = false, frame = 0, job = 0;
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
    const pending = at(time).slide.photos.some((ref) => { const item = itemOf(ref); return !item.done || (ref.v && item.node.seeking); });
    hold(pending || document.hidden);
    if (!waiting) time = Math.min(total(), time + Math.min(0.25, (now - last) / 1000));
    last = now;
    render();
    if (time < total()) frame = requestAnimationFrame(tick);
    else { stop(); onEnd?.(); }
  };
  playing = true;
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
function toggle() {
  if (recording || !project.slides.length) return;
  if (playing) return stop();
  if (time >= total() - 0.05) time = 0;
  if (music) audio();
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
  audioCtx?.resume();
  for (const node of locked()) node.inert = false;
  $('export').textContent = 'Exporter';
  app?.keepScreen(false);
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
  const output = music?.buffer ? audio().createMediaStreamDestination() : null;
  const mine = ++job;
  recording = true;
  app?.keepScreen(true);
  openTab(null);
  clearResult();
  $('export').textContent = 'Annuler';
  for (const node of locked()) node.inert = true;
  $('status').textContent = 'Préparation…';
  time = 0;
  playing = true;
  render();
  await Promise.all([...around(0).map((r) => itemOf(r).ready), document.fonts.ready]);
  if (mine !== job) return;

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
      endExport(completed ? 'Vidéo prête (dossier Téléchargements ou Fichiers).' : 'Enregistrement interrompu : vidéo incomplète, relancez l’export.');
      if (app) {
        saveOnDevice(blob, name);
        return;
      }
      URL.revokeObjectURL($('result').href);
      Object.assign($('result'), { href: URL.createObjectURL(blob), download: name, hidden: false });
      $('result').click(); // si le navigateur bloque, le bouton reste affiché
    };
    $('status').textContent = 'Enregistrement en temps réel : gardez l’écran allumé et cette page au premier plan.';
    recorder.start(1000);
    startAudio(0, output);
    run(() => recorder.stop());
  } catch (error) {
    endExport(`Export impossible : ${error.message}`);
  }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) recording ? hold(true) : stop(); });

// L'APK ne sait pas télécharger un blob : il lui est transmis par morceaux, un fichier à la fois.
let saveQueue = Promise.resolve();
const saveOnDevice = (blob, name) => (saveQueue = saveQueue.then(() => writeOnDevice(blob, name)));
async function writeOnDevice(blob, name) {
  $('status').textContent = 'Enregistrement sur le téléphone…';
  const step = 3 * 256 * 1024;
  let ok = app.begin(name, blob.type.split(';')[0]);
  for (let i = 0; ok && i < blob.size; i += step) {
    const url = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(blob.slice(i, i + step));
    });
    ok = app.chunk(url.slice(url.indexOf(',') + 1));
  }
  ok = app.end(ok);
  const video = blob.type.startsWith('video');
  $('status').textContent = ok ? (video ? 'Vidéo enregistrée dans la galerie.' : 'Projet enregistré dans Téléchargements.') : 'Enregistrement impossible (stockage plein ?).';
  $('share').hidden = !(ok && video);
}
function download(blob, name) {
  if (app) return saveOnDevice(blob, name);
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
for (const box of document.querySelectorAll('[data-group]')) {
  const key = box.dataset.group;
  const paint = () => { for (const b of box.children) b.classList.toggle('on', b.dataset.value === choice[key]); };
  for (const b of box.children) b.onclick = () => { choice[key] = b.dataset.value; localStorage.setItem('wrapped-choice', JSON.stringify(choice)); paint(); };
  paint();
}
$('create').onclick = openPicker;
$('resume').onclick = () => showEditor(JSON.parse(localStorage.getItem(projectKey(data.year))));
$('pickBack').onclick = backToStart;
$('now').onclick = createVideo;
$('prev').onclick = () => { const keys = [...byMonth.keys()]; showMonth(keys[keys.indexOf(month) - 1]); };
$('next').onclick = () => { const keys = [...byMonth.keys()]; const next = keys[keys.indexOf(month) + 1]; next ? showMonth(next) : createVideo(); };
$('propose').onclick = () => setPicks(proposal(month));
$('all').onclick = () => setPicks([...picksOf(month), ...monthList.map((a) => a.id)].filter((id, i, ids) => ids.indexOf(id) === i));
$('none').onclick = () => setPicks([]);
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

for (const input of document.querySelectorAll('.music')) input.onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const context = audio();
  try { music = { name: file.name, buffer: await context.decodeAudioData(await file.arrayBuffer()) }; }
  catch { music = null; }
  for (const node of document.querySelectorAll('.musicName')) node.textContent = music?.name || 'Fichier audio illisible';
  if (!$('editor').hidden) inspector();
};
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
if (app) {
  $('server').hidden = false;
  $('server').onclick = () => app.changeServer();
  $('share').onclick = () => app.share();
}
// Bouton retour Android : recule d'une étape ; false = quitter l'application.
window.appBack = () => {
  const dialog = document.querySelector('dialog[open]');
  if (dialog) dialog.close();
  else if (recording) exportVideo();
  else if (!$('editor').hidden || !$('pick').hidden) backToStart();
  else return false;
  return true;
};
const today = new Date();
const lastFull = today.getMonth() < 2 ? today.getFullYear() - 1 : today.getFullYear();
$('years').replaceChildren(...Array.from({ length: 30 }, (_, i) => {
  const year = today.getFullYear() - i;
  return button(String(year), () => loadYear(year));
}));
document.fonts.load('700 20px GoogleSans');
loadYear(lastFull);
