# Publicación en Cloudflare

`gestioncomercial` sirve la aplicación y sus APIs. Para conocer la revisión publicada, verificar el commit de Workers Builds y la versión del Worker con tráfico. El workflow de GitHub Pages publica un artefacto distinto.

## Preparación local

1. Instalar desde el lockfile con `npm ci`.
2. Cuando el circuito lo necesite, copiar `.dev.vars.example` a `.dev.vars` y configurar exclusivamente accesos locales o descartables.
3. Usar `npm run build:cloudflare` para verificar el artefacto y `npm run cf:dev` para probar en un entorno local. Para el entorno de base consultar [Supabase local](LOCAL_SUPABASE_BOOTSTRAP.md).

## Corte coordinado

1. Confirmar autorización para un SHA, reservas, `main`, versión activa y mecanismo de despliegue. Registrar la versión disponible para reversión.
2. Si Workers Builds publica al actualizar `main`, seguir ese build hasta el resultado. Usar `npm run cf:deploy` sólo para una publicación manual autorizada desde una revisión limpia.
3. Cotejar el HTTP real y el circuito afectado. Registrar en el Panel SHA, despliegue y evidencia. La metadata de bindings se revisa por nombre y tipo, sin registrar valores.
4. Gestionar cambios de secretos, Hyperdrive, Supabase y otros servicios con sus accesos y autorizaciones correspondientes.
