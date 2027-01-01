// Filtres, montage automatique et rendu canvas. L'aperçu et l'export partagent drawFrame().
export const MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
export const COLORS = ['#0a0a0a', '#ffffff', '#4250af', '#fa2921', '#ed79b5', '#ffb400', '#1e83f7', '#18c249'];
export const XFADE = 0.35;

export const newSlide = (type = 'photos', over = {}) => ({
  id: Math.random().toString(36).slice(2), type, dur: 2, lock: false, color: '#0a0a0a', trans: 'fade', fit: 'auto',
  kicker: '', title: '', sub: '', photos: [], ...over,
});
export const photoRef = (a) => ({
  id: a.id, v: a.v, fx: 0.5, fy: 0.5, z: 1,
  start: a.v ? Math.max(0, Math.min(a.dur * 0.35, a.dur - 3)) : 0,
});

// « ou » à l'intérieur d'une catégorie, « et » entre catégories ; rien de coché = tout.
// Les exclusions (noPeople, noPlaces, noCameras) l'emportent toujours.
export const applyFilters = (assets, f) => assets.filter((a) =>
  (f.partners || !a.p)
  && (!f.people.length || f.people.some((id) => a.people.includes(id)))
  && (!f.places.length || f.places.includes(a.city) || f.places.includes(a.country))
  && (!f.cameras.length || f.cameras.includes(a.camera))
  && !f.noPeople?.some((id) => a.people.includes(id))
  && !f.noPlaces?.includes(a.city) && !f.noPlaces?.includes(a.country)
  && !f.noCameras?.includes(a.camera));

// Parmi des photos prises à quelques secondes d'écart, une seule est gardée.
function dedupe(list) {
  const groups = [];
  for (const a of list) {
    const group = groups.at(-1);
    const last = group?.at(-1);
    if (last && !a.v && !last.v && a.camera === last.camera && Date.parse(a.t) - Date.parse(last.t) <= 3000) group.push(a);
    else groups.push([a]);
  }
  return groups.map((g) => g.find((a) => a.fav) || g[Math.floor(g.length / 2)]);
}

function score(list, filters) {
  const moments = [];
  for (const a of list) {
    const moment = moments.at(-1);
    const last = moment?.at(-1);
    if (last && Date.parse(a.t) - Date.parse(last.t) <= 7200e3 && a.city === last.city) moment.push(a);
    else moments.push([a]);
  }
  return moments.flatMap((items, moment) => items.map((a) => ({
    a, moment,
    score: 3 * a.fav + 2 * a.people.some((id) => filters.people.includes(id)) + (a.people.length > 0) + a.v + Math.log2(items.length),
  })));
}

// n plans : part de chaque mois en racine de son nombre de moments, puis un par jour et par moment d'abord.
export function selectShots(list, filters, n) {
  const scored = score(dedupe(list), filters);
  const months = new Map();
  for (const s of scored) {
    const key = s.a.t.slice(0, 7);
    if (!months.has(key)) months.set(key, []);
    months.get(key).push(s);
  }
  const groups = [...months.values()].map((items) => ({
    items: items.sort((x, y) => y.score - x.score),
    weight: Math.sqrt(new Set(items.map((s) => s.moment)).size),
    quota: 0,
  }));
  let left = Math.min(n, scored.length);
  for (const g of [...groups].sort((x, y) => y.items[0].score - x.items[0].score)) if (left) { g.quota = 1; left--; }
  while (left) {
    const g = groups.filter((x) => x.quota < x.items.length).sort((x, y) => y.weight / (y.quota + 1) - x.weight / (x.quota + 1))[0];
    g.quota++;
    left--;
  }
  const hasPhotos = scored.some((s) => !s.a.v);
  let videos = hasPhotos ? Math.round(n / 4) : n;
  const chosen = [];
  for (const g of groups) {
    const taken = new Set();
    const days = new Set(), moments = new Set();
    for (const pass of [0, 1, 2, 3]) {
      for (const s of g.items) {
        if (taken.size >= g.quota) break;
        if (taken.has(s) || (pass === 0 && days.has(s.a.t.slice(0, 10))) || (pass < 2 && moments.has(s.moment)) || (pass < 3 && s.a.v && videos <= 0)) continue;
        taken.add(s);
        days.add(s.a.t.slice(0, 10));
        moments.add(s.moment);
        if (s.a.v) videos--;
      }
    }
    chosen.push(...taken);
  }
  return chosen.sort((x, y) => x.a.t.localeCompare(y.a.t));
}

