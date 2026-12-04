// Reglas del juego, idénticas a las de www/index.html:
// XP por nivel = 40 + 20 × nivel, nivel máx. 10, +10 puntos por nivel, +1 punto por completar,
// bonus de racha = min(racha − 1, 10) × 5 %.
const TZ = process.env.TZ || "America/Mexico_City";
const PTS_NIVEL = 10;

const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const hoy = () => fmt.format(new Date()); // "YYYY-MM-DD" en la zona horaria del usuario
const fechaOk = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T00:00:00Z"));
function addD(k, n) { const [y, m, d] = k.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }
function dow(k) { const [y, m, d] = k.split("-").map(Number); return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; } // 0 = lunes
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

const umb = (a) => 40 + a.nivel * 20;
const pctBon = (r) => Math.min(Math.max(r - 1, 0), 10) * 5;
const toca = (h, k) => k >= h.desde && h.dias.includes(dow(k));

function racha(h, desde) {
  let k = desde || hoy(), n = 0;
  if (!desde && !h.hechos[k]) k = addD(k, -1);
  for (let i = 0; i < 800 && k >= h.desde; i++) {
    if (toca(h, k)) { if (h.hechos[k]) n++; else break; }
    k = addD(k, -1);
  }
  return n;
}

function ganar(S, a, xp) {
  let ups = 0;
  a.xp += xp;
  while (a.nivel < 10 && a.xp >= umb(a)) {
    a.xp -= umb(a); a.nivel++; ups++;
    S.puntos = (S.puntos || 0) + PTS_NIVEL;
    S.registro.push({ tipo: "nivel", n: a.nombre, l: a.nivel, p: PTS_NIVEL, t: Date.now() });
  }
  if (a.nivel >= 10) a.xp = 0;
  return ups;
}
const quitar = (a, xp) => { if (a) a.xp = Math.max(0, a.xp - xp); };

// Días: [0..6], "todos", "semana" (lun-vie), "finde" o letras "L,M,X,J,V,S,D"
function parseDias(v) {
  if (v == null || v === "todos") return [0, 1, 2, 3, 4, 5, 6];
  if (v === "semana") return [0, 1, 2, 3, 4];
  if (v === "finde") return [5, 6];
  const L = { L: 0, M: 1, X: 2, J: 3, V: 4, S: 5, D: 6 };
  const arr = Array.isArray(v) ? v : String(v).split(",");
  const out = [...new Set(arr.map((x) => (typeof x === "number" ? x : L[String(x).trim().toUpperCase()] ?? +x)))]
    .filter((x) => Number.isInteger(x) && x >= 0 && x <= 6).sort();
  return out.length ? out : null;
}

module.exports = { TZ, PTS_NIVEL, hoy, fechaOk, addD, dow, uid, umb, pctBon, toca, racha, ganar, quitar, parseDias };
