// API y servidor estático de Red Confidant.
// GET /api/state  -> estado completo leído de MySQL (null si la base está vacía)
// PUT /api/state  -> reemplaza el estado completo en una transacción
const path = require("path");
const express = require("express");
const mysql = require("mysql2/promise");

const PORT = +process.env.PORT || 8080;
const WWW = process.env.WWW_DIR || path.join(__dirname, "..", "www");

const pool = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  port: +process.env.DB_PORT || 3306,
  user: process.env.DB_USER || "pacto",
  password: process.env.DB_PASSWORD || "pacto",
  database: process.env.DB_NAME || "pacto_rojo",
  connectionLimit: 5,
  dateStrings: true, // DATE -> "YYYY-MM-DD" sin conversión de zona horaria
  charset: "utf8mb4",
});

const AJUSTES = ["puntos", "lang", "base", "sa"];
const NUM = new Set(["puntos", "base", "sa"]);
const fechaOk = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const fechaONull = (s) => (fechaOk(s) ? s : null);
const txt = (s, n) => String(s == null ? "" : s).slice(0, n);
const int = (v, d = 0) => (Number.isFinite(+v) ? Math.round(+v) : d);

async function leer() {
  const [aj] = await pool.query("SELECT clave, valor FROM ajustes");
  if (!aj.length) return null;
  const S = { areas: [], habitos: [], tareas: [], recompensas: [], registro: [] };
  for (const { clave, valor } of aj) S[clave] = NUM.has(clave) ? +valor : valor;

  const [areas] = await pool.query("SELECT id, nombre, arcano, nivel, xp FROM areas ORDER BY orden");
  S.areas = areas;

  const [habs] = await pool.query("SELECT * FROM habitos ORDER BY orden");
  const [hechos] = await pool.query("SELECT habito_id, fecha, xp FROM habito_hechos");
  const porHab = {};
  for (const h of hechos) (porHab[h.habito_id] ||= {})[h.fecha] = h.xp;
  S.habitos = habs.map((h) => ({
    id: h.id, titulo: h.titulo, area: h.area_id,
    dias: h.dias === "" ? [] : h.dias.split(",").map(Number),
    xp: h.xp, desde: h.desde, pk: h.pk_fecha, hechos: porHab[h.id] || {},
  }));

  const [tareas] = await pool.query("SELECT * FROM tareas ORDER BY orden");
  S.tareas = tareas.map((x) => ({
    id: x.id, titulo: x.titulo, area: x.area_id, fecha: x.fecha || "", xp: x.xp,
    hecha: x.hecha, xpg: x.xpg, pt: x.pt, creada: x.creada == null ? null : +x.creada,
  }));

  const [recs] = await pool.query("SELECT * FROM recompensas ORDER BY orden");
  S.recompensas = recs.map((r) => ({
    id: r.id, titulo: r.titulo, desc: r.descripcion || "", costo: r.costo, estado: r.estado,
    t: r.creada == null ? null : +r.creada, fechaCanje: r.fecha_canje == null ? null : +r.fecha_canje,
  }));

  const [reg] = await pool.query("SELECT * FROM registro ORDER BY id");
  S.registro = reg.map((r) => {
    const o = { tipo: r.tipo, t: +r.t };
    if (r.nombre != null) o.n = r.nombre;
    if (r.nivel != null) o.l = r.nivel;
    if (r.puntos != null) o.p = r.puntos;
    if (r.titulo != null) o.ti = r.titulo;
    return o;
  });
  return S;
}

async function guardar(S) {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    // El borrado de áreas arrastra hábitos, días cumplidos y tareas (ON DELETE CASCADE)
    for (const t of ["registro", "recompensas", "areas", "ajustes"]) await c.query(`DELETE FROM ${t}`);

    const aj = AJUSTES.filter((k) => S[k] != null).map((k) => [k, txt(S[k], 255)]);
    if (aj.length) await c.query("INSERT INTO ajustes (clave, valor) VALUES ?", [aj]);

    const areas = (S.areas || []).map((a, i) => [txt(a.id, 32), txt(a.nombre, 60), txt(a.arcano, 60), int(a.nivel, 1), Math.max(0, int(a.xp)), i]);
    if (areas.length) await c.query("INSERT INTO areas (id, nombre, arcano, nivel, xp, orden) VALUES ?", [areas]);

    const habs = (S.habitos || []).map((h, i) => [txt(h.id, 32), txt(h.titulo, 120), txt(h.area, 32), (h.dias || []).map(int).join(","), int(h.xp), fechaONull(h.desde) || new Date().toISOString().slice(0, 10), fechaONull(h.pk), i]);
    if (habs.length) await c.query("INSERT INTO habitos (id, titulo, area_id, dias, xp, desde, pk_fecha, orden) VALUES ?", [habs]);

    const hechos = [];
    for (const h of S.habitos || []) for (const [f, xp] of Object.entries(h.hechos || {})) if (fechaOk(f)) hechos.push([txt(h.id, 32), f, int(xp)]);
    if (hechos.length) await c.query("INSERT INTO habito_hechos (habito_id, fecha, xp) VALUES ?", [hechos]);

    const tareas = (S.tareas || []).map((x, i) => [txt(x.id, 32), txt(x.titulo, 120), txt(x.area, 32), fechaONull(x.fecha), int(x.xp), fechaONull(x.hecha), x.xpg == null ? null : int(x.xpg), x.pt ? 1 : 0, x.creada == null ? null : int(x.creada), i]);
    if (tareas.length) await c.query("INSERT INTO tareas (id, titulo, area_id, fecha, xp, hecha, xpg, pt, creada, orden) VALUES ?", [tareas]);

    const recs = (S.recompensas || []).map((r, i) => [txt(r.id, 32), txt(r.titulo, 120), txt(r.desc, 300), int(r.costo, 20), r.estado === "canjeada" ? "canjeada" : "pendiente", r.t == null ? null : int(r.t), r.fechaCanje == null ? null : int(r.fechaCanje), i]);
    if (recs.length) await c.query("INSERT INTO recompensas (id, titulo, descripcion, costo, estado, creada, fecha_canje, orden) VALUES ?", [recs]);

    const reg = (S.registro || []).map((r) => [txt(r.tipo, 16), r.n == null ? null : txt(r.n, 120), r.l == null ? null : int(r.l), r.p == null ? null : int(r.p), r.ti == null ? null : txt(r.ti, 120), int(r.t, Date.now())]);
    if (reg.length) await c.query("INSERT INTO registro (tipo, nombre, nivel, puntos, titulo, t) VALUES ?", [reg]);

    await c.commit();
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
}

const app = express();
app.use(express.json({ limit: "5mb" }));

app.get("/api/health", async (_req, res) => {
  try { await pool.query("SELECT 1"); res.json({ ok: true }); }
  catch (e) { res.status(503).json({ ok: false, error: e.code || e.message }); }
});

app.get("/api/state", async (_req, res) => {
  try { res.json(await leer()); }
  catch (e) { console.error(e); res.status(500).json({ error: e.code || e.message }); }
});

app.put("/api/state", async (req, res) => {
  const S = req.body;
  if (!S || !Array.isArray(S.areas)) return res.status(400).json({ error: "estado inválido" });
  try { await guardar(S); res.json({ ok: true }); }
  catch (e) { console.error(e); res.status(500).json({ error: e.code || e.message }); }
});

app.use(express.static(WWW, { index: "index.html" }));

app.listen(PORT, () => console.log(`Red Confidant en http://localhost:${PORT} (www: ${WWW})`));
