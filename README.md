# FINPRO — Control de gastos del hogar

Aplicación web para gestionar las finanzas personales y familiares: presupuesto por categoría, movimientos (gastos e ingresos), miembros de la familia, gastos hormiga, reportes y panel de administración.

**Stack:** Node.js + Express · PostgreSQL en Supabase para despliegues con `SUPABASE_URL` y `SUPABASE_ANON_KEY`; SQLite local continúa disponible cuando no se configuran · Frontend en React, TypeScript, Vite y Chart.js. El prototipo original se conserva en `legacy/FINPRO.original.html`.

## 1. Requisitos

- **Node.js 22.13 o superior** (`node -v`; recomendado la versión LTS actual) y npm.
- Node 22 incluye SQLite para el modo local. El despliegue usa Supabase PostgreSQL y requiere las dos variables descritas abajo.

## 2. Instalación

```bash
cd FINPRO
npm ci
npm --prefix client ci
cp .env.example .env        # en Windows: copy .env.example .env
```

Edita `.env` para elegir el modo y la URL pública. Con las variables de Supabase configuradas, FINPRO utiliza Supabase Auth y PostgreSQL; sin ellas conserva el modo SQLite local.

## 3. Base de datos

En modo SQLite local, al iniciar el servidor se crea `data/finpro.db`; las migraciones locales están en `server/db/migrations/` y `npm run migrate` las ejecuta por separado. Para Supabase, revisa primero el esquema ya existente y aplica solo migraciones verificadas como pendientes.

El esquema Supabase contiene `profiles`, `households`, `household_members`, `family_members`, `categories`, `incomes`, `expenses` y `budgets`. La vista `transactions` unifica ingresos y gastos. Los montos se guardan en centavos. RLS permite lectura a miembros activos del hogar; los miembros escriben sus propios movimientos y titulares/administradores administran la configuración y el hogar.

El historial de migraciones activo es lineal y reproducible: `202611240001`–`202611240008`, `202611260001_family_avatars`, `202611260002_transaction_page_rpc`, `202611260004_audit_logs`, `202611270001_shared_households`, `202611270002_personal_movements`, `202611270003_add_monthly_budget`, `202611300001_resilient_household_onboarding`, `202611300002_personal_finance` y `202611300003_household_assignment_members`. En una base nueva, ejecuta `supabase db reset` localmente para reconstruir el esquema desde cero o `supabase db push` en un proyecto remoto vacío. En una base ya existente, primero toma un respaldo, ejecuta los `supabase/verification/preflight*.sql` de solo lectura y compara el resultado; después reconcilia una sola vez las versiones que ya estén aplicadas con `supabase migration repair` y ejecuta `supabase db push`. Finalmente, vuelve a ejecutar los preflight y las pruebas de humo de staging. Nunca marques una migración como aplicada sin comprobar que sus objetos ya existen y coinciden con el SQL versionado.

Si ya hay usuarios de Auth sin una fila en `household_members`, aplica primero la migración y ejecuta una sola vez [`supabase/repair/repair_orphaned_households.sql`](supabase/repair/repair_orphaned_households.sql) en el SQL Editor. El script es idempotente: repara todos los usuarios huérfanos, vuelve a crear el trigger de Auth y al final consulta el estado de `nicolasandresrojas1804@gmail.com`. No desactiva RLS ni requiere una clave `service_role` en la aplicación.
Las migraciones `001`–`008` documentan el esquema inicial y sus cambios. En un proyecto existente, compara primero el esquema real con las consultas de solo lectura `supabase/verification/preflight.sql`, `supabase/verification/preflight_006_008.sql` y `supabase/verification/preflight_shared_households.sql`. No vuelvas a ejecutar migraciones ya registradas ni uses `supabase db push` hasta reconciliar el historial.

### Paginación de movimientos en Supabase

La migración [202611260002_transaction_page_rpc.sql](supabase/migrations/202611260002_transaction_page_rpc.sql) aplica en PostgreSQL los filtros, el orden, la paginación y los totales del listado compartido. Conserva las políticas RLS. Comprueba su estado con [preflight_202611260002.sql](supabase/verification/preflight_202611260002.sql).

