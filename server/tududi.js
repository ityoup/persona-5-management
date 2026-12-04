// Sincronización bidireccional con Tududi (https://tududi.com): TAREAS, SUBTAREAS y HÁBITOS.
//
// Tareas y subtareas
//  - Pendientes de Tududi -> aparecen en la app (área = la que se llama como su proyecto, o TUDUDI_AREA).
//    Sus subtareas (pendientes y hechas) aparecen debajo, en cascada.
//  - Nuevas en la app      -> se crean en Tududi (subtareas incluidas, bajo su tarea padre).
//  - Completar/reabrir, título y fecha viajan en ambos sentidos (si cambiaron los dos lados, gana Tududi).
//  - Borrar en la app      -> se borra en Tududi (tabla tududi_borrar).
//  - Borrar en Tududi      -> se borra en la app (la XP ya ganada se conserva).
//  - Cancelada/archivada en Tududi -> se quita de la app si estaba pendiente.
// Hábitos
//  - Se crean, renombran y borran en ambos sentidos (mismo nombre = se vinculan, no se duplican).
//  - Los días marcados de los últimos 30 días se sincronizan en ambos sentidos; marcar en Tududi da XP aquí.
//  - Al importar un hábito de Tududi se trae su historial reciente sin XP retroactiva.
// Configuración: TUDUDI_URL, TUDUDI_TOKEN, TUDUDI_AREA (defecto "Trabajo"), TUDUDI_AREA_HABITOS (defecto "Salud"),
//                TUDUDI_SYNC_MIN (defecto 5), TUDUDI_XP (defecto 20), TUDUDI_XP_SUB (defecto 5)
// Tududi limita a 100 peticiones cada 15 min: se cachean proyectos y completados de hábitos sin cambios,
// se respeta Retry-After (429) y, si algo falla a mitad, se guarda lo ya sincronizado para no duplicar.
const J = require("./juego");

const URL_BASE = (process.env.TUDUDI_URL || "").replace(/\/+$/, "");
const TOKEN = (process.env.TUDUDI_TOKEN || "").replace(/^Bearer\s+/i, "").trim();
const AREA_DEF = process.env.TUDUDI_AREA || "Trabajo";
const AREA_HAB = process.env.TUDUDI_AREA_HABITOS || "Salud";
const CADA_MIN = Math.max(1, +process.env.TUDUDI_SYNC_MIN || 5);
const SEPARACION_MS = 60000; // mínimo entre sincronizaciones disparadas por cambios en la app
const lim = (v, d) => Math.min(100, Math.max(5, +v || d));
const XP = lim(process.env.TUDUDI_XP, 20), XP_SUB = lim(process.env.TUDUDI_XP_SUB, 5), XP_HAB = 15;
const VENTANA = 30; // días de completados de hábitos que se sincronizan
const ST = { NOT_STARTED: 0, IN_PROGRESS: 1, DONE: 2, ARCHIVED: 3, WAITING: 4, CANCELLED: 5, PLANNED: 6 };
const ACTIVOS = [ST.NOT_STARTED, ST.IN_PROGRESS, ST.WAITING, ST.PLANNED];