// Répartit la durée voulue sur les diapos non verrouillées : 1 s au moins, cap(diapo) au plus.
export function fitDuration(slides, target, cap = () => Infinity) {
  const free = slides.filter((s) => !s.lock).map((s) => ({ s, dur: s.dur, cap: Math.max(1, cap(s)) }));
  const rest = target - slides.filter((s) => s.lock).reduce((t, s) => t + s.dur, 0);
  if (!free.length || !(target > 0)) return;
  const scaled = (x, k) => Math.min(x.cap, Math.max(1, x.dur * k));
  let lo = 0, hi = target / Math.min(...free.map((x) => x.dur));
  for (let i = 0; i < 50; i++) {
    const k = (lo + hi) / 2;
    free.reduce((t, x) => t + scaled(x, k), 0) > rest ? hi = k : lo = k;
  }
  for (const x of free) x.s.dur = +scaled(x, lo).toFixed(2);
}

// Fait tomber chaque changement de diapo sur le battement le plus proche, sans dériver de la durée d'origine.
// `length` : durée du morceau, qui reboucle ; cap(diapo) : durée à ne pas dépasser.
export function snapToBeats(slides, beats, length, cap = () => Infinity) {
  let start = 0, ideal = 0;
  slides.forEach((s, i) => {
    ideal += s.dur;
    if (!s.lock) {
      // un fondu change d'image en son milieu : il commence un peu avant le battement
      const lead = slides[i + 1] && slides[i + 1].trans !== 'none' ? XFADE / 2 : 0;
      const most = start + Math.max(s.dur, cap(s)) + 0.006;
      let best = null;
      for (let loop = Math.floor(start / length); loop * length <= ideal + length; loop++) {
        for (const b of beats) {
          const end = loop * length + b - lead;
          if (end < start + 0.5 || end > most) continue;
          if (best !== null && Math.abs(end - ideal) >= Math.abs(best - ideal)) { if (end > ideal) break; continue; }
          best = end;
        }
      }
      if (best !== null) s.dur = +(best - start).toFixed(2);
    }
    start += s.dur;
  });
}

// Proposition pour un mois : environ √moments plans (10 au plus), favoris et temps forts d'abord.
export function suggest(list, filters) {
  const usable = list.filter((a) => !a.v || a.dur >= 2); // un extrait trop court bouclerait
  if (!usable.length) return [];
  const moments = new Set(score(usable, filters).map((s) => s.moment)).size;
  return selectShots(usable, filters, Math.min(10, Math.ceil(Math.sqrt(moments)))).map((s) => s.a);
}

const clipDuration = (a) => (a.v ? Math.min(3, Math.max(1, a.dur)) : a.fav ? 3 : 2);
export const filmDuration = (list) => (list.length ? 6 + list.reduce((t, a) => t + clipDuration(a), 0) : 0);

const monthCaption = (a) => [MONTHS[Number(a.t.slice(5, 7)) - 1], a.city].filter(Boolean).join(' · ');

// Tous les médias choisis, une fois chacun, dans l'ordre chronologique, entre une couverture et une carte de fin.
export function autoSlides(list, { year, subtitle }) {
  if (!list.length) return [];
  const cover = list.find((a) => a.fav && !a.v) || list.find((a) => !a.v) || list[0];
  const out = [newSlide('title', { title: String(year), sub: subtitle || 'en images', photos: [photoRef(cover)], dur: 3, trans: 'none' })];
  let month = '';
  for (const a of list) {
    const first = a.t.slice(0, 7) !== month;
    month = a.t.slice(0, 7);
    out.push(newSlide('photos', {
      photos: [photoRef(a)], dur: +clipDuration(a).toFixed(2),
      trans: first ? 'black' : 'fade',
      auto: true, // légende calculée, tant qu'elle n'est pas retouchée
      title: first ? monthCaption(a) : '',
    }));
  }
  out.push(newSlide('title', { kicker: 'C’était', title: String(year), dur: 3, trans: 'black' }));
  return out;
}

