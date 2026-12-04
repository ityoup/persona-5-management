// API y servidor estático de Red Confidant.
// GET /api/state  -> estado completo leído de MySQL (null si la base está vacía)
// PUT /api/state  -> reemplaza el estado completo (409 si la app tenía una versión vieja)
// /api/v1/...     -> API REST para crear y completar cosas (ver API.md)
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

const AJUSTES = ["puntos", "lang", "base", "sa", "rev"];
const NUM = new Set(["puntos", "base", "sa", "rev"]);
const fechaOk = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const fechaONull = (s) => (fechaOk(s) ? s : null);
const txt = (s, n) => String(s == null ? "" : s).slice(0, n);
const int = (v, d = 0) => (Number.isFinite(+v) ? Math.round(+v) : d);

const parseJSON = (s) => { try { return s ? JSON.parse(s) : {}; } catch { return {}; } };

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
    ...(h.tududi_uid ? { tududi: h.tududi_uid, tdSig: h.td_sig, tdHechos: parseJSON(h.td_hechos) } : {}),
  }));

  const [tareas] = await pool.query("SELECT * FROM tareas ORDER BY orden");
  S.tareas = tareas.map((x) => ({
    id: x.id, titulo: x.titulo, area: x.area_id, fecha: x.fecha || "", xp: x.xp,
    hecha: x.hecha, xpg: x.xpg, pt: x.pt, creada: x.creada == null ? null : +x.creada,
    ...(x.padre_id ? { padre: x.padre_id } : {}),
    ...(x.tududi_uid ? { tududi: x.tududi_uid, tdHecha: x.td_hecha, tdSig: x.td_sig } : {}),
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

// Serializa las escrituras para que la app y la API no se pisen
let cola = Promise.resolve();
function conLock(fn) { const p = cola.then(fn, fn); cola = p.catch(() => {}); return p; }

// Guarda el estado completo. Cada guardado incrementa "rev"; con checkRev, si el cliente
// envió una rev distinta de la actual se rechaza con 409 (tenía datos viejos).
// lapidas: registra en tududi_borrar los elementos vinculados con Tududi que ya no están (borrados en la app)
async function guardar(S, { checkRev = true, lapidas = true } = {}) {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [[fila]] = await c.query("SELECT valor FROM ajustes WHERE clave = 'rev' FOR UPDATE");
    const actual = fila ? +fila.valor : null;
    if (checkRev && actual != null && S.rev != null && +S.rev !== actual) {
      const e = new Error("conflicto"); e.status = 409; e.rev = actual; throw e;
    }
    S.rev = (actual || 0) + 1;
    const antes = { task: [], habit: [] };
    if (lapidas) {
      [antes.task] = await c.query("SELECT tududi_uid u FROM tareas WHERE tududi_uid IS NOT NULL");
      [antes.habit] = await c.query("SELECT tududi_uid u FROM habitos WHERE tududi_uid IS NOT NULL");
    }
    // El borrado de áreas arrastra hábitos, días cumplidos y tareas (ON DELETE CASCADE)
    for (const t of ["registro", "recompensas", "areas", "ajustes"]) await c.query(`DELETE FROM ${t}`);

    const aj = AJUSTES.filter((k) => S[k] != null).map((k) => [k, txt(S[k], 255)]);
    if (aj.length) await c.query("INSERT INTO ajustes (clave, valor) VALUES ?", [aj]);

    const areas = (S.areas || []).map((a, i) => [txt(a.id, 32), txt(a.nombre, 60), txt(a.arcano, 60), int(a.nivel, 1), Math.max(0, int(a.xp)), i]);
    if (areas.length) await c.query("INSERT INTO areas (id, nombre, arcano, nivel, xp, orden) VALUES ?", [areas]);

    const habs = (S.habitos || []).map((h, i) => [txt(h.id, 32), txt(h.titulo, 120), txt(h.area, 32), (h.dias || []).map(int).join(","), int(h.xp), fechaONull(h.desde) || new Date().toISOString().slice(0, 10), fechaONull(h.pk), i,
      h.tududi ? txt(h.tududi, 32) : null, h.tdSig == null ? null : txt(h.tdSig, 200), h.tududi ? JSON.stringify(h.tdHechos || {}) : null]);
    if (habs.length) await c.query("INSERT INTO habitos (id, titulo, area_id, dias, xp, desde, pk_fecha, orden, tududi_uid, td_sig, td_hechos) VALUES ?", [habs]);

    const hechos = [];
    for (const h of S.habitos || []) for (const [f, xp] of Object.entries(h.hechos || {})) if (fechaOk(f)) hechos.push([txt(h.id, 32), f, int(xp)]);
    if (hechos.length) await c.query("INSERT INTO habito_hechos (habito_id, fecha, xp) VALUES ?", [hechos]);

    const tareas = (S.tareas || []).map((x, i) => [txt(x.id, 32), txt(x.titulo, 120), txt(x.area, 32), fechaONull(x.fecha), int(x.xp), fechaONull(x.hecha), x.xpg == null ? null : int(x.xpg), x.pt ? 1 : 0, x.creada == null ? null : int(x.creada), i, x.tududi ? txt(x.tududi, 32) : null, x.tdHecha ? 1 : 0, x.tdSig == null ? null : txt(x.tdSig, 200), x.padre ? txt(x.padre, 32) : null]);
    if (tareas.length) await c.query("INSERT INTO tareas (id, titulo, area_id, fecha, xp, hecha, xpg, pt, creada, orden, tududi_uid, td_hecha, td_sig, padre_id) VALUES ?", [tareas]);

    if (lapidas) {
      const ahora = { task: new Set((S.tareas || []).map((x) => x.tududi).filter(Boolean)), habit: new Set((S.habitos || []).map((x) => x.tududi).filter(Boolean)) };
      const borrar = [];
      for (const tipo of ["task", "habit"]) for (const { u } of antes[tipo]) if (!ahora[tipo].has(u)) borrar.push([tipo, u]);
      if (borrar.length) await c.query("INSERT IGNORE INTO tududi_borrar (tipo, uid) VALUES ?", [borrar]);
    }

    const recs = (S.recompensas || []).map((r, i) => [txt(r.id, 32), txt(r.titulo, 120), txt(r.desc, 300), int(r.costo, 20), r.estado === "canjeada" ? "canjeada" : "pendiente", r.t == null ? null : int(r.t), r.fechaCanje == null ? null : int(r.fechaCanje), i]);
    if (recs.length) await c.query("INSERT INTO recompensas (id, titulo, descripcion, costo, estado, creada, fecha_canje, orden) VALUES ?", [recs]);

    const reg = (S.registro || []).map((r) => [txt(r.tipo, 16), r.n == null ? null : txt(r.n, 120), r.l == null ? null : int(r.l), r.p == null ? null : int(r.p), r.ti == null ? null : txt(r.ti, 120), int(r.t, Date.now())]);
    if (reg.length) await c.query("INSERT INTO registro (tipo, nombre, nivel, puntos, titulo, t) VALUES ?", [reg]);

    await c.commit();
    return S.rev;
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
  try { const rev = await conLock(() => guardar(S)); res.json({ ok: true, rev }); tududi.pronto(); }
  catch (e) {
    if (e.status === 409) return res.status(409).json({ error: "conflicto", rev: e.rev });
    console.error(e); res.status(500).json({ error: e.code || e.message });
  }
});

const lapidas = {
  pendientes: async () => (await pool.query("SELECT tipo, uid FROM tududi_borrar"))[0],
  quitar: (tipo, uid) => pool.query("DELETE FROM tududi_borrar WHERE tipo = ? AND uid = ?", [tipo, uid]),
};
const tududi = require("./tududi")({ leer, guardar, conLock, lapidas });
app.use("/api/v1", require("./api-v1")({ leer, guardar, conLock, tududi }));

app.use(express.static(WWW, { index: "index.html" }));

// Migraciones para bases creadas con versiones anteriores del esquema
async function migrar() {
  const [rows] = await pool.query("SELECT COLUMN_NAME c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tareas'");
  const hay = new Set(rows.map((r) => r.c));
  const alt = [];
  if (!hay.has("tududi_uid")) alt.push("ADD COLUMN tududi_uid VARCHAR(32) NULL", "ADD INDEX ix_tududi (tududi_uid)");
  if (!hay.has("td_hecha")) alt.push("ADD COLUMN td_hecha TINYINT(1) NOT NULL DEFAULT 0");
  if (!hay.has("td_sig")) alt.push("ADD COLUMN td_sig VARCHAR(200) NULL");
  if (!hay.has("padre_id")) alt.push("ADD COLUMN padre_id VARCHAR(32) NULL");
  if (alt.length) { await pool.query("ALTER TABLE tareas " + alt.join(", ")); console.log("Migración: columnas nuevas en 'tareas'"); }
  const [hr] = await pool.query("SELECT COLUMN_NAME c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'habitos'");
  const hh = new Set(hr.map((r) => r.c)), ah = [];
  if (!hh.has("tududi_uid")) ah.push("ADD COLUMN tududi_uid VARCHAR(32) NULL");
  if (!hh.has("td_sig")) ah.push("ADD COLUMN td_sig VARCHAR(200) NULL");
  if (!hh.has("td_hechos")) ah.push("ADD COLUMN td_hechos TEXT NULL");
  if (ah.length) { await pool.query("ALTER TABLE habitos " + ah.join(", ")); console.log("Migración: columnas de Tududi añadidas a 'habitos'"); }
  await pool.query("CREATE TABLE IF NOT EXISTS tududi_borrar (tipo VARCHAR(8) NOT NULL, uid VARCHAR(32) NOT NULL, creado TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (tipo, uid))");
}

(async () => {
  for (let i = 1; ; i++) {
    try { await migrar(); break; }
    catch (e) { if (i >= 30) throw e; console.log(`Esperando a MySQL (${e.code || e.message})…`); await new Promise((r) => setTimeout(r, 2000)); }
  }
  app.listen(PORT, () => console.log(`Red Confidant en http://localhost:${PORT} (www: ${WWW})`));
  tududi.iniciar();
})();
