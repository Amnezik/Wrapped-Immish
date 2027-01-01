// Montage automatique et rendu canvas. L'aperçu et l'export utilisent le même draw().
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
export const COLORS = ['#4250af', '#fa2921', '#ed79b5', '#ffb400', '#1e83f7', '#18c249', '#0a0a0a'];
export const monthName = (i) => MONTHS[i];
const fmt = (n) => Math.round(n).toLocaleString('fr-FR');

export const newSlide = (type, over = {}) => ({
  id: Math.random().toString(36).slice(2), type, dur: 3, lock: false, color: '#0a0a0a', trans: 'fade',
  kicker: '', title: '', sub: '', items: [], photos: [], ...over,
});
export const photoRef = (a) => ({ id: a.id, v: a.v, fx: 0.5, fy: 0.5, z: 1 });

const top = (values, n = 5) => {
  const count = new Map();
  for (const v of values) if (v) count.set(v, (count.get(v) || 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]).slice(0, n);
};
// n éléments répartis sur toute la liste, favoris d'abord
const pick = (list, n) => {
  const favs = list.filter((a) => a.fav);
  const pool = favs.length >= n ? favs : list;
  return Array.from({ length: Math.min(n, pool.length) }, (_, i) => photoRef(pool[Math.floor((i * pool.length) / Math.min(n, pool.length))]));
};

