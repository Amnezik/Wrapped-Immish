// Repère les battements d'un morceau : attaques sonores, tempo, puis suivi des battements
// (programmation dynamique d'après Ellis, 2007), ce qui supporte un tempo un peu variable.
const RATE = 100; // mesures par seconde

// Montée d'énergie dans trois bandes (grosse caisse, médium, charleston).
function onsets(channels, sampleRate) {
  const hop = Math.round(sampleRate / RATE);
  const count = Math.floor(channels[0].length / hop);
  const env = new Float32Array(count);
  const low = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate), high = 1 - Math.exp((-2 * Math.PI * 2500) / sampleRate);
  const right = channels[1] || channels[0];
  let a = 0, b = 0, before = null;
  const recent = [];
  for (let f = 0; f < count; f++) {
    const sums = [0, 0, 0];
    for (let i = f * hop, end = i + hop; i < end; i++) {
      const x = (channels[0][i] + right[i]) / 2;
      a += low * (x - a);
      b += high * (x - b);
      sums[0] += a * a;
      sums[1] += (b - a) ** 2;
      sums[2] += (x - b) ** 2;
    }
    // énergie lissée sur 50 ms : l'ondulation propre d'une basse n'est pas une attaque
    recent.push(sums);
    if (recent.length > 5) recent.shift();
    const bands = [0, 1, 2].map((k) => Math.log(1e-5 + recent.reduce((t, r) => t + r[k], 0) / (5 * hop)));
    if (before) env[f] = bands.reduce((t, v, k) => t + Math.max(0, v - before[k]), 0);
    before = bands.map((v, k) => Math.max(v, before ? before[k] - 0.25 : v)); // ignore les tremblements
  }
  // écart à la moyenne locale (1 s) : les passages calmes comptent autant que les forts
  const out = new Float32Array(count);
  let sum = 0;
  for (let i = -50; i < count; i++) {
    if (i + 50 < count) sum += env[i + 50];
    if (i - 51 >= 0) sum -= env[i - 51];
    if (i >= 0) out[i] = Math.max(0, env[i] - sum / 101);
  }
  const deviation = Math.sqrt(out.reduce((t, v) => t + v * v, 0) / count);
  return deviation > 0.2 ? out.map((v) => v / deviation) : null;
}

// Rend { bpm, step, beats: [secondes], force }, ou null si aucun rythme net.
export function findBeats(channels, sampleRate) {
  const env = onsets(channels, sampleRate);
  if (!env || env.length < 4 * RATE) return null;
  const mean = env.reduce((t, v) => t + v, 0) / env.length;
  const smooth = env.map((_, i) => [1, 3, 4, 3, 1].reduce((t, w, k) => t + (w / 12) * ((env[i + k - 2] ?? mean) - mean), 0));
  const match = (lag) => {
    let t = 0;
    for (let i = lag; i < smooth.length; i++) t += smooth[i] * smooth[i - lag];
    return t / (smooth.length - lag);
  };
  const whole = match(0);
  const lags = Array.from({ length: 402 }, (_, lag) => (lag < 30 || lag >= smooth.length ? 0 : match(lag) / whole));
  const between = (x) => lags[Math.floor(x)] * (1 - (x % 1)) + lags[Math.floor(x) + 1] * (x % 1);
  // un vrai battement se retrouve aussi 2, 3 et 4 battements plus loin ; à égalité, proche de 120 BPM
  let period = 0, best = 0, strength = 0;
  for (let lag = 30; lag <= 100; lag += 0.25) {
    const comb = (between(lag) + between(2 * lag) + between(3 * lag) + between(4 * lag)) / 4;
    const value = comb * Math.exp(-0.5 * (Math.log2(lag / 50) / 0.6) ** 2);
    if (value > best) { best = value; period = lag; strength = comb; }
  }
  if (strength < 0.08) return null;

  const score = new Float32Array(env.length), from = new Int32Array(env.length).fill(-1);
  for (let i = 0; i < env.length; i++) {
    let top = 0;
    for (let j = Math.max(0, Math.ceil(i - 2 * period)); j <= i - period / 2; j++) {
      const value = score[j] - 100 * Math.log((i - j) / period) ** 2;
      if (value > top) { top = value; from[i] = j; }
    }
    score[i] = env[i] + top;
  }
  let last = env.length - 1;
  for (let i = Math.max(0, Math.ceil(env.length - period)); i < env.length; i++) if (score[i] > score[last]) last = i;
  const beats = [];
  for (let i = last; i >= 0; i = from[i]) beats.unshift(i / RATE);
  if (beats.length < 4) return null;
  const gaps = beats.slice(1).map((t, i) => t - beats[i]);
  const middle = [...gaps].sort((x, y) => x - y).slice(Math.floor(gaps.length / 4), Math.ceil((gaps.length * 3) / 4));
  const step = middle.reduce((t, v) => t + v, 0) / middle.length;
  // introduction et fin sans percussion : la pulsation est prolongée
  while (beats[0] - step > 0) beats.unshift(beats[0] - step);
  while (beats.at(-1) + step < env.length / RATE) beats.push(beats.at(-1) + step);
  return { bpm: Math.round(60 / step), step, beats, force: beats.map((t) => env[Math.round(t * RATE)] || 0) };
}

// Un battement sur n, en partant des plus appuyés.
export function everyBeat({ beats, force }, n) {
  const sums = Array.from({ length: n }, (_, k) => force.reduce((t, v, i) => t + (i % n === k ? v : 0), 0));
  const first = sums.indexOf(Math.max(...sums));
  return beats.filter((_, i) => i % n === first);
}
