# FINPRO — Control de gastos del hogar

Aplicación web para gestionar las finanzas personales y familiares: presupuesto por categoría, movimientos (gastos e ingresos), miembros de la familia, gastos hormiga, reportes y panel de administración.

**Stack:** Node.js + Express · PostgreSQL en Supabase para despliegues con `SUPABASE_URL` y `SUPABASE_ANON_KEY`; SQLite local continúa disponible cuando no se configuran · Frontend en HTML/CSS/JavaScript (módulos ES, sin framework) · Chart.js. Se conservó la tecnología del prototipo original (JS vanilla + Chart.js); el prototipo original se guarda en `legacy/FINPRO.original.html`.

## 1. Requisitos

- **Node.js 22.13 o superior** (`node -v`; recomendado la versión LTS actual) y npm.
- Node 22 incluye SQLite para el modo local. El despliegue usa Supabase PostgreSQL y requiere las dos variables descritas abajo.

## 2. Instalación

```bash
cd FINPRO
npm install
cp .env.example .env        # en Windows: copy .env.example .env
```

Edita `.env` para elegir el modo y la URL pública. Con las variables de Supabase configuradas, FINPRO utiliza Supabase Auth y PostgreSQL; sin ellas conserva el modo SQLite local.

## 3. Base de datos

En modo SQLite local, al iniciar el servidor se crea `data/finpro.db`; las migraciones locales están en `server/db/migrations/` y `npm run migrate` las ejecuta por separado. Para Supabase, revisa primero el esquema ya existente y aplica solo migraciones verificadas como pendientes.

El esquema Supabase contiene `profiles`, `households`, `household_members`, `family_members`, `categories`, `incomes`, `expenses` y `budgets`. La vista `transactions` unifica ingresos y gastos. Los montos se guardan en centavos. RLS permite lectura a miembros activos del hogar; los miembros escriben sus propios movimientos y titulares/administradores administran la configuración y el hogar.

El historial de migraciones activo es lineal y reproducible: `202611240001`–`202611240008`, `202611260001_add_monthly_budget`, `202611260002_transaction_page_rpc`, `202611260003_family_avatars`, `202611260004_audit_logs` y `202611300001_resilient_household_onboarding`. En una base nueva, ejecuta `supabase db reset` localmente para reconstruir el esquema desde cero o `supabase db push` en un proyecto remoto vacío. En una base ya existente, primero toma un respaldo, ejecuta los `supabase/verification/preflight*.sql` de solo lectura y compara el resultado; después reconcilia una sola vez las versiones que ya estén aplicadas con `supabase migration repair` y ejecuta `supabase db push`. Finalmente, vuelve a ejecutar los preflight y las pruebas de humo de staging. Nunca marques una migración como aplicada sin comprobar que sus objetos ya existen y coinciden con el SQL versionado.

Si ya hay usuarios de Auth sin una fila en `household_members`, aplica primero la migración y ejecuta una sola vez [`supabase/repair/repair_orphaned_households.sql`](supabase/repair/repair_orphaned_households.sql) en el SQL Editor. El script es idempotente: repara todos los usuarios huérfanos, vuelve a crear el trigger de Auth y al final consulta el estado de `nicolasandresrojas1804@gmail.com`. No desactiva RLS ni requiere una clave `service_role` en la aplicación.

La migración `202611260001_add_monthly_budget.sql` añade el presupuesto mensual global, `202611260002_transaction_page_rpc.sql` desplaza filtros, paginación y totales de movimientos a PostgreSQL, y `202611260003_family_avatars.sql` añade avatares a perfiles e integrantes. El SQL de invitaciones y multi-hogar permanece en `supabase/deferred/` fuera del historial activo porque esa funcionalidad aún no está expuesta por la aplicación; no forma parte de esta versión. FINPRO conserva un hogar por usuario.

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
```

Pruebas automáticas (base de datos SQLite en memoria y pruebas de contrato Supabase): registro, login y bloqueo por intentos, sesiones/logout, recuperación de contraseña, CSRF y cabeceras de seguridad, aislamiento entre usuarios, roles/administración, CRUD, filtros, paginación, reportes, exportación CSV y protecciones de movimientos y cuentas. Ejecuta `npm test` para obtener el total actual. Las pruebas de contrato no sustituyen las pruebas contra un proyecto Supabase de ensayo.

## 8. Funcionalidades

- **Cuentas:** registro, login, logout, recuperar y cambiar contraseña, editar perfil, cerrar otras sesiones, eliminar cuenta. En Supabase, la eliminación se bloquea si la cuenta conserva movimientos atribuidos o es el último integrante activo; se debe conservar la cuenta o transferir titularidad primero. Páginas privadas protegidas en servidor.
- **Resumen:** disponible del presupuesto, barra de composición del gasto con marca de alerta, alertas (presupuesto, categorías excedidas, gastos hormiga), gasto diario, últimos movimientos.
- **Movimientos:** crear/editar/eliminar; búsqueda, filtros (tipo, categoría, miembro, período/todo), orden, paginación, exportar CSV.
- **Familia:** integrantes del hogar actual (CRUD) con gasto y porcentaje; gráfico de distribución. Al eliminar un integrante sus movimientos se conservan «sin asignar». Invitaciones y cambio entre hogares están aplazados.
- **Avatares:** editor vectorial con vista previa para el perfil de la cuenta y cada integrante familiar. Guarda una configuración JSON validada por separado en `profiles.avatar` y `family_members.avatar`; las políticas RLS ya existentes siguen delimitando perfil propio y hogar. La migración versionada `supabase/migrations/202611260003_family_avatars.sql` se aplica mediante el flujo normal de Supabase. En SQLite local la migración `server/db/migrations/002_member_avatars.sql` se aplica al iniciar.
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

Render: conecta el repositorio usando el blueprint `render.yaml` (build `npm ci && npm run build`, start `npm start`, comprobación `/api/health`, despliegue automático desactivado). Configura `NODE_ENV=production`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `GOOGLE_LOGIN_ENABLED=true` y `TRUST_PROXY=1`; usa la clave publicable o anon, nunca `service_role` ni `secret`. `APP_URL` usa `RENDER_EXTERNAL_URL` automáticamente y solo hace falta definirla si se usa un dominio propio. El servidor falla al arrancar en producción si faltan las variables Supabase, evitando SQLite efímero. En Supabase Auth, permite el dominio HTTPS de Render y las rutas `/app`, `/reset`, `/oauth-callback.html` y `/auth-callback.html`; revisa confirmación de correo y SMTP antes de habilitar el servicio. SQLite no es persistente entre despliegues de Render y no debe usarse como base de producción.

Variables opcionales de la aplicación: `SESSION_TTL_DAYS`, `COOKIE_SECURE`, `TRUST_PROXY`, `ALLOW_REGISTRATION` y `PORT`. `DATABASE_PATH` y las variables SMTP de la aplicación se usan para el modo SQLite; en producción Supabase Auth administra confirmación y recuperación de correo.