export function autoSlides(data) {
  const { assets, year } = data;
  const photos = assets.filter((a) => !a.v);
  const out = [newSlide('title', { kicker: data.user, title: `Votre ${year}`, sub: 'en images', photos: pick(photos, 1) })];
  if (!assets.length) return out;
  const gb = assets.reduce((s, a) => s + a.size, 0) / 1e9;
  out.push(newSlide('stat', { color: '#4250af', kicker: 'Cette année, vous avez capturé', title: fmt(assets.length), sub: `souvenirs · ${fmt(photos.length)} photos, ${fmt(assets.length - photos.length)} vidéos · ${gb.toFixed(1)} Go` }));
  out.push(newSlide('photos', { title: 'Premiers instants', photos: pick(photos.slice(0, 40), 4), dur: 4 }));

  const months = MONTHS.map((_, i) => assets.filter((a) => Number(a.t.slice(5, 7)) === i + 1).length);
  const best = months.indexOf(Math.max(...months));
  out.push(newSlide('chart', { title: 'Mois après mois', sub: `Record : ${MONTHS[best]}`, items: months.map((v, i) => ({ label: MONTHS[i].slice(0, 1).toUpperCase(), value: v })), dur: 4 }));

  const [day, dayCount] = top(assets.map((a) => a.t.slice(0, 10)), 1)[0];
  const dayLabel = new Date(`${day}T12:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  out.push(newSlide('stat', { color: '#fa2921', kicker: 'Votre journée la plus mitraillée', title: dayLabel, sub: `${fmt(dayCount)} souvenirs` }));
  out.push(newSlide('photos', { title: dayLabel, photos: pick(assets.filter((a) => a.t.startsWith(day)), 6), dur: 4 }));

  let streak = 0, run = 0, prev = 0;
  for (const d of [...new Set(assets.map((a) => a.t.slice(0, 10)))]) {
    const n = Date.parse(d) / 864e5;
    run = n === prev + 1 ? run + 1 : 1;
    streak = Math.max(streak, run);
    prev = n;
  }
  out.push(newSlide('stat', { color: '#18c249', kicker: 'Plus longue série', title: `${streak} j`, sub: 'd’affilée avec au moins un souvenir' }));

  const ranking = (title, color, entries) => {
    if (entries.length) out.push(newSlide('ranking', { title, color, items: entries, dur: 4 }));
  };
  ranking('Vos lieux', '#1e83f7', top(assets.map((a) => a.city)).map(([label, value]) => ({ label, value })));
  ranking('Vos pays', '#4250af', top(assets.map((a) => a.country)).map(([label, value]) => ({ label, value })));
  ranking('Vos visages', '#ed79b5', top(assets.flatMap((a) => a.people)).map(([id, value]) => ({ label: data.people[id], value, person: id })));
  ranking('Vos appareils', '#0a0a0a', top(assets.map((a) => a.camera), 3).map(([label, value]) => ({ label, value })));

  const videos = assets.filter((a) => a.v && a.dur > 2);
  for (const v of pick(videos, 2)) out.push(newSlide('photos', { title: 'En mouvement', photos: [v], dur: 5 }));
  const favs = assets.filter((a) => a.fav);
  if (favs.length) out.push(newSlide('photos', { title: 'Vos coups de cœur', photos: pick(favs, 9), dur: 5 }));
  out.push(newSlide('title', { title: `Merci ${year}`, sub: `Rendez-vous en ${year + 1}`, photos: pick(photos.slice(-40), 1), trans: 'zoom' }));
  return out;
}

const ease = (x) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;

function cover(ctx, media, ref, x, y, w, h, zoom, radius) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.clip();
  ctx.fillStyle = '#212121';
  ctx.fillRect(x, y, w, h);
  const mw = media?.videoWidth || media?.naturalWidth;
  const mh = media?.videoHeight || media?.naturalHeight;
  if (mw) {
    const s = Math.max(w / mw, h / mh) * ref.z * zoom;
    ctx.drawImage(media, x + (w - mw * s) * ref.fx, y + (h - mh * s) * ref.fy, mw * s, mh * s);
  }
  ctx.restore();
}

function text(ctx, str, x, y, size, maxWidth, weight = 700) {
  if (!str) return;
  ctx.font = `${weight} ${size}px GoogleSans, sans-serif`;
  const w = ctx.measureText(str).width;
  if (w > maxWidth) ctx.font = `${weight} ${(size * maxWidth) / w}px GoogleSans, sans-serif`;
  ctx.fillText(str, x, y);
}

// Rectangles de la mosaïque, partagés par le rendu et le recadrage à la souris.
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

// t : secondes écoulées dans la diapo. media(ref) renvoie l'image ou la vidéo chargée.
export function drawSlide(ctx, slide, t, media, person) {
  const { width: W, height: H } = ctx.canvas;
  const u = Math.min(W, H) / 100;
  const p = t / slide.dur;
  t *= Math.max(1, 2.5 / slide.dur); // diapo courte : les animations accélèrent pour finir
  const inT = ease(t / 0.5);
  ctx.save();
  ctx.fillStyle = slide.color;
  ctx.fillRect(0, 0, W, H);
  if (slide.trans === 'fade') ctx.globalAlpha = ease(t / 0.4);
  if (slide.trans === 'slide') ctx.translate(W * (1 - ease(t / 0.4)), 0);
  if (slide.trans === 'zoom') {
    const s = 1.15 - 0.15 * ease(t / 0.6);
    ctx.translate(W / 2, H / 2);
    ctx.scale(s, s);
    ctx.translate(-W / 2, -H / 2);
  }
  const zoom = 1 + 0.08 * p;
  const refs = slide.photos;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (slide.type === 'photos' && refs.length) {
    cells(slide, W, H).forEach(({ ref, x, y, w, h }, i) => {
      const alpha = ctx.globalAlpha;
      ctx.globalAlpha = alpha * ease((t - i * 0.12) / 0.4);
      cover(ctx, media(ref), ref, x, y, w, h, zoom, 3 * u);
      ctx.globalAlpha = alpha;
    });
  } else if (refs.length) {
    cover(ctx, media(refs[0]), refs[0], 0, 0, W, H, zoom, 0);
    ctx.fillStyle = slide.type === 'title' ? '#0007' : '#000a';
    ctx.fillRect(0, 0, W, H);
  }

  ctx.fillStyle = '#fff';
  const lift = (1 - inT) * 6 * u;
  const max = W - 10 * u;
  if (slide.type === 'title' || slide.type === 'stat') {
    text(ctx, slide.kicker, W / 2, H / 2 - 17 * u + lift, 5 * u, max, 500);
    text(ctx, slide.title, W / 2, H / 2 + lift, slide.type === 'stat' ? 22 * u : 14 * u, max, 800);
    text(ctx, slide.sub, W / 2, H / 2 + 17 * u + lift, 4.5 * u, max, 500);
  } else {
    text(ctx, slide.title, W / 2, 9 * u + lift, 7 * u, max, 800);
  }

  if (slide.type === 'ranking') {
    const n = slide.items.length;
    const rowH = Math.min(15 * u, (H - 26 * u) / Math.max(n, 1));
    const width = Math.min(max, 110 * u);
    const x = (W - width) / 2;
    const peak = Math.max(1, ...slide.items.map((i) => i.value));
    const y0 = (H - rowH * n) / 2 + 4 * u;
    slide.items.forEach((item, i) => {
      const grow = ease((t - 0.2 - i * 0.15) / 0.7);
      const y = y0 + i * rowH;
      ctx.fillStyle = '#fff3';
      ctx.beginPath();
      ctx.roundRect(x, y, Math.max(rowH * 0.8, width * (item.value / peak) * grow), rowH * 0.8, rowH * 0.4);
      ctx.fill();
      ctx.fillStyle = '#fff';
      let left = x + rowH * 0.4;
      if (item.person) {
        const s = rowH * 0.7;
        cover(ctx, person(item.person), { fx: 0.5, fy: 0.5, z: 1 }, x + rowH * 0.05, y + rowH * 0.05, s, s, 1, s / 2);
        left = x + rowH * 0.95;
      }
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left';
      text(ctx, item.label, left, y + rowH * 0.42, rowH * 0.32, width * 0.65, 700);
      ctx.textAlign = 'right';
      text(ctx, fmt(item.value), x + width - rowH * 0.3, y + rowH * 0.42, rowH * 0.3, width * 0.25, 500);
    });
  }

  if (slide.type === 'chart') {
    const n = slide.items.length || 1;
    const peak = Math.max(1, ...slide.items.map((i) => i.value));
    const width = W - 12 * u;
    const base = H - 18 * u;
    const tall = base - 26 * u;
    slide.items.forEach((item, i) => {
      const bw = width / n;
      const h = Math.max(u, tall * (item.value / peak) * ease((t - 0.1 - i * 0.05) / 0.8));
      ctx.fillStyle = item.value === peak ? '#ffb400' : '#accbfa';
      ctx.beginPath();
      ctx.roundRect(6 * u + i * bw + bw * 0.12, base - h, bw * 0.76, h, bw * 0.2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      text(ctx, item.label, 6 * u + (i + 0.5) * bw, base + 4 * u, 3.5 * u, bw, 600);
    });
    text(ctx, slide.sub, W / 2, H - 7 * u, 4.5 * u, max, 500);
  }
  ctx.restore();
}