### Hogares compartidos en Supabase

Prueba los cambios con una instancia local de Supabase o un proyecto de ensayo. En una base existente, confirma que estén aplicadas las migraciones `202611240001` a `202611240008` y `202611260001_family_avatars.sql`. Comprueba que `household_members` conserve `UNIQUE (user_id)`, que la vista `transactions` use `security_invoker` y que las políticas y funciones coincidan con las migraciones del repositorio. Si ya existe `household_invitations` o se aplicó parte de la 009 aplazada, reconcilia esa variante antes de continuar.

Aplica manualmente, en este orden, las migraciones pendientes de `supabase/migrations/`. El arranque de FINPRO no ejecuta estas migraciones.

1. [202611270001_shared_households.sql](supabase/migrations/202611270001_shared_households.sql) cambia el alta para que las cuentas nuevas elijan su hogar y agrega códigos, solicitudes y recuperación de hogares anteriores. Conserva una membresía por cuenta.
2. [202611270002_personal_movements.sql](supabase/migrations/202611270002_personal_movements.sql) actualiza la vista, la edición atómica y las políticas RLS para separar los movimientos personales de los compartidos. Los movimientos existentes siguen asociados a sus hogares y su autor visible se completa con el nombre del perfil asociado.
3. [202611270003_add_monthly_budget.sql](supabase/migrations/202611270003_add_monthly_budget.sql) agrega el presupuesto mensual global y lo restablece a cero al borrar los datos del hogar. Verifica la columna y la función de restablecimiento con [preflight_202611270003.sql](supabase/verification/preflight_202611270003.sql).

El archivo histórico en `supabase/deferred/` queda reemplazado por las migraciones de hogares compartidos y movimientos personales. La 009 aplazada permitía varios hogares por cuenta y concedía acceso al canjear un código, sin revisión del administrador.

El aviso de Familia corresponde al error `PGRST202` de PostgREST al buscar `public.household_overview()`. Ejecuta la consulta de verificación en el proyecto de ensayo al que apunta `SUPABASE_URL`. Si `household_rpc_installed` devuelve `false` y `invitation_table_exists` también, revisa los prerrequisitos y aplica la primera migración pendiente. Si existe la tabla pero falta la función, compara las firmas y el historial antes de aplicar SQL. Si la función existe, comprueba `authenticated_can_execute_overview` y que `public` esté expuesto en la Data API. Si esos valores coinciden y persiste el error, puedes solicitar manualmente la actualización de la caché en ese proyecto con `NOTIFY pgrst, 'reload schema';`. Ambas migraciones ya envían ese aviso al confirmar la transacción.

Coordina las dos migraciones y la actualización del backend en una misma ventana de mantenimiento. La primera sustituye `wipe_own_household()` por `wipe_own_household(uuid, uuid)`. La segunda sustituye la firma de `update_transaction` que utiliza el backend anterior. La segunda rellena la columna de autor visible y puede bloquear las tablas de movimientos durante la transacción. Comprueba registro, inicio de sesión, avatares, reportes y el flujo con dos cuentas en el proyecto de ensayo.

La verificación incluye un inventario de firmas y columnas, incluso cuando faltan. Antes de la primera migración, los objetos de `base` y `avatars` deben coincidir con la estructura documentada. Si aparecen firmas de `deferred_009` o solo parte de `households`, revisa esa variante antes de aplicar. Tras la primera migración, las funciones de `households` deben existir y el rol `authenticated` debe poder usar las funciones públicas de la aplicación. Las funciones de `households_internal` son de uso interno. Después de la segunda migración, comprueba también `personal`. Las firmas antiguas de `wipe_own_household` y `update_transaction` se sustituyen en sus respectivas fases.