const norm = (s) => String(s || "").trim().toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
const titulo = (s) => String(s || "").trim().slice(0, 60);
const fecha = (s) => (s ? String(s).slice(0, 10) : "");
const sig = (t, f) => `${titulo(t)}|${fecha(f)}`;
const fmtFecha = new Intl.DateTimeFormat("en-CA", { timeZone: J.TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const diaLocal = (iso) => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? fmtFecha.format(d) : J.hoy(); };

class NoExiste extends Error {}
class Limite extends Error { constructor(seg) { super(`Tududi: límite de peticiones alcanzado, reintento en ${seg} s`); this.seg = seg; } }
async function td(method, path, body) {
  const r = await fetch(`${URL_BASE}/api/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const txt = await r.text();
  if (r.status === 429) throw new Limite(Math.max(30, +(r.headers.get("retry-after") || r.headers.get("ratelimit-reset")) || 900));
  if (r.status === 404) throw new NoExiste(`Tududi ${method} ${path}: 404`);
  if (!r.ok) throw new Error(`Tududi ${method} ${path}: ${r.status} ${txt.slice(0, 200)}`);
  try { return txt ? JSON.parse(txt) : null; } catch { return null; }
}
const lista = (d, k) => (Array.isArray(d) ? d : (d && d[k]) || []);
const borrarRemoto = async (path) => { try { await td("DELETE", path); } catch (e) { if (!(e instanceof NoExiste)) throw e; } };

// Todas las tareas (todas las páginas) + sus subtareas aplanadas
async function universoTareas() {
  const todas = [];
  for (let off = 0; ; ) {
    const d = await td("GET", `tasks?status=all&limit=1000&offset=${off}`);
    const T = lista(d, "tasks");
    todas.push(...T);
    if (!d || !d.pagination || !d.pagination.hasMore || !T.length) break;
    off += T.length;
  }
  const porUid = new Map();
  for (const t of todas) porUid.set(t.uid, t);
  for (const t of todas) for (const s of t.subtasks || []) if (!porUid.has(s.uid)) porUid.set(s.uid, { ...s, _padreUid: t.uid });
  for (const t of porUid.values()) if (t.parent_task_id && !t._padreUid) {
    const p = todas.find((x) => x.id === t.parent_task_id); if (p) t._padreUid = p.uid;
  }
  return porUid;
}

module.exports = function tududi({ leer, guardar, conLock, lapidas }) {
  const activo = !!(URL_BASE && TOKEN);
  const estado = { activo, url: URL_BASE || null, cada_min: CADA_MIN, area_por_defecto: AREA_DEF, area_habitos: AREA_HAB, ultimo: null, ultimo_ok: null, error: null, ultimo_resumen: null };
  let corriendo = null, tPronto = null, pausaHasta = 0, inicio = 0;
  let cacheProy = { t: 0, v: null };
  const cacheComp = new Map(); // uid hábito -> { firma, m } completados ya leídos
  const firmaHab = (x) => `${x.habit_total_completions}|${x.habit_last_completion_at}|${x.updated_at}`;

  async function sincronizar() {
    if (!activo) throw new Error("Tududi no está configurado (TUDUDI_URL y TUDUDI_TOKEN).");
    if (corriendo) return corriendo;
    if (Date.now() < pausaHasta) return { omitido: `límite de Tududi; se reanuda a las ${new Date(pausaHasta).toLocaleTimeString("es-MX", { timeZone: J.TZ })}` };
    corriendo = (async () => {
      estado.ultimo = new Date().toISOString(); inicio = Date.now();
      try {
        // 0) Borrados hechos en la app -> borrarlos en Tududi
        let borradas_en_tududi = 0;
        for (const { tipo, uid } of await lapidas.pendientes()) {
          await borrarRemoto(tipo === "habit" ? `habits/${encodeURIComponent(uid)}` : `task/${encodeURIComponent(uid)}`);
          await lapidas.quitar(tipo, uid); borradas_en_tududi++;
        }
        // 1) Lee Tududi fuera del candado
        const hoy = J.hoy(), ini = J.addD(hoy, -VENTANA);
        if (!cacheProy.v || Date.now() - cacheProy.t > 30 * 60000) cacheProy = { t: Date.now(), v: lista(await td("GET", "projects"), "projects") };
        const proyectos = cacheProy.v;
        const [remotas, h] = await Promise.all([universoTareas(), td("GET", "habits")]);
        const habRem = lista(h, "habits");
        const compRem = new Map(); // uid hábito -> { fecha: idCompletado }
        await Promise.all(habRem.map(async (x) => {
          const cc = cacheComp.get(x.uid);
          if (cc && cc.firma === firmaHab(x) && cc.dia === hoy) { compRem.set(x.uid, { ...cc.m }); return; } // sin cambios en Tududi
          const q = `start_date=${J.addD(ini, -1)}T00:00:00.000Z&end_date=${J.addD(hoy, 1)}T23:59:59.999Z`;
          const C = lista(await td("GET", `habits/${encodeURIComponent(x.uid)}/completions?${q}`), "completions");
          const m = {};
          for (const c of C) { if (c.skipped) continue; const d = diaLocal(c.completed_at); if (d >= ini && d <= hoy && !(d in m)) m[d] = c.id; }
          compRem.set(x.uid, m); cacheComp.set(x.uid, { firma: firmaHab(x), dia: hoy, m: { ...m } });
        }));

        // 2) Aplica cambios con el estado bloqueado
        const r = await conLock(async () => {
          const S = await leer();
          if (!S || !S.areas.length) return { omitido: "base vacía" };
          const res = { importadas: 0, creadas_en_tududi: 0, completadas_aqui: 0, completadas_en_tududi: 0, reabiertas: 0, editadas_aqui: 0, editadas_en_tududi: 0, borradas_aqui: 0, borradas_en_tududi,
            habitos_importados: 0, habitos_creados_en_tududi: 0, habitos_vinculados: 0, dias_marcados_aqui: 0, dias_marcados_en_tududi: 0, dias_desmarcados: 0 };
          let cambio = false;
          const areaPorNombre = (n) => S.areas.find((a) => norm(a.nombre) === norm(n));
          const areaDe = (projectId, def) => {
            const pr = proyectos.find((x) => x.id === projectId);
            return (pr && areaPorNombre(pr.name)) || areaPorNombre(def) || S.areas[0];
          };
          const proyectoDe = (areaId) => {
            const a = S.areas.find((x) => x.id === areaId);
            const pr = a && proyectos.find((x) => norm(x.name) === norm(a.nombre));
            return pr ? pr.id : null;
          };
          const area = (id) => S.areas.find((v) => v.id === id);
          const patch = (uid, body) => td("PATCH", `task/${encodeURIComponent(uid)}`, body);
          let fallo = null;
          try {

          // ---------- TAREAS ----------
          const quitar = new Set();
          const idRemoto = new Map([...remotas.values()].map((t) => [t.uid, t.id]));
          const orden = [...S.tareas.filter((x) => !x.padre), ...S.tareas.filter((x) => x.padre)]; // padres primero
          for (const x of orden) {
            if (quitar.has(x.id)) continue;
            if (!x.tududi) { // A) creada en la app -> crear en Tududi
              if (x.hecha) continue;
              const body = { name: x.titulo, status: ST.NOT_STARTED };
              if (x.fecha) body.due_date = x.fecha;
              const padre = x.padre && S.tareas.find((v) => v.id === x.padre);
              if (padre && padre.tududi && idRemoto.has(padre.tududi)) body.parent_task_id = idRemoto.get(padre.tududi);
              else { const pid = proyectoDe(x.area); if (pid) body.project_id = pid; }
              const c = await td("POST", "task", body);
              const t = (c && (c.task || c)) || {};
              if (!t.uid) throw new Error("Tududi no devolvió el uid de la tarea creada");
              x.tududi = t.uid; x.tdHecha = 0; x.tdSig = sig(x.titulo, x.fecha);
              if (t.id) idRemoto.set(t.uid, t.id);
              res.creadas_en_tududi++; cambio = true;
              continue;
            }
            const t = remotas.get(x.tududi);
            if (!t) { // B) borrada en Tududi -> borrar aquí (con sus subtareas)
              quitar.add(x.id); S.tareas.forEach((v) => { if (v.padre === x.id) quitar.add(v.id); });
              res.borradas_aqui++; cambio = true; continue;
            }
            if (t.status === ST.CANCELLED || t.status === ST.ARCHIVED) {
              if (!x.hecha) { quitar.add(x.id); res.borradas_aqui++; cambio = true; }
              continue;
            }
            const rHecha = t.status === ST.DONE;
            if (x.hecha && !x.tdHecha) {                 // completada en la app
              if (!rHecha) await patch(x.tududi, { status: ST.DONE });
              x.tdHecha = 1; res.completadas_en_tududi++; cambio = true;
            } else if (!x.hecha && x.tdHecha) {          // desmarcada en la app
              if (rHecha) await patch(x.tududi, { status: ST.NOT_STARTED });
              x.tdHecha = 0; res.reabiertas++; cambio = true;
            } else if (x.hecha && x.tdHecha && !rHecha) { // reabierta en Tududi
              J.quitar(area(x.area), x.xpg || 0);
              if (x.pt) { S.puntos = Math.max(0, (S.puntos || 0) - 1); x.pt = 0; }
              x.hecha = null; x.tdHecha = 0; res.reabiertas++; cambio = true;
            } else if (!x.hecha && !x.tdHecha && rHecha) { // completada en Tududi -> XP aquí
              x.hecha = diaLocal(t.completed_at); x.xpg = x.xp; x.pt = 1; S.puntos = (S.puntos || 0) + 1;
              const a = area(x.area); if (a) J.ganar(S, a, x.xp);
              x.tdHecha = 1; res.completadas_aqui++; cambio = true;
            }
            const sApp = sig(x.titulo, x.fecha), sRem = sig(t.name, t.due_date);
            if (sRem !== x.tdSig) {                      // cambió en Tududi
              if (sRem !== sApp) { x.titulo = titulo(t.name); x.fecha = fecha(t.due_date); res.editadas_aqui++; }
              x.tdSig = sRem; cambio = true;
            } else if (sApp !== x.tdSig) {               // cambió solo en la app
              await patch(x.tududi, { name: x.titulo, due_date: x.fecha || null });
              x.tdSig = sApp; res.editadas_en_tududi++; cambio = true;
            }
          }
          if (quitar.size) S.tareas = S.tareas.filter((x) => !quitar.has(x.id));

          // C) Importar de Tududi lo que aún no está en la app
          const enApp = new Map(S.tareas.filter((x) => x.tududi).map((x) => [x.tududi, x]));
          const nueva = (t, areaId, padreId, xp) => {
            const hecha = t.status === ST.DONE;
            const x = { id: J.uid(), titulo: titulo(t.name), area: areaId, fecha: fecha(t.due_date), xp, hecha: hecha ? diaLocal(t.completed_at) : null, xpg: hecha ? 0 : null, pt: 0,
              creada: Date.now(), tududi: t.uid, tdHecha: hecha ? 1 : 0, tdSig: sig(t.name, t.due_date) };
            if (padreId) x.padre = padreId;
            S.tareas.push(x); enApp.set(t.uid, x); res.importadas++; cambio = true;
          };
          for (const t of remotas.values()) { // tareas principales pendientes
            if (t._padreUid || t.parent_task_id || enApp.has(t.uid)) continue;
            if (!ACTIVOS.includes(t.status) || t.habit_mode) continue;
            nueva(t, areaDe(t.project_id, AREA_DEF).id, null, XP);
          }
          for (const t of remotas.values()) { // subtareas de tareas que están en la app (pendientes y hechas)
            if (!t._padreUid || enApp.has(t.uid)) continue;
            if (t.status === ST.CANCELLED || t.status === ST.ARCHIVED) continue;
            const padre = enApp.get(t._padreUid);
            if (padre) nueva(t, padre.area, padre.id, XP_SUB);
          }

          // ---------- HÁBITOS ----------
          const remPorUid = new Map(habRem.map((x) => [x.uid, x]));
          const vinculados = new Set(S.habitos.filter((x) => x.tududi).map((x) => x.tududi));
          const quitarH = new Set();
          for (const hb of S.habitos) {
            if (!hb.tududi) { // vincular por nombre o crear en Tududi
              const igual = habRem.find((x) => !vinculados.has(x.uid) && norm(x.name) === norm(hb.titulo));
              if (igual) { hb.tududi = igual.uid; hb.tdSig = titulo(igual.name); hb.tdHechos = {}; vinculados.add(igual.uid); res.habitos_vinculados++; }
              else {
                const body = { name: hb.titulo, habit_mode: true, habit_target_count: 1, habit_frequency_period: "daily", habit_flexibility_mode: "flexible", recurrence_type: "daily" };
                const pid = proyectoDe(hb.area); if (pid) body.project_id = pid;
                const c = await td("POST", "habits", body);
                const nh = (c && (c.habit || c)) || {};
                if (!nh.uid) throw new Error("Tududi no devolvió el uid del hábito creado");
                hb.tududi = nh.uid; hb.tdSig = titulo(hb.titulo); hb.tdHechos = {}; vinculados.add(nh.uid);
                compRem.set(nh.uid, {}); remPorUid.set(nh.uid, nh); res.habitos_creados_en_tududi++;
              }
              cambio = true;
            }
            const rh = remPorUid.get(hb.tududi);
            if (!rh) { quitarH.add(hb.id); res.borradas_aqui++; cambio = true; continue; } // borrado en Tududi
            // Nombre
            const sApp = titulo(hb.titulo), sRem = titulo(rh.name);
            if (sRem !== hb.tdSig) { if (sRem !== sApp) { hb.titulo = sRem; res.editadas_aqui++; } hb.tdSig = sRem; cambio = true; }
            else if (sApp !== hb.tdSig) { await td("PUT", `habits/${encodeURIComponent(hb.tududi)}`, { name: hb.titulo }); hb.tdSig = sApp; res.editadas_en_tududi++; cambio = true; }
            // Días marcados (ventana de VENTANA días)
            const R = compRem.get(hb.tududi) || {}, T = hb.tdHechos || {}, nT = {};
            const dias = new Set([...Object.keys(hb.hechos), ...Object.keys(R), ...Object.keys(T)].filter((d) => d >= ini && d <= hoy));
            for (const d of [...dias].sort()) {
              const enA = !!hb.hechos[d], enR = d in R, enT = d in T;
              if (enA && enR) { nT[d] = R[d]; continue; }
              if (enA && !enR) {
                if (enT) { // desmarcado en Tududi
                  J.quitar(area(hb.area), hb.hechos[d]); delete hb.hechos[d];
                  if (hb.pk === d) { S.puntos = Math.max(0, (S.puntos || 0) - 1); hb.pk = null; }
                  res.dias_desmarcados++; cambio = true;
                } else { // marcado en la app
                  cacheComp.delete(hb.tududi);
                  const c = await td("POST", `habits/${encodeURIComponent(hb.tududi)}/complete`, { completed_at: d === hoy ? new Date().toISOString() : `${d}T12:00:00.000Z` });
                  const comp = c && (c.completion || c);
                  nT[d] = (comp && comp.id) || -1; res.dias_marcados_en_tududi++; cambio = true;
                }
              } else if (!enA && enR) {
                if (enT) { // desmarcado en la app
                  cacheComp.delete(hb.tududi);
                  await borrarRemoto(`habits/${encodeURIComponent(hb.tududi)}/completions/${R[d]}`);
                  res.dias_desmarcados++; cambio = true;
                } else { // marcado en Tududi -> XP aquí
                  const rr = J.racha(hb, J.addD(d, -1)) + 1, xp = Math.round(hb.xp * (1 + J.pctBon(rr) / 100));
                  if (d < hb.desde) hb.desde = d;
                  hb.hechos[d] = xp; S.puntos = (S.puntos || 0) + 1; if (d === hoy) hb.pk = d;
                  const a = area(hb.area); if (a) J.ganar(S, a, xp);
                  nT[d] = R[d]; res.dias_marcados_aqui++; cambio = true;
                }
              }
            }
            if (JSON.stringify(nT) !== JSON.stringify(T)) { hb.tdHechos = nT; cambio = true; }
          }
          if (quitarH.size) S.habitos = S.habitos.filter((x) => !quitarH.has(x.id));
          for (const rh of habRem) { // importar hábitos nuevos de Tududi (historial sin XP)
            if (vinculados.has(rh.uid)) continue;
            const R = compRem.get(rh.uid) || {}, fechas = Object.keys(R).sort();
            const hechos = {}; for (const d of fechas) hechos[d] = XP_HAB;
            S.habitos.push({ id: J.uid(), titulo: titulo(rh.name), area: areaDe(rh.project_id, AREA_HAB).id, dias: [0, 1, 2, 3, 4, 5, 6], xp: XP_HAB,
              desde: fechas[0] && fechas[0] < hoy ? fechas[0] : hoy, hechos, tududi: rh.uid, tdSig: titulo(rh.name), tdHechos: { ...R } });
            res.habitos_importados++; cambio = true;
          }
          } catch (e) { fallo = e; } // se guarda lo ya sincronizado antes de propagar el error

          if (cambio) await guardar(S, { checkRev: false, lapidas: false });
          if (fallo) { fallo.parcial = res; throw fallo; }
          return res;
        });
        estado.ultimo_ok = new Date().toISOString(); estado.error = null; estado.ultimo_resumen = r;
        const n = Object.values(r).filter((v) => typeof v === "number").reduce((s, v) => s + v, 0);
        if (n) console.log("Tududi:", JSON.stringify(Object.fromEntries(Object.entries(r).filter(([, v]) => v))));
        return r;
      } catch (e) {
        if (e instanceof Limite) pausaHasta = Date.now() + e.seg * 1000;
        estado.error = e.message; if (e.parcial) estado.ultimo_resumen = e.parcial;
        console.error("Tududi:", e.message);
        throw e;
      } finally { corriendo = null; }
    })();
    return corriendo;
  }

  return {
    estado: () => estado,
    sincronizar,
    // Tras un cambio en la app: sincroniza pronto, pero con al menos SEPARACION_MS entre sincronizaciones
    pronto() {
      if (!activo) return;
      clearTimeout(tPronto);
      tPronto = setTimeout(() => sincronizar().catch(() => {}), Math.max(10000, inicio + SEPARACION_MS - Date.now()));
    },
    iniciar() {
      if (!activo) { console.log("Tududi: desactivado (faltan TUDUDI_URL / TUDUDI_TOKEN)"); return; }
      console.log(`Tududi: sincronizando con ${URL_BASE} cada ${CADA_MIN} min`);
      setTimeout(() => sincronizar().catch(() => {}), 5000);
      setInterval(() => sincronizar().catch(() => {}), CADA_MIN * 60000);
    },
  };
};
