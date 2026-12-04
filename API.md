# API de Red Confidant

Base: `http://<servidor>:8080/api/v1` · JSON · fechas `AAAA-MM-DD` en la zona horaria `TZ` del contenedor.

Completar algo por la API aplica las mismas reglas que la app: XP con bonus de racha, subida de nivel del área, +1 punto por completar y +10 por cada nivel. La app abierta se actualiza sola en unos 15 s.

## Autenticación
Si defines `API_TOKEN` en `.env`, todas las rutas `/api/v1` lo exigen:
```
Authorization: Bearer <API_TOKEN>      (o bien)      X-API-Key: <API_TOKEN>
```

## Identificar cosas
Donde dice `:id` puedes usar el **id** o el **título exacto** (sin distinguir mayúsculas ni acentos, codificado en la URL).
`area` acepta el id o el nombre del área (`"salud"`, `"Finanzas"`…).

## Rutas
| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/hoy` | Puntos, hábitos que tocan hoy y tareas pendientes (vencidas, de hoy y sin fecha) |
| GET | `/areas` | Áreas con nivel y XP |
| GET | `/habitos` | Hábitos con racha y si están hechos hoy |
| GET | `/tareas?estado=pendiente\|hecha` | Tareas |
| GET | `/recompensas` | Puntos y recompensas |
| POST | `/areas` | `{ "nombre", "arcano"? }` |
| POST | `/habitos` | `{ "titulo", "area", "dias"?, "xp"? }` · `dias`: `"todos"` (defecto), `"semana"`, `"finde"`, `"L,X,V"` o `[0..6]` (0 = lunes) · `xp` 5–100, defecto 15 |
| POST | `/tareas` | `{ "titulo", "area", "fecha"?, "xp"?, "padre"? }` · `xp` defecto 20 · con `padre` (id o título de otra tarea) se crea como **subtarea** (área heredada, 5 XP) |
| POST | `/recompensas` | `{ "titulo", "costo", "descripcion"? }` |
| POST | `/habitos/:id/completar` | Marca hoy (o `{ "fecha" }` de un día pasado) |
| DELETE | `/habitos/:id/completar?fecha=` | Desmarca |
| POST | `/tareas/:id/completar` | Completa la tarea |
| DELETE | `/tareas/:id/completar` | La vuelve a pendiente |
| POST | `/recompensas/:id/canjear` | Canjea si te alcanzan los puntos |
| DELETE | `/habitos/:id`, `/tareas/:id`, `/recompensas/:id` | Borra (una tarea se borra con sus subtareas; si está vinculada, también en Tududi) |

Errores: `400` datos inválidos · `401` token · `404` no existe · `409` ya hecho, sin puntos o base vacía.

## Ejemplos
```bash
U=http://192.168.1.222:8080/api/v1
T="Authorization: Bearer $API_TOKEN"

# Nueva tarea con fecha
curl -H "$T" -H "Content-Type: application/json" \
  -d '{"titulo":"Pagar internet","area":"Finanzas","fecha":"2026-12-10"}' $U/tareas

# Nuevo hábito de lunes a viernes
curl -H "$T" -H "Content-Type: application/json" \
  -d '{"titulo":"Leer 20 min","area":"Mente","dias":"semana","xp":15}' $U/habitos

# Completar por título
curl -H "$T" -X POST "$U/habitos/Leer%2020%20min/completar"

# Qué me falta hoy
curl -H "$T" $U/hoy
```

Respuesta al completar:
```json
{ "xp_ganada": 15, "racha": 4, "bonus_racha_pct": 15, "puntos": 63,
  "area": { "nombre": "Mente", "nivel": 3, "xp": 20, "xp_siguiente": 100 },
  "subio_nivel": false, "niveles_subidos": 0 }
```

## Tududi
| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/tududi` | Estado de la sincronización (última vez, error, resumen) |
| POST | `/tududi/sync` | Sincroniza ahora |
