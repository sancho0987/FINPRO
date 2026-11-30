# Despliegue de FINPRO en producción

Esta guía usa Render para la aplicación y Supabase para Auth y PostgreSQL. No
ejecutes migraciones remotas ni cambies secretos sin una ventana de despliegue,
respaldo verificable y aprobación del responsable del entorno.

## 1. Preparación

1. Configura un proyecto Supabase exclusivo para el entorno (staging o
   producción); no reutilices credenciales entre entornos.
2. Define el dominio HTTPS de la aplicación y prepara un subdominio de staging.
3. Ejecuta localmente `npm ci`, `npm run lint`, `npm run format:check`,
   `npm test` y `npm run test:e2e` desde el commit que se desplegará.
4. Lee `RUNBOOK_INCIDENTS_BACKUP.md`, realiza el respaldo correspondiente y
   ejecuta los SQL de solo lectura de `supabase/verification/` contra el entorno
   objetivo antes de migrar.

## 2. Variables de Render

Configura estas variables en el servicio, nunca en el repositorio:

| Variable                                                                       | Producción                 | Descripción                                                                              |
| ------------------------------------------------------------------------------ | -------------------------- | ---------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                                     | Sí (`production`)          | Activa validaciones y cookies seguras.                                                   |
| `SUPABASE_URL`                                                                 | Sí                         | URL HTTPS del proyecto Supabase, sin rutas ni credenciales.                              |
| `SUPABASE_ANON_KEY`                                                            | Sí                         | Clave publishable/anon; jamás `service_role` ni una clave secret.                        |
| `APP_URL`                                                                      | Sí con dominio propio      | URL pública HTTPS sin barra final. Con URL de Render puede usarse `RENDER_EXTERNAL_URL`. |
| `TRUST_PROXY`                                                                  | Sí (`1`)                   | Necesario detrás del proxy de Render.                                                    |
| `ALLOW_REGISTRATION`                                                           | Según lanzamiento          | `true` para registro público, `false` para cerrarlo.                                     |
| `GOOGLE_LOGIN_ENABLED`                                                         | Opcional                   | Habilita el botón de Google después de configurar el proveedor en Supabase.              |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Sí para correo SMTP propio | Recuperación de contraseña y correo transaccional.                                       |
| `RATE_LIMIT_REDIS_URL` o `REDIS_URL`                                           | Recomendado                | URL TLS de Redis/Upstash para compartir límites entre instancias.                        |
| `SESSION_TTL_DAYS`                                                             | Opcional                   | Duración de sesión; predeterminado: 7.                                                   |
| `BCRYPT_ROUNDS`                                                                | Opcional                   | Coste de hash; predeterminado: 12.                                                       |

`PORT` lo suministra Render. `DATABASE_PATH` se utiliza solo para SQLite local y
no debe ser la base de datos de producción. Las claves de Supabase se usan desde
el servidor; el proyecto rechaza al iniciar una configuración de producción sin
Supabase o con una clave no pública.

## 3. Supabase Auth, dominio y correo

1. En **Authentication > URL Configuration**, establece el Site URL con el
   dominio HTTPS de producción.
2. Añade las Redirect URLs necesarias, como
   `https://tu-dominio/app` y `https://tu-dominio/reset.html`; añade equivalentes
   de staging por separado. No uses comodines innecesarios.
3. Configura y verifica el proveedor SMTP de producción o el servicio de correo
   elegido. Verifica remitente, SPF/DKIM/DMARC cuando el proveedor lo requiera y
   prueba confirmación y recuperación.
4. Revisa que RLS permanezca habilitado en las tablas expuestas y que las RPC
   usadas por la aplicación tengan permisos mínimos.

### Inicio de sesión con Google

1. En Google Cloud crea un cliente OAuth de tipo **Web application**. Agrega el
   origen de la aplicación (por ejemplo, `https://tu-dominio`) y, como URI de
   redirección autorizado, la URL de callback que muestra Supabase en
   **Authentication > Providers > Google**:
   `https://<project-ref>.supabase.co/auth/v1/callback`.
2. En Supabase, habilita el proveedor Google y guarda allí el Client ID y Client
   Secret de Google. Estos secretos no pertenecen a Render ni al repositorio.
3. En **Authentication > URL Configuration**, agrega
   `https://tu-dominio/oauth-callback.html` (y su equivalente de staging) a las
   Redirect URLs permitidas.
4. Solo tras completar los pasos anteriores, define
   `GOOGLE_LOGIN_ENABLED=true` en el entorno correspondiente y prueba el flujo
   completo. El callback intercambia la sesión de Supabase por cookies `httpOnly`
   de FINPRO; no guarda tokens en `localStorage`.

## 4. Migraciones y despliegue

1. Aplica primero la secuencia en staging. Ejecuta `supabase db push` solamente
   tras revisar el historial, las migraciones pendientes y el respaldo. Nunca
   uses `supabase migration repair` para ocultar diferencias de esquema.
2. Ejecuta `SMOKE_TESTS_STAGING.md`; corrige cualquier fallo antes de producción.
3. En Render, conecta el repositorio o usa `render.yaml`; el build es `npm ci`,
   el inicio es `npm start` y el health check es `/api/health`.
4. Tras el despliegue, verifica `/health`, registro/inicio de sesión, una
   operación financiera de prueba, auditoría y los registros. Monitorea errores
   y tasa de respuestas `5xx` durante la ventana definida.

## 5. Dominio propio y rollback

Configura el dominio y certificado TLS en Render siguiendo su panel. Una vez
activo, actualiza `APP_URL` y las Redirect URLs de Supabase al mismo dominio;
mantén temporalmente la URL anterior solo si es necesaria para enlaces en curso.

Si falla el despliegue, usa el rollback de Render al último release sano y sigue
`RUNBOOK_INCIDENTS_BACKUP.md`. El rollback de aplicación no revierte una
migración ya aplicada: evalúa una migración correctiva o una restauración aislada
antes de tocar producción.