// Après un changement de sélection, le montage garde tout ce qui a été retouché : seuls les médias
// décochés sont retirés (ceux des filtres en cours : `visible`) et les nouveaux insérés à leur date.
export function mergeSlides(old, list, visible, byId) {
  const chosen = new Set(list.map((a) => a.id));
  const used = usedIn(old);
  const gone = (p) => used.has(p.id) && visible.has(p.id) && !chosen.has(p.id);
  const out = [];
  old.forEach((s, i) => {
    const photos = s.photos.filter((p) => !gone(p));
    if (photos.length === s.photos.length) out.push(s);
    else if (photos.length) out.push({ ...s, photos });
    else if (s.type === 'title') out.push({ ...s, photos: i === 0 ? [photoRef(list.find((a) => !a.v) || list[0])] : [] });
  });
  const dated = (s) => (s.type === 'photos' && byId.get(s.photos[0]?.id)) || null;
  for (const a of list) {
    if (used.has(a.id)) continue;
    let at = -1, best = '';
    out.forEach((s, i) => { const t = dated(s)?.t; if (t && t <= a.t && t >= best) { at = i; best = t; } });
    if (at < 0 && out[0]?.type === 'title') at = 0;
    out.splice(at + 1, 0, newSlide('photos', { photos: [photoRef(a)], dur: +clipDuration(a).toFixed(2), auto: true }));
  }
  return recaption(out, byId);
}
// Légendes automatiques : mois et ville sur la première photo de chaque mois.
export function recaption(slides, byId) {
  const months = new Set();
  return slides.map((s) => {
    const a = s.type === 'photos' && byId.get(s.photos[0]?.id);
    if (!a) return s;
    const first = !months.has(a.t.slice(0, 7));
    months.add(a.t.slice(0, 7));
    const title = first ? monthCaption(a) : '';
    if (!s.auto || s.title === title) return s;
    // une transition choisie à la main est gardée
    const trans = s.trans === (s.title ? 'black' : 'fade') ? (first ? 'black' : 'fade') : s.trans;
    return { ...s, title, trans };
  });
}
export const usedIn = (slides) => new Set(slides.filter((s) => s.type === 'photos').flatMap((s) => s.photos.map((p) => p.id)));

const ease = (x) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;
const size = (m) => [m?.videoWidth || m?.naturalWidth || 0, m?.videoHeight || m?.naturalHeight || 0];
const tiny = document.createElement('canvas');

function cover(ctx, media, ref, x, y, w, h, zoom, radius) {
  ctx.save();
  ctx.beginPath();
  radius ? ctx.roundRect(x, y, w, h, radius) : ctx.rect(x, y, w, h);
  ctx.clip();
  const [mw, mh] = size(media);
  if (mw) {
    const s = Math.max(w / mw, h / mh) * ref.z * zoom;
    ctx.drawImage(media, x + (w - mw * s) * ref.fx, y + (h - mh * s) * ref.fy, mw * s, mh * s);
  }
  ctx.restore();
}

// Image entière sur son propre fond flouté (réduction puis agrandissement : ctx.filter manque à Safari).
function contain(ctx, media, ref, W, H, zoom) {
  const [mw, mh] = size(media);
  tiny.width = 24;
  tiny.height = Math.max(1, Math.round((24 * H) / W));
  cover(tiny.getContext('2d'), media, { fx: 0.5, fy: 0.5, z: 1 }, 0, 0, tiny.width, tiny.height, 1, 0);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(tiny, 0, 0, W, H);
  ctx.fillStyle = '#0006';
  ctx.fillRect(0, 0, W, H);
  const s = Math.min(W / mw, H / mh) * ref.z * zoom;
  ctx.drawImage(media, (W - mw * s) * ref.fx, (H - mh * s) * ref.fy, mw * s, mh * s);
}

// Image entière (avec fond) plutôt que recadrée ?
export function isContained(slide, media, W, H) {
  const [mw, mh] = size(media);
  const ratio = mw ? (mw / mh) / (W / H) : 1;
  return !!mw && (slide.fit === 'contain' || (slide.fit === 'auto' && (ratio > 1.6 || ratio < 0.62)));
}

function text(ctx, str, x, y, px, maxWidth, weight = 700) {
  if (!str) return;
  ctx.font = `${weight} ${px}px GoogleSans, sans-serif`;
  const w = ctx.measureText(str).width;
  if (w > maxWidth) ctx.font = `${weight} ${(px * maxWidth) / w}px GoogleSans, sans-serif`;
  ctx.fillText(str, x, y);
}

