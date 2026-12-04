# Pacto Rojo para Android

Proyecto Capacitor listo para generar el APK. La app está en `www/index.html`.

## Opción A: sin instalar nada (GitHub)
1. Crea un repositorio en github.com y sube todo el contenido de esta carpeta (incluida `.github`).
2. Entra en la pestaña **Actions**, abre la ejecución «Compilar APK» y espera 3-5 minutos.
3. Descarga el artefacto **pacto-rojo-apk**: dentro está `app-debug.apk`.

## Opción B: en tu computadora
Requisitos: Node 20+, JDK 17 y Android Studio (o el SDK de Android).
```
npm install
npx cap add android
npx cap sync android
cd android && ./gradlew assembleDebug
```
El APK queda en `android/app/build/outputs/apk/debug/app-debug.apk`.
También puedes hacer `npx cap open android` y usar Build > Build APK(s).

## Instalar en el celular
Pasa el APK al teléfono, ábrelo y permite «instalar apps de origen desconocido» cuando Android lo pida.

## Notas
- Los datos se guardan en el almacenamiento local de la app y no se sincronizan entre dispositivos.
- Este APK es de depuración. Para publicar en Google Play hace falta generar un AAB firmado.
- Las fuentes se cargan de Google Fonts; sin internet se usan fuentes del sistema.

## Correrla en tu computadora con MySQL (Docker)
```
docker compose up -d --build     # arranca la app y MySQL
docker compose down              # la detiene (los datos se conservan)
docker compose down -v           # la detiene y BORRA la base de datos
```
- App: http://127.0.0.1:8080
- MySQL: `127.0.0.1:3307`, base `pacto_rojo`, usuario `pacto`, contraseña `pacto`
  (se cambian con las variables `MYSQL_PASSWORD` y `MYSQL_ROOT_PASSWORD`).
- Tablas: `areas`, `habitos`, `habito_hechos` (un renglón por día cumplido), `tareas`,
  `recompensas`, `registro` y `ajustes` (puntos, idioma). Esquema en `db/init.sql`.
- La app guarda cada cambio en MySQL a través de `server/server.js` (`GET/PUT /api/state`).
  Si la API no responde (por ejemplo, en el APK de Android) sigue funcionando con el
  almacenamiento local del navegador.
- Si la base está vacía, el navegador sube los datos que ya tenía guardados.

## Sincronización con Tududi
Pon en `.env` (junto a `docker-compose.yml`):
```
TUDUDI_URL=http://192.168.1.222:3002
TUDUDI_TOKEN=tt_...            # Tududi > Perfil > API Keys
TUDUDI_AREA=Trabajo            # área para las tareas cuyo proyecto no se llama como ninguna área
TUDUDI_SYNC_MIN=2              # cada cuántos minutos
```
- Las tareas pendientes de Tududi aparecen en la app (etiqueta «Tududi»).
- Las tareas creadas en la app se crean en Tududi, en el proyecto que se llame como su área (o en la bandeja).
- Completar, reabrir, renombrar y cambiar la fecha viaja en los dos sentidos. Completar en Tududi también da XP y puntos.
- Si borras o cancelas una tarea pendiente en Tududi, desaparece de la app. **Para borrar una tarea vinculada, bórrala en Tududi**
  (si la borras solo en la app, vuelve a aparecer en la siguiente sincronización).
- Los hábitos no se sincronizan, solo las tareas. Activa la sincronización en un solo servidor.