Una cuenta nueva puede crear un hogar o solicitar acceso en **Familia**. Quien tenga un hogar propio sin otros integrantes puede solicitar unirse a otro. Si se aprueba, su hogar anterior queda archivado con los datos originales. Después de salir del hogar compartido, debe recuperarlo desde **Familia** antes de solicitar acceso a otro. El sistema conserva un hogar archivado por cuenta, sin acceso a esos datos mientras esté en otro hogar. La titularidad de un hogar con integrantes se conserva al salir mediante un administrador activo. Solo el titular puede promover, degradar o retirar administradores. Un código caduca a las 24 horas, se consume al enviar una solicitud y se guarda como resumen criptográfico. Renovar el código invalida el anterior pendiente de uso y permite seguir revisando las solicitudes ya enviadas.

La confirmación de restablecimiento verifica la contraseña de la misma cuenta en Supabase Auth. El backend llama a la RPC con la sesión recién emitida y después solicita revocar solo esa sesión. PostgreSQL comprueba la sesión, el método de autenticación por contraseña, su vigencia de dos minutos y el rol en el hogar activo indicado. Cada sesión se consume una sola vez para restablecer. Una cuenta que acaba de iniciar sesión por contraseña y cumple esos requisitos también puede llamar directamente a la RPC sobre su hogar. Las membresías y los movimientos personales se conservan.

#### Preparación, respaldo y recuperación