// Rectangles de la mosaïque, partagés par le rendu et le recadrage au doigt.
export function cells(slide, W, H) {
  const u = Math.min(W, H) / 100;
  const n = slide.photos.length;
  const head = slide.title ? 16 * u : 3 * u;
  const gap = 1.5 * u;
  const width = W - 6 * u, height = H - head - 3 * u;
  const cols = Math.max(1, Math.round(Math.sqrt((n * width) / height)));
  const rows = Math.ceil(n / cols);
  return slide.photos.map((ref, i) => {
    const row = Math.floor(i / cols);
    const inRow = row === rows - 1 ? n - row * cols : cols;
    const w = (width - gap * (inRow - 1)) / inRow;
    const h = (height - gap * (rows - 1)) / rows;
    return { ref, x: 3 * u + (i % cols) * (w + gap), y: head + row * (h + gap), w, h };
  });
}

function drawSlide(ctx, slide, t, index, media, alpha) {
  const { width: W, height: H } = ctx.canvas;
  const u = Math.min(W, H) / 100;
  const p = Math.min(1, t / slide.dur);
  const zoom = 1 + 0.07 * (index % 2 ? 1 - p : p); // travelling avant puis arrière
  const refs = slide.photos;
  const mosaic = slide.type === 'photos' && refs.length > 1;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = slide.color;
  ctx.fillRect(0, 0, W, H);
  if (mosaic) {
    cells(slide, W, H).forEach(({ ref, x, y, w, h }, i) => {
      ctx.globalAlpha = alpha * ease((t * Math.max(1, 2 / slide.dur) - i * 0.12) / 0.4);
      cover(ctx, media(ref), ref, x, y, w, h, zoom, 3 * u);
    });
    ctx.globalAlpha = alpha;
  } else if (refs.length) {
    const m = media(refs[0]);
    if (isContained(slide, m, W, H)) contain(ctx, m, refs[0], W, H, zoom);
    else cover(ctx, m, refs[0], 0, 0, W, H, zoom, 0);
  }

  const lift = (1 - ease(t / 0.5)) * 4 * u;
  const max = W - 10 * u;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = !refs.length && slide.color === '#ffffff' ? '#111' : '#fff';
  if (slide.type === 'title') {
    if (refs.length) { ctx.fillStyle = '#0006'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#fff'; }
    ctx.textAlign = 'center';
    text(ctx, slide.kicker, W / 2, H / 2 - 17 * u + lift, 5 * u, max, 500);
    text(ctx, slide.title, W / 2, H / 2 + lift, 20 * u, max, 800);
    text(ctx, slide.sub, W / 2, H / 2 + 16 * u + lift, 5 * u, max, 500);
  } else if (slide.title && mosaic) {
    if (slide.color === '#ffffff') ctx.fillStyle = '#111';
    ctx.textAlign = 'center';
    text(ctx, slide.title, W / 2, 9 * u + lift, 7 * u, max, 800);
  } else if (slide.title) {
    const shade = ctx.createLinearGradient(0, H - 34 * u, 0, H);
    shade.addColorStop(0, '#0000');
    shade.addColorStop(1, '#000b');
    ctx.fillStyle = shade;
    ctx.fillRect(0, H - 34 * u, W, 34 * u);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    text(ctx, slide.title, 6 * u, H - (slide.sub ? 14 : 10) * u + lift, 7 * u, max, 800);
    text(ctx, slide.sub, 6 * u, H - 7 * u + lift, 4 * u, max, 500);
  }
  ctx.restore();
}

// Image du film : diapo `index` à `local` secondes, avec le plan précédent dessous pendant la transition.
// `ending` : fondu au noir sur la dernière diapo.
export function drawFrame(ctx, slides, index, local, media, ending) {
  const slide = slides[index];
  const previous = slides[index - 1];
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  const x = local / XFADE;
  if (slide.trans === 'none' || x >= 1) drawSlide(ctx, slide, local, index, media, 1);
  else if (slide.trans === 'black') {
    if (previous && x < 0.5) drawSlide(ctx, previous, previous.dur, index - 1, media, 1 - 2 * x);
    else drawSlide(ctx, slide, local, index, media, Math.min(1, previous ? 2 * x - 1 : x));
  } else {
    if (previous) drawSlide(ctx, previous, previous.dur, index - 1, media, 1);
    drawSlide(ctx, slide, local, index, media, x);
  }
  const fade = Math.min(1, slide.dur / 2), left = slide.dur - local;
  if (ending && index === slides.length - 1 && left < fade) {
    ctx.globalAlpha = 1 - left / fade;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.globalAlpha = 1;
  }
}
