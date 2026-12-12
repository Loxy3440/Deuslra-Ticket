// Kazanan kartı: arka plan = kazananın profil banneri, solda yuvarlak profil resmi, yanında isim (+ ödül).
const path = require('path');
let canvasLib = null;
try {
  canvasLib = require('@napi-rs/canvas');
  const dir = path.join(__dirname, '..', 'assets', 'fonts');
  canvasLib.GlobalFonts.registerFromPath(path.join(dir, 'DejaVuSans-Bold.ttf'), 'DeuslraBold');
  canvasLib.GlobalFonts.registerFromPath(path.join(dir, 'DejaVuSans.ttf'), 'DeuslraSans');
} catch { canvasLib = null; }

const W = 1024, H = 360;
async function loadImg(url) {
  if (!url || !canvasLib) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    return await canvasLib.loadImage(Buffer.from(await r.arrayBuffer()));
  } catch { return null; }
}
function fit(ctx, text, font, maxW, startPx, minPx = 26) {
  let px = startPx;
  for (; px > minPx; px -= 2) { ctx.font = `${px}px ${font}`; if (ctx.measureText(text).width <= maxW) break; }
  ctx.font = `${px}px ${font}`;
  let t = text;
  while (t.length > 1 && ctx.measureText(t).width > maxW) t = t.slice(0, -1);
  return t === text ? t : `${t.trimEnd()}…`;
}
// opts: { name, avatar, banner, accent, label, prize } -> PNG Buffer (veya null)
async function renderWinnerCard(opts) {
  if (!canvasLib) return null;
  try {
    const { createCanvas } = canvasLib;
    const c = createCanvas(W, H), ctx = c.getContext('2d');
    const [bg, av] = await Promise.all([loadImg(opts.banner), loadImg(opts.avatar)]);
    if (bg) { // banner: kırparak tüm kartı kaplar
      const s = Math.max(W / bg.width, H / bg.height), w = bg.width * s, h = bg.height * s;
      ctx.drawImage(bg, (W - w) / 2, (H - h) / 2, w, h);
    } else {
      const g = ctx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, /^#[0-9a-f]{6}$/i.test(opts.accent || '') ? opts.accent : '#5865f2'); g.addColorStop(1, '#1e1f2b');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    const sh = ctx.createLinearGradient(0, 0, W, 0); // yazı okunsun diye soldan koyulaştır
    sh.addColorStop(0, 'rgba(0,0,0,0.70)'); sh.addColorStop(0.6, 'rgba(0,0,0,0.45)'); sh.addColorStop(1, 'rgba(0,0,0,0.15)');
    ctx.fillStyle = sh; ctx.fillRect(0, 0, W, H);
    const R = 100, cx = 50 + R + 20, cy = H / 2; // profil resmi
    ctx.beginPath(); ctx.arc(cx, cy, R + 8, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.clip();
    if (av) ctx.drawImage(av, cx - R, cy - R, R * 2, R * 2); else { ctx.fillStyle = '#4f545c'; ctx.fillRect(cx - R, cy - R, R * 2, R * 2); }
    ctx.restore();
    const tx = cx + R + 44, maxW = W - tx - 40;
    ctx.textBaseline = 'alphabetic'; ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = 8;
    ctx.fillStyle = '#ffd166'; ctx.font = '26px DeuslraBold';
    ctx.fillText(String(opts.label || 'KAZANAN').toUpperCase().slice(0, 30), tx, cy - 50);
    ctx.fillStyle = '#ffffff'; ctx.fillText(fit(ctx, String(opts.name || '?'), 'DeuslraBold', maxW, 64), tx, cy + 22);
    if (opts.prize) { ctx.fillStyle = '#e8e8ee'; ctx.fillText(fit(ctx, String(opts.prize), 'DeuslraSans', maxW, 30, 18), tx, cy + 72); }
    return c.toBuffer('image/png');
  } catch { return null; }
}
module.exports = { renderWinnerCard };