1. Confirma la referencia del proyecto de FINPRO. Ejecuta los 24 bloques `SELECT` de [preflight_shared_households.sql](supabase/verification/preflight_shared_households.sql) en SQL Editor y guarda sus resultados en un lugar restringido. Si `migration_history_exists` es verdadero, ejecuta por separado `SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;`. Contrasta definiciones y permisos con el repositorio, pues el editor permite aplicar SQL sin registrar una versión. Revisa especialmente las firmas y dependencias antiguas, las políticas, las claves entrantes, los permisos sobre `auth.sessions` y `auth.mfa_amr_claims`, y los cuatro agregados de inconsistencias. Repite tamaño y bloqueos en la ventana de instalación. Ejecuta las consultas que escanean tablas grandes durante baja actividad.
2. Identifica un respaldo administrado o punto PITR recuperable, y registra su fecha UTC y el alcance confirmado del respaldo. Restaura primero en un proyecto independiente mediante la opción de clonación cuando esté disponible. Si usas respaldo lógico, conserva esquema y datos de la aplicación y verifica explícitamente que el respaldo protegido cubra Auth. El volcado predeterminado de la CLI excluye el esquema gestionado `auth`. Para una copia lógica sigue el procedimiento de Auth de Supabase y verifica que los usuarios y sus identidades estén incluidos. Restringe y cifra el respaldo, que puede contener hashes de contraseñas e identificadores de usuarios. [Respaldos de Supabase](https://supabase.com/docs/guides/platform/backups), [Restauración en otro proyecto](https://supabase.com/docs/guides/platform/clone-project), [Respaldo y restauración lógica](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).
3. Aísla el proyecto restaurado de Render y de las integraciones reales. Usa sus propias claves, redirecciones y credenciales de prueba. Revisa SMTP, OAuth, ganchos de Auth, webhooks y tareas programadas antes de usarlo. Comprueba si el proyecto limita a una sesión por usuario y si el gancho de JWT conserva `session_id` y `amr`. Prueba con cuentas autorizadas de ensayo que la sesión original siga activa tras confirmar un restablecimiento. Si la política de una sesión invalida la original, resuelve ese comportamiento antes de instalar.
4. En una copia sin escrituras concurrentes, exporta los resultados de [compare_household_migration_data.sql](supabase/verification/compare_household_migration_data.sql) antes de aplicar 001 y después de aplicar 002, antes de iniciar sesión o hacer pruebas funcionales. Usa la misma versión de PostgreSQL y zona horaria. Compara todos los recuentos y resúmenes por tabla y grupo. Comprueba por separado la nueva autoría y ejecuta otra vez el preflight. Los resúmenes omiten las columnas nuevas para comparar los valores anteriores. Verifica en ensayo la privacidad, el acceso de dos cuentas, los avatares y los permisos de restablecimiento. [Sesiones de Supabase Auth](https://supabase.com/docs/guides/auth/sessions), [Campos JWT](https://supabase.com/docs/guides/auth/jwt-fields).
5. Si 002 falla antes de confirmar, su transacción revierte y 001 sigue aplicada. Mantén la ventana de mantenimiento, guarda el error y comprueba con el preflight las firmas, permisos y columnas efectivas. Compara los datos con el respaldo. Corrige y prueba 002 en el proyecto aislado antes de reintentar únicamente esa migración. Si 002 confirmó y la verificación falla, conserva una copia del estado actual y evalúa una corrección hacia adelante o una restauración aislada con reconciliación de escrituras posteriores. Evita repetir 001, eliminar objetos o restaurar sobre producción como reacción automática.

La privacidad se elige al registrar el movimiento. Los movimientos personales usan COP y una categoría propia opcional. Están disponibles también sin hogar y quedan fuera de los presupuestos, estadísticas y exportaciones del hogar. En Familia, la lista de cuentas muestra nombres, avatares y roles. Los perfiles de gasto siguen disponibles para asignar movimientos a familiares que no usan FINPRO. El panel administrativo existente conserva el acceso a los correos de contacto de las cuentas del hogar para la recuperación de contraseña.

### Finanzas personales

[202611300002_personal_finance.sql](supabase/migrations/202611300002_personal_finance.sql) añade `personal_finance_settings`, con una fila por usuario y políticas de lectura y escritura limitadas al propietario. Guarda el presupuesto mensual, el límite de gasto hormiga y los presupuestos por categoría en centavos. Se aplica después de las migraciones del hogar. El presupuesto del hogar sigue en `households.monthly_budget_cents` y `budgets`. La migración concede el permiso de columna que faltaba para escribir el monto mensual del hogar, bajo la política que limita la edición a titulares y administradores.

El aviso de migración pendiente se activa si la tabla o alguna de sus columnas todavía falta en el esquema o en la caché de PostgREST. [preflight_202611300002.sql](supabase/verification/preflight_202611300002.sql) permite comprobar la tabla, las columnas y sus políticas sin leer presupuestos ni escribir datos. Al abrir el editor con la migración pendiente, un diálogo explica la indisponibilidad y permite reintentar. Los errores al guardar aparecen dentro del formulario para conservar los valores ingresados. Confirma el guardado con la fila devuelta por PostgreSQL.

Para llevar el cambio a un entorno existente, ejecuta primero la verificación de solo lectura y confirma que `202611270003_add_monthly_budget.sql` esté aplicada. Si falta la tabla, aplica `202611300002_personal_finance.sql` mediante el flujo de migraciones autorizado. La migración solicita que PostgREST recargue el esquema al confirmar la transacción. Si la tabla y las políticas ya coinciden con el repositorio, comprueba la caché de PostgREST antes de intentar ejecutar la migración de nuevo. Tras publicar la versión correspondiente, comprueba la escritura desde Configuración, vuelve a abrir el formulario tras recargar y verifica el cálculo en Resumen.

La prueba de navegador local reproduce el `503` con PostgREST en ejecución, aplica la migración al mismo clúster y comprueba la recarga de esquema. Después verifica el guardado, la edición, la recarga y la privacidad con dos cuentas.

**Resumen** usa meses calendario y COP en Supabase. En **Presupuesto personal** se configuran el límite global mensual, los presupuestos por categoría y el límite por gasto hormiga. Un límite global de cero usa la suma de las categorías. Un límite hormiga de cero conserva únicamente la clasificación de la categoría **Gastos Hormiga**. **Familia** conserva su período de corte y moneda del hogar. En **Reportes** se selecciona el contexto antes de exportar. **Mi perfil** descarga el JSON personal y **Configuración** descarga el del hogar. SQLite funciona como modo individual y los hogares compartidos requieren Supabase.

### Asignación a integrantes del hogar

[202611300003_household_assignment_members.sql](supabase/migrations/202611300003_household_assignment_members.sql) vincula cada cuenta activa del hogar con un perfil de asignación del mismo hogar. Se aplica después de las migraciones de hogares y movimientos personales. Los perfiles sin cuenta siguen disponibles y se conservan sus identificadores.

Si un perfil anterior representa a una persona que también tiene cuenta, un titular o administrador puede usar **Familia → Vincular cuenta**. El vínculo requiere confirmación explícita de la persona. La operación conserva el perfil anterior y, en una transacción, reasigna los movimientos del perfil automático al perfil vinculado. Los importes, la autoría y las fechas conservan sus valores. Los informes por autor siguen agrupando por quien registró el movimiento.

La migración `202611260004_audit_logs.sql` agrega eventos de auditoría autenticados por hogar. Se conserva el identificador histórico `202611260001_family_avatars.sql` para evitar duplicarlo en bases existentes.

Variables requeridas para el modo Supabase:

```bash
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_ANON_KEY=<publishable-key>
```

La clave publicable se usa solo desde el servidor y se combina con sesiones Supabase Auth en cookies `httpOnly`. Nunca configures `service_role` ni una clave `secret` en la aplicación. Supabase envía los correos de confirmación y recuperación; configura las URL de redirección de Auth para los dominios local y desplegado.

## 4. Crear el primer administrador

En SQLite local, crea el primer administrador por consola:

```bash
npm run create-admin
# o, sin preguntas:
npm run create-admin -- --email admin@tu-correo.com --name "Administrador"
```

Te pedirá la contraseña (mínimo 8 caracteres, con letras y números). Si el correo ya existe como usuario normal, lo convierte en administrador.

## 5. Iniciar la aplicación

```bash
npm start          # producción/uso normal
npm run dev        # recarga automática al editar el servidor
```

Con `npm start`, abre **http://localhost:3000**: el backend sirve el frontend ya construido. Con `npm run dev`, abre **http://localhost:5173**. En SQLite local puedes cargar datos de muestra; están desactivados cuando se usa Supabase.

### Google OAuth en desarrollo local

Para OAuth usa `npm run dev` y abre **http://localhost:5173**: Vite entrega el
frontend y reenvía `/api` a Express en el puerto 3000. El `.env` debe contener
`APP_URL=http://localhost:5173`, `GOOGLE_LOGIN_ENABLED=true` y mantener
`COOKIE_SECURE` sin definir (en desarrollo equivale a `false`). En Supabase
registra `http://localhost:5173/oauth-callback.html`,
`http://localhost:5173/auth-callback.html` y
`http://localhost:5173/**` como Redirect URLs, y registra
`http://localhost:5173` como origen autorizado en Google Cloud. Vite usa
estrictamente el puerto 5173 para impedir que un cambio automático de puerto
invalide OAuth.

Si prefieres probar el artefacto de producción localmente, ejecuta
`npm run build && npm start`, abre **http://localhost:3000** y cambia
temporalmente `APP_URL` junto con las URLs autorizadas a `http://localhost:3000`.
No mezcles ambos modos.

### Sustentación local con SQLite

Ejecuta estos comandos desde la raíz en PowerShell. Instala las dependencias una vez y conserva el archivo temporal si quieres repetir la sesión con los mismos datos ficticios.

```powershell
npm ci
npm --prefix client ci
npm run build
$env:NODE_ENV = 'development'
$env:PORT = '4178'
$env:APP_URL = 'http://127.0.0.1:4178'
$env:DATABASE_PATH = Join-Path $env:TEMP 'finpro-sustentacion-v1.db'
$env:SUPABASE_URL = ''
$env:SUPABASE_ANON_KEY = ''
$env:GOOGLE_LOGIN_ENABLED = 'false'
$env:ALLOW_REGISTRATION = 'true'
$env:COOKIE_SECURE = 'false'
$env:SMTP_HOST = ''
$env:RATE_LIMIT_REDIS_URL = ''
$env:REDIS_URL = ''
node -e 'const c = require("./server/config"); if (c.useSupabase || c.smtp.enabled || c.redisUrl) throw new Error("El ensayo requiere SQLite y servicios locales"); require("./server/app").createApp().listen(c.port, "127.0.0.1", () => console.log(c.appUrl));'
```

Abre [FINPRO local](http://127.0.0.1:4178/login) y comprueba [el estado de la API](http://127.0.0.1:4178/api/health). Registra una cuenta con un correo ficticio `@example.test`. Para volver a empezar, usa otra cuenta o cambia el nombre del archivo SQLite.

**Guion de cuatro minutos**

1. **0:00–0:45**. Inicia sesión, registra un ingreso de $1.200.000 y un gasto de $120.000 en Alimentación. Abre Resumen y muestra los totales.
2. **0:45–1:30**. En Configuración fija $600.000 de presupuesto mensual y $200.000 para Alimentación. Vuelve a Resumen y muestra el 20 % de consumo mensual y el 60 % de la categoría.
3. **1:30–2:30**. En Deudas configura BBVA Colombia con corte el 15 y pago el 25 para Tarjeta de crédito. Configura también Crédito con pago el 18. Registra una compra de $240.000 en tres cuotas fechada el primer día del mes y verifica el primer pago el 25.
4. **2:30–3:30**. Registra una deuda manual de Crédito de $60.000 con fecha del primer día. Abre el historial de BBVA y muestra Crédito y Tarjeta de crédito por separado. Abona $20.000 a la tarjeta y comprueba que pasa de $80.000 a $60.000 por pagar este mes.
5. **3:30–4:00**. Abre Reportes y descarga el PDF del período.

SQLite cubre el recorrido financiero completo sin conexión. Para hogares compartidos, invitaciones y recuperación por correo de Supabase, usa la instancia local con GoTrue y PostgREST que se describe en Pruebas.

## 6. Recuperación de contraseña y correo (servicio externo)

En SQLite, sin SMTP configurado el enlace de recuperación se imprime en la consola (útil en desarrollo). En Supabase, la confirmación de cuenta y la recuperación usan el servicio de correo de Supabase. Añade `http://localhost:5173/auth-callback.html` (y su equivalente HTTPS de producción) a **Authentication → URL Configuration → Redirect URLs**. Este callback elimina los tokens de la URL, establece solo cookies `httpOnly` y después dirige a la aplicación o al cambio de contraseña. Para producción con SQLite configura SMTP en `.env`:

```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=tu_correo@gmail.com
SMTP_PASS=tu_contraseña_de_aplicación
MAIL_FROM="FINPRO <tu_correo@gmail.com>"
APP_URL=https://tu-dominio.com
```

Estas credenciales las debes aportar tú; el proyecto no incluye ninguna.

## 7. Pruebas

```bash
npm test
npx playwright install chromium
npm run test:e2e
```

Pruebas automáticas (base de datos SQLite en memoria y pruebas de contrato Supabase): registro, login y bloqueo por intentos, sesiones/logout, recuperación de contraseña, CSRF y cabeceras de seguridad, aislamiento entre usuarios, roles/administración, CRUD, filtros, paginación, reportes, exportación CSV y protecciones de movimientos y cuentas. Ejecuta `npm test` para obtener el total actual. Las pruebas de contrato no sustituyen las pruebas contra un proyecto Supabase de ensayo.

En una base aislada de ensayo con las migraciones aplicadas, ejecuta [shared_households_test.sql](supabase/verification/shared_households_test.sql) con el rol del editor SQL. Simula varias identidades autenticadas, comprueba RLS y revierte las cuentas y datos de prueba al terminar.

El [ejecutor local](supabase/verification/run_shared_households_local.cjs) usa PostgreSQL en memoria mediante PGlite y compara datos ficticios antes y después de actualizar. Con PGlite 0.6.1 instalado bajo `node_modules/.finpro-pg-check`, ejecuta `node supabase/verification/run_shared_households_local.cjs node_modules/.finpro-pg-check`. Ese proceso no lee las variables de conexión de FINPRO.

Para verificar escrituras atómicas, pagos concurrentes, RLS y gastos recurrentes en PostgreSQL, ejecuta
`node supabase/verification/run_phase4_local.cjs "C:/tools/postgresql-17.12/bin"`.
El ejecutor crea y detiene un clúster temporal en loopback con datos sintéticos. Para probar también las rutas HTTP sobre PostgREST, añade la ruta a `postgrest.exe` como segundo argumento.

Para ejecutar la prueba de navegador en Windows, el [lanzador local](supabase/verification/start_households_browser_local.ps1) acepta los binarios de PostgreSQL 17.12, GoTrue, PostgREST y Chrome o Edge. Crea un clúster vacío, levanta los servicios en loopback, instala las migraciones en ese clúster y abre dos sesiones separadas de navegador. Usa confirmación automática del correo como parte de la prueba. Los procesos se detienen al finalizar.

Compila el cliente con `npm run build` antes de ejecutar el lanzador. La prueba abre la interfaz React antes y después de aplicar las dos migraciones.

```powershell
npm.cmd install --prefix node_modules/.finpro-e2e-browser --no-audit --no-fund playwright-core
pwsh -NoProfile -File supabase/verification/start_households_browser_local.ps1 `
  -PostgreSQLBin 'C:/tools/postgresql-17.12/bin' `
  -AuthExecutable 'C:/tools/gotrue/auth.exe' `
  -PostgRESTExecutable 'C:/tools/postgrest/postgrest.exe' `
  -BrowserExecutable 'C:/Program Files/Google/Chrome/Application/chrome.exe' `
  -PlaywrightPrefix 'node_modules/.finpro-e2e-browser'
```

Para verificar también la aplicación con Supabase Auth y el navegador, inicia FINPRO apuntando únicamente a la instancia de ensayo y abre dos perfiles de navegador separados.

1. Registra y confirma las cuentas A y B. Inicia sesión con cada una. En **Familia**, A crea el hogar y genera un código. Verifica que B siga sin acceso a la información del hogar antes de solicitarlo y mientras esté pendiente.
2. B ingresa el código. A aprueba la solicitud. Vuelve a la ventana de B y verifica que la lista de integrantes y el hogar se actualicen. Prueba un código inventado y un código ya utilizado desde una cuenta sin membresía. Genera dos códigos consecutivos para comprobar que el primero queda invalidado. El caso de expiración está incluido en la prueba SQL.
3. B registra un gasto compartido, un ingreso compartido y un movimiento personal. A ve los dos compartidos con el nombre de B en **Movimientos** y comprueba sus totales en **Resumen** y **Reportes**. En la pestaña **Personales**, únicamente B ve su movimiento. Comprueba que la cuenta B no pueda administrar permisos y que no pueda pedir acceso a otro hogar sin salir del actual.
4. A quita a B del hogar. Verifica que B conserve su movimiento personal y pierda acceso al historial compartido, y que A siga viendo los dos movimientos compartidos con su autor. Para comprobar el aislamiento desde una cuenta ajena, crea una tercera cuenta o usa la cuenta B después de retirarla.

## 8. Funcionalidades

- **Cuentas:** registro, login, logout, recuperar y cambiar contraseña, editar perfil, cerrar otras sesiones, eliminar cuenta. En Supabase, la eliminación se bloquea si la cuenta conserva movimientos atribuidos o es el último integrante activo; se debe conservar la cuenta o transferir titularidad primero. Páginas privadas protegidas en servidor.
- **Resumen:** disponible del presupuesto, barra de composición del gasto con marca de alerta, alertas (presupuesto, categorías excedidas, gastos hormiga), gasto diario, últimos movimientos.
- **Movimientos:** crear/editar/eliminar; búsqueda, filtros (tipo, categoría, miembro, período/todo), orden, paginación, exportar CSV.
- **Familia:** en modo Supabase, hogar, integrantes con cuenta, invitaciones, solicitudes y administración de roles. Los perfiles de asignación de gastos conservan sus avatares, porcentajes y gráfico. Al eliminar un perfil de asignación, sus movimientos se conservan «sin asignar». Retirar una cuenta conserva la autoría de sus movimientos históricos.
- **Avatares:** selector de 20 retratos ilustrados con vista previa y accesorios ajustados a cada personaje. Los personajes humanos ofrecen una ilustración editable para personalizar rostro, cabello, expresión y ropa. Cada avatar se guarda por separado en `profiles.avatar` o `family_members.avatar`; las políticas RLS existentes siguen delimitando el perfil propio y el hogar. Antes de desplegar esta versión con Supabase, revisa y aplica manualmente `supabase/migrations/202611260001_family_avatars.sql`; no se ejecuta automáticamente. En SQLite local la migración `server/db/migrations/002_member_avatars.sql` se aplica al iniciar.
- **Reportes:** evolución 6/12 meses, top categorías, tabla presupuesto vs. gasto con estado.
- **Configuración:** nombre del hogar, moneda, **día de corte** (mes financiero), presupuesto mensual global, umbral de alerta, límite de gasto hormiga, presupuestos y categorías (CRUD con reasignación), exportar CSV/JSON, borrar todos los datos (pide contraseña). El presupuesto mensual global es opcional: si queda en 0, el resumen conserva como límite la suma de las categorías.
- **Administración (rol admin):** lista/búsqueda de usuarios, cambiar rol, activar/desactivar, enviar enlace de recuperación, eliminar. El admin **no** puede ver los movimientos de otros usuarios. Protecciones: no auto-degradarse y siempre debe quedar un admin activo.
- **Interfaz:** tema claro/oscuro, responsive (barra inferior en móvil, riel en tablet), validación en vivo, toasts, diálogos accesibles.

## 9. Seguridad aplicada

- Contraseñas con **bcrypt** en SQLite; tokens de sesión SQLite guardados como hash SHA-256. Supabase Auth gestiona las credenciales y sus tokens se mantienen en cookies `httpOnly`, `SameSite=Lax`, `Secure` en producción.
- Bloqueo temporal tras 5 intentos fallidos + límite de peticiones en rutas de autenticación; respuestas que no revelan si un correo existe.
- Validación con **zod** en el backend y validación equivalente en el frontend.
- En SQLite, las consultas separan datos por `user_id`; en Supabase, el hogar activo y RLS controlan el acceso por integrante y rol. El servidor usa la clave publicable con el token de sesión del usuario, nunca una clave `service_role`.
- CSRF: cabecera personalizada + comprobación de `Origin`. CSP estricta y demás cabeceras con **helmet**; librerías y fuentes servidas localmente (sin CDN). Todo texto dinámico se escapa en el frontend (anti-XSS). CSV protegido contra inyección de fórmulas.
- Errores sin filtrar detalles internos; `.env` fuera de Git; `.env.example` sin credenciales.

## 10. Estructura

```
server/  config · db (migraciones) · models · services · controllers · routes · middleware · validators · scripts
public/  login/register/forgot/reset/app.html · css/ · js/ (api, ui, utils, store, forms, charts, components/*, pages/*)
tests/   pruebas automáticas
legacy/  prototipo original (FINPRO.original.html)
```

## 11. Despliegue (notas)

Render: conecta el repositorio usando el blueprint `render.yaml` (build `npm ci --include=dev && npm --prefix client ci --include=dev && npm run build`, start `npm start`, comprobación `/api/health`, despliegue automático desactivado). Configura `NODE_ENV=production`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `GOOGLE_LOGIN_ENABLED=true` y `TRUST_PROXY=1`; usa la clave publicable o anon, nunca `service_role` ni `secret`. `APP_URL` usa `RENDER_EXTERNAL_URL` automáticamente y solo hace falta definirla si se usa un dominio propio. El servidor falla al arrancar en producción si faltan las variables Supabase, evitando SQLite efímero. En Supabase Auth, permite el dominio HTTPS de Render y las rutas `/app`, `/reset`, `/oauth-callback.html` y `/auth-callback.html`; revisa confirmación de correo y SMTP antes de habilitar el servicio. SQLite no es persistente entre despliegues de Render y no debe usarse como base de producción.

Variables opcionales de la aplicación: `SESSION_TTL_DAYS`, `COOKIE_SECURE`, `TRUST_PROXY`, `ALLOW_REGISTRATION` y `PORT`. `DATABASE_PATH` y las variables SMTP de la aplicación se usan para el modo SQLite; en producción Supabase Auth administra confirmación y recuperación de correo.
