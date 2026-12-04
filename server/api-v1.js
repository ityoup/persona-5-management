// API REST para crear y completar cosas desde fuera de la app (scripts, n8n, atajos…).
// Documentación con ejemplos: API.md
const express = require("express");
const J = require("./juego");

class E extends Error { constructor(status, msg) { super(msg); this.status = status; } }

module.exports = function apiV1({ leer, guardar, conLock, tududi }) {
  const r = express.Router();
  const TOKEN = process.env.API_TOKEN || "";

  // Autenticación: si API_TOKEN está definido, se exige en "Authorization: Bearer <token>" o "X-API-Key"
  r.use((req, res, next) => {
    if (!TOKEN) return next();
    const h = req.get("authorization") || "";
    const t = h.startsWith("Bearer ") ? h.slice(7) : req.get("x-api-key");
    if (t === TOKEN) return next();
    res.status(401).json({ error: "Falta el token o es incorrecto (Authorization: Bearer <API_TOKEN>)" });
  });

  // Ejecuta una operación sobre el estado completo de forma serializada y guarda si cambió algo
  const op = (fn, { escribe = true } = {}) => async (req, res) => {
    try {
      const out = await conLock(async () => {
        const S = await leer();
        if (!S) throw new E(409, "La base de datos está vacía: abre la app una vez para crear los datos iniciales.");
        const resultado = await fn(S, req);
        if (escribe) await guardar(S, { checkRev: false });
        return resultado;
      });
      res.status(req.method === "POST" && out && out._creado ? 201 : 200).json(limpia(out));
    } catch (e) {
      if (!e.status) console.error(e);
      res.status(e.status || 500).json({ error: e.message || String(e) });
    }
  };
  const limpia = (o) => { if (o && o._creado) delete o._creado; return o; };

  // ---------- búsquedas ----------
  const norm = (s) => String(s || "").trim().toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
  function buscarArea(S, v) {
    if (v == null || v === "") throw new E(400, "Falta 'area' (id o nombre).");
    const a = S.areas.find((x) => x.id === v) || S.areas.find((x) => norm(x.nombre) === norm(v));
    if (!a) throw new E(404, `No existe el área '${v}'. Áreas: ${S.areas.map((x) => x.nombre).join(", ")}`);
    return a;
  }
  // Busca por id o por título exacto (sin distinguir mayúsculas ni acentos)
  function buscar(lista, v, que) {
    const x = lista.find((i) => i.id === v) || lista.find((i) => norm(i.titulo) === norm(v));
    if (!x) throw new E(404, `No existe ${que} '${v}'.`);
    return x;
  }
  const titulo = (v, n = 60) => { const s = String(v || "").trim().slice(0, n); if (!s) throw new E(400, "Falta 'titulo'."); return s; };
  const xpVal = (v, def) => { if (v == null) return def; const n = Math.round(+v); if (!(n >= 5 && n <= 100)) throw new E(400, "'xp' debe estar entre 5 y 100."); return n; };
  const fecha = (v, def) => { if (v == null || v === "") return def; if (!J.fechaOk(v)) throw new E(400, "La fecha debe ser AAAA-MM-DD."); return v; };

  // ---------- vistas ----------
  const vArea = (a) => ({ id: a.id, nombre: a.nombre, arcano: a.arcano, nivel: a.nivel, xp: a.xp, xp_siguiente: a.nivel >= 10 ? null : J.umb(a) });
  const nomArea = (S, id) => (S.areas.find((a) => a.id === id) || {}).nombre || null;
  const vHab = (S, h) => { const k = J.hoy(); return { id: h.id, titulo: h.titulo, area: nomArea(S, h.area), area_id: h.area, dias: h.dias, xp: h.xp, toca_hoy: J.toca(h, k), hecho_hoy: !!h.hechos[k], racha: J.racha(h) }; };
  const vTarea = (S, x) => ({ id: x.id, titulo: x.titulo, area: nomArea(S, x.area), area_id: x.area, fecha: x.fecha || null, xp: x.xp, hecha: x.hecha || null,
    padre: x.padre || null, tududi: x.tududi || null, subtareas: S.tareas.filter((v) => v.padre === x.id).map((v) => ({ id: v.id, titulo: v.titulo, hecha: v.hecha || null })) });
  const vRec = (r) => ({ id: r.id, titulo: r.titulo, descripcion: r.desc || "", costo: r.costo, estado: r.estado });
  const efecto = (S, a, xp, ups) => ({ xp_ganada: xp, puntos: S.puntos, area: a ? vArea(a) : null, subio_nivel: ups > 0, niveles_subidos: ups });

  // ---------- lectura ----------
  r.get("/", (_q, res) => res.json({ ok: true, docs: "Ver API.md", zona_horaria: J.TZ, hoy: J.hoy() }));

  r.get("/hoy", op((S) => {
    const k = J.hoy();
    return {
      fecha: k, puntos: S.puntos || 0,
      habitos: S.habitos.filter((h) => J.toca(h, k)).map((h) => vHab(S, h)),
      tareas: S.tareas.filter((x) => !x.hecha && (!x.fecha || x.fecha <= k)).map((x) => ({ ...vTarea(S, x), vencida: !!x.fecha && x.fecha < k })),
    };
  }, { escribe: false }));

  r.get("/areas", op((S) => S.areas.map(vArea), { escribe: false }));
  r.get("/habitos", op((S) => S.habitos.map((h) => vHab(S, h)), { escribe: false }));
  r.get("/tareas", op((S, q) => {
    const e = q.query.estado; // pendiente | hecha | (todas)
    return S.tareas.filter((x) => (e === "pendiente" ? !x.hecha : e === "hecha" ? !!x.hecha : true)).map((x) => vTarea(S, x));
  }, { escribe: false }));
  r.get("/recompensas", op((S) => ({ puntos: S.puntos || 0, recompensas: S.recompensas.map(vRec) }), { escribe: false }));

  // ---------- crear ----------
  r.post("/areas", op((S, q) => {
    const b = q.body || {}, nombre = String(b.nombre || "").trim().slice(0, 30);
    if (!nombre) throw new E(400, "Falta 'nombre'.");
    const a = { id: J.uid(), nombre, arcano: b.arcano || "El Loco", nivel: 1, xp: 0 };
    S.areas.push(a);
    return { ...vArea(a), _creado: true };
  }));

  r.post("/habitos", op((S, q) => {
    const b = q.body || {}, a = buscarArea(S, b.area), dias = J.parseDias(b.dias);
    if (!dias) throw new E(400, "'dias' no es válido. Usa [0..6] (0 = lunes), \"todos\", \"semana\", \"finde\" o \"L,M,X,J,V,S,D\".");
    const h = { id: J.uid(), titulo: titulo(b.titulo), area: a.id, dias, xp: xpVal(b.xp, 15), hechos: {}, desde: J.hoy() };
    S.habitos.push(h);
    return { ...vHab(S, h), _creado: true };
  }));

  r.post("/tareas", op((S, q) => {
    const b = q.body || {};
    const padre = b.padre ? buscar(S.tareas.filter((v) => !v.padre), b.padre, "la tarea padre") : null; // subtarea
    const a = padre ? S.areas.find((v) => v.id === padre.area) : buscarArea(S, b.area);
    const x = { id: J.uid(), titulo: titulo(b.titulo), area: a.id, fecha: fecha(b.fecha, ""), xp: xpVal(b.xp, padre ? 5 : 20), hecha: null, creada: Date.now() };
    if (padre) x.padre = padre.id;
    S.tareas.push(x);
    return { ...vTarea(S, x), _creado: true };
  }));

  r.post("/recompensas", op((S, q) => {
    const b = q.body || {}, costo = Math.round(+b.costo || 20);
    if (!(costo >= 1 && costo <= 5000)) throw new E(400, "'costo' debe estar entre 1 y 5000.");
    const x = { id: J.uid(), titulo: titulo(b.titulo), desc: String(b.descripcion || "").slice(0, 240), costo, estado: "pendiente", t: Date.now() };
    S.recompensas.push(x);
    return { ...vRec(x), _creado: true };
  }));

  // ---------- completar / deshacer ----------
  r.post("/habitos/:id/completar", op((S, q) => {
    const h = buscar(S.habitos, q.params.id, "el hábito"), k = fecha((q.body || {}).fecha, J.hoy());
    if (k > J.hoy()) throw new E(400, "No puedes completar un día futuro.");
    if (!J.toca(h, k)) throw new E(400, `El hábito no toca el ${k} (días: ${h.dias.join(",")}, desde ${h.desde}).`);
    if (h.hechos[k]) throw new E(409, `Ya estaba completado el ${k}.`);
    const r0 = J.racha(h, J.addD(k, -1)) + 1, xp = Math.round(h.xp * (1 + J.pctBon(r0) / 100));
    const a = S.areas.find((x) => x.id === h.area);
    h.hechos[k] = xp; S.puntos = (S.puntos || 0) + 1;
    if (k === J.hoy()) h.pk = k;
    const ups = a ? J.ganar(S, a, xp) : 0;
    return { habito: vHab(S, h), fecha: k, racha: r0, bonus_racha_pct: J.pctBon(r0), ...efecto(S, a, xp, ups) };
  }));

  r.delete("/habitos/:id/completar", op((S, q) => {
    const h = buscar(S.habitos, q.params.id, "el hábito"), k = fecha(q.query.fecha, J.hoy());
    if (!h.hechos[k]) throw new E(409, `No estaba completado el ${k}.`);
    const a = S.areas.find((x) => x.id === h.area), xp = h.hechos[k];
    J.quitar(a, xp); delete h.hechos[k];
    if (h.pk === k) { S.puntos = Math.max(0, (S.puntos || 0) - 1); h.pk = null; }
    return { habito: vHab(S, h), xp_quitada: xp, puntos: S.puntos };
  }));

  r.post("/tareas/:id/completar", op((S, q) => {
    const x = buscar(S.tareas, q.params.id, "la tarea");
    if (x.hecha) throw new E(409, `Ya estaba completada (${x.hecha}).`);
    const a = S.areas.find((v) => v.id === x.area);
    x.hecha = J.hoy(); x.xpg = x.xp; x.pt = 1; S.puntos = (S.puntos || 0) + 1;
    const ups = a ? J.ganar(S, a, x.xp) : 0;
    return { tarea: vTarea(S, x), ...efecto(S, a, x.xp, ups) };
  }));

  r.delete("/tareas/:id/completar", op((S, q) => {
    const x = buscar(S.tareas, q.params.id, "la tarea");
    if (!x.hecha) throw new E(409, "La tarea no estaba completada.");
    J.quitar(S.areas.find((v) => v.id === x.area), x.xpg || 0);
    if (x.pt) { S.puntos = Math.max(0, (S.puntos || 0) - 1); x.pt = 0; }
    x.hecha = null;
    return { tarea: vTarea(S, x), puntos: S.puntos };
  }));

  r.post("/recompensas/:id/canjear", op((S, q) => {
    const x = buscar(S.recompensas, q.params.id, "la recompensa");
    if (x.estado !== "pendiente") throw new E(409, "Esa recompensa ya fue canjeada.");
    if ((S.puntos || 0) < x.costo) throw new E(409, `Te faltan ${x.costo - (S.puntos || 0)} puntos.`);
    x.estado = "canjeada"; x.fechaCanje = Date.now(); S.puntos -= x.costo;
    S.registro.push({ tipo: "canje", ti: x.titulo, t: Date.now() });
    return { recompensa: vRec(x), puntos: S.puntos };
  }));

  // ---------- borrar ----------
  r.delete("/habitos/:id", op((S, q) => { const h = buscar(S.habitos, q.params.id, "el hábito"); S.habitos = S.habitos.filter((x) => x !== h); return { borrado: h.id }; }));
  r.delete("/tareas/:id", op((S, q) => { const x = buscar(S.tareas, q.params.id, "la tarea"); S.tareas = S.tareas.filter((v) => v !== x && v.padre !== x.id); return { borrado: x.id }; }));
  r.delete("/recompensas/:id", op((S, q) => { const x = buscar(S.recompensas, q.params.id, "la recompensa"); S.recompensas = S.recompensas.filter((v) => v !== x); return { borrado: x.id }; }));

  // ---------- Tududi ----------
  r.get("/tududi", (_q, res) => res.json(tududi ? tududi.estado() : { activo: false }));
  r.post("/tududi/sync", async (_q, res) => {
    try { res.json({ ok: true, resumen: await tududi.sincronizar() }); }
    catch (e) { res.status(e.message.includes("no está configurado") ? 400 : 502).json({ error: e.message }); }
  });

  r.use((_q, res) => res.status(404).json({ error: "Ruta no encontrada. Ver API.md" }));
  return r;
};
