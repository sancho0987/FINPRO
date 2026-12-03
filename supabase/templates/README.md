# Plantillas de correo de Supabase

`recovery.html` es la plantilla para **Password Recovery**. El asunto que se
debe configurar en Supabase Auth es **Restablece tu contraseña de FINPRO**.

La imagen usa `{{ .SiteURL }}/finpro-logo.png`. Esto permite que cada entorno
use su propio dominio HTTPS público sin almacenar una URL fija de producción en
la plantilla. El nombre FINPRO también se mantiene como texto, por si el cliente
de correo bloquea imágenes.

## Vista previa

La plantilla tiene una sola columna de hasta 600 px para escritorio y ocupa el
100 % del ancho disponible en móvil. El botón se implementa con una tabla y
estilos en línea; incluye una variante VML para Outlook de escritorio y el
enlace secundario conserva el mismo `{{ .ConfirmationURL }}`.

Antes de una prueba de correo, confirma en una ventana privada que el dominio
del entorno sirva `https://<dominio>/finpro-logo.png` sin sesión. En el entorno
actual, `https://finpro-93e5.onrender.com/finpro-logo.png` responde una imagen
PNG pública.

## Activación y comprobación

1. En el proyecto de **staging**, abre **Authentication → Email Templates →
   Password Recovery**.
2. Configura el asunto indicado arriba, pega el contenido de `recovery.html` y
   guarda la plantilla.
3. En **Authentication → URL Configuration**, confirma que el Site URL y
   `https://<dominio>/auth-callback.html?type=recovery` estén permitidos para
   ese entorno.
4. Solicita la recuperación con una cuenta de prueba. Comprueba en escritorio y
   móvil que el botón y **Abrir enlace de recuperación** terminan en la pantalla
   para elegir una nueva contraseña.

Cuando staging esté aprobado, repite exactamente los pasos 1 a 3 en producción
con su propio Site URL y dominios permitidos; no copies una URL de staging al
entorno de producción.
