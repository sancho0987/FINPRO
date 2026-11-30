# Runbook: incidentes, respaldo y restauración

Este runbook se aplica a los entornos de staging y producción de FINPRO en
Supabase y Render. Mantén los secretos únicamente en los gestores de secretos de
cada proveedor; nunca en tickets, repositorios, registros o capturas.

## Contactos y severidad

Completar antes de producción: responsable técnico `[nombre/contacto]`,
responsable de producto `[nombre/contacto]` y contacto de privacidad
`[nombre/contacto]`.

- **SEV-1:** exposición de datos, acceso no autorizado o indisponibilidad total.
- **SEV-2:** degradación importante, errores de autenticación o pérdida parcial
  de funcionalidad sin evidencia de exposición.
- **SEV-3:** defecto acotado con alternativa operativa.

Para SEV-1, pausar cambios, limitar el acceso si es necesario, preservar
evidencia, avisar al responsable y evaluar obligaciones de notificación legal.

## Triage de un incidente

1. Abrir un registro con hora, entorno, versión, impacto, responsable y canal de
   comunicación.
2. Comprobar `GET /health`, los logs JSON de Render y el estado de Supabase.
   Registrar el `X-Request-Id` de peticiones afectadas.
3. Estimar usuarios, hogares y datos impactados. No copiar secretos ni datos
   financieros a canales públicos.
4. Mitigar: revertir al último despliegue sano de Render, deshabilitar el
   registro si corresponde (`ALLOW_REGISTRATION=false`) y rotar credenciales
   expuestas. No ejecutar SQL destructivo como primera respuesta.
5. Validar la recuperación con la checklist de staging y documentar causa,
   impacto, decisiones y acciones preventivas.

## Respaldo de Supabase

1. Confirmar que el plan y la región de Supabase ofrecen el nivel de copias y
   recuperación requerido por el negocio; definir RPO `[objetivo]` y RTO
   `[objetivo]`.
2. Antes de una migración o cambio de datos, crear una copia verificable del
   proyecto/base siguiendo el procedimiento oficial del plan contratado y
   registrar su fecha, alcance y ubicación protegida.
3. Proteger las copias con cifrado, acceso mínimo y retención definida. Probar
   la restauración periódicamente en un proyecto aislado, nunca directamente en
   producción.
4. Conservar el historial de migraciones en Git y ejecutar los SQL de
   `supabase/verification/` antes y después de aplicar cambios.

## Restauración de base de datos

1. Declarar el incidente y detener migraciones/escrituras que puedan agravar la
   pérdida. Decidir el punto de recuperación con producto y el responsable de
   datos.
2. Restaurar primero en un proyecto Supabase aislado desde una copia o mecanismo
   oficial disponible. No sobrescribir producción sin aprobación documentada.
3. Ejecutar preflight, comprobar RLS/RPC, Auth y las pruebas de humo de
   `SMOKE_TESTS_STAGING.md`. Verificar que la aplicación apunta al proyecto
   restaurado solo en el entorno de ensayo.
4. Con aprobación explícita, programar la ventana, comunicar el impacto y
   actualizar las variables de Render si el proyecto/restauración cambia.
5. Tras restaurar producción, ejecutar `/health`, validar autenticación,
   movimientos, auditoría y exportación; revisar logs y comunicar el cierre.

## Recuperación de Render

1. Identificar la última versión sana y revisar los logs y variables del
   servicio. Verificar `NODE_ENV=production`, `SUPABASE_URL`,
   `SUPABASE_ANON_KEY`, `APP_URL` y `TRUST_PROXY=1`.
2. Usar el rollback de Render a una versión conocida, o redeplegar el commit
   validado. No usar SQLite como recuperación de producción: su almacenamiento
   puede ser efímero.
3. Esperar que el health check responda correctamente y ejecutar la parte de
   Operación de `SMOKE_TESTS_STAGING.md` adaptada al entorno restaurado.

## Después del incidente

Dentro de `[plazo]`, redactar un postmortem sin culpas con línea de tiempo,
causa, impacto, detección, mitigación, acciones con dueño y fecha. Si hubo datos
personales comprometidos, seguir el proceso legal de notificación aplicable.
