# Pruebas de humo en staging

Ejecuta esta lista en un proyecto de **staging** con HTTPS y una base Supabase
separada de producción. Registra el resultado, la fecha, la versión desplegada y
la persona responsable. No uses datos financieros reales.

## Antes de empezar

- [ ] Se aplicó un respaldo verificable de la base o se confirmó que staging es
      desechable.
- [ ] Las variables `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `APP_URL` y las URL de
      redirección de Supabase Auth corresponden al dominio de staging.
- [ ] Los preflight de `supabase/verification/` finalizaron sin diferencias
      inesperadas y las migraciones pendientes se aplicaron en staging.
- [ ] Hay dos cuentas de prueba de hogares distintos y una cuenta administradora.

## Acceso y correo

- [ ] Registrar una cuenta y confirmar que se redirige al resumen tras iniciar
      sesión.
- [ ] Confirmar el correo si está habilitado en el proyecto y comprobar que el
      enlace vuelve a staging, nunca a producción.
- [ ] Iniciar sesión con Google con una cuenta de prueba nueva: confirmar que el
      callback termina en el resumen, no deja tokens en la URL y crea un perfil,
      hogar, membresía activa de titular y las categorías base.
- [ ] Repetir inicio con la misma cuenta de Google y confirmar que conserva el
      mismo hogar y no duplica categorías ni membresías.
- [ ] Solicitar recuperación de contraseña, fijar una contraseña nueva e iniciar
      sesión con ella.
- [ ] Comprobar que el mensaje de recuperación no revela si un correo existe.

## Aislamiento, roles y RLS

- [ ] Con una cuenta del hogar A, comprobar que no se puede ver ni modificar
      movimientos, categorías o integrantes del hogar B.
- [ ] Con una cuenta miembro, intentar administrar la configuración compartida y
      verificar que la interfaz/API lo rechaza cuando no tiene permiso.
- [ ] Con la cuenta administradora, cambiar el rol de una cuenta de prueba y
      comprobar el efecto tras volver a iniciar sesión.
- [ ] Confirmar en Supabase que RLS está activo en las tablas expuestas y que las
      políticas no permiten leer filas de otro hogar.

## Movimientos y presupuesto

- [ ] Guardar un presupuesto mensual global y confirmar que aparece en el
      resumen.
- [ ] Crear un gasto y editarlo a ingreso; revisar que los totales y el listado
      se actualizan correctamente.
- [ ] Crear suficientes movimientos para validar filtros, orden y paginación.
- [ ] Exportar el CSV y verificar nombre de archivo, encabezados y caracteres
      acentuados.

## Operación

- [ ] Solicitar `GET /health`; debe devolver `200`, `status: ok` y el encabezado
      `X-Request-Id` cuando la base responde.
- [ ] Provocar de forma controlada una dependencia no disponible en staging y
      confirmar que `/health` responde `503` sin exponer secretos.
- [ ] Revisar los registros JSON: deben incluir el identificador de petición y
      no incluir contraseñas, cookies, tokens ni claves.
- [ ] Revisar `audit_logs` después de actualizar configuración, eliminar un
      movimiento y cambiar un rol; debe existir el evento, actor y objetivo
      esperados.

## Cierre

- [ ] Eliminar o anonimizar las cuentas y datos de prueba creados.
- [ ] Adjuntar los resultados al despliegue y abrir incidencias para cualquier
      elemento no aprobado antes de promover a producción.
