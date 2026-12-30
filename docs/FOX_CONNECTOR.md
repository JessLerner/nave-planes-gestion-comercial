# Fox Connector 0.2.9

La agenda habilitada procesa un corte por turno, cada 30 minutos desde
las 09:00 hasta las 20:00 ART inclusive. Al abrir Chrome durante un turno
puede recuperar ese turno sin repetir turnos anteriores. El reloj de la
agenda anterior deja de determinar la frecuencia. La selección de mes
vigente y la pausa se conservan.

Cada corrida extrae un reporte nuevo. Un envío sin recibo queda registrado
localmente para revisión y deja libre el siguiente turno. El Worker
conserva una sola confirmación programada por turno entre dispositivos y
rechaza cortes anteriores al vigente. Los conectores anteriores mantienen
su contrato de una automática por día.

En Cartera vigente, Actualizar puede iniciar una extracción inmediata
desde un Chrome autorizado, también fuera de horario. Administración
General puede usar el panel de importación de archivo cuando el conector
no esté autorizado. Se requiere publicar el Worker y actualizar Chrome
para activar la 0.2.9. El cambio no requiere migración.

# Fox Connector 0.2.8 · agenda con autorización propia

El horario se interpreta en Argentina y admite 00:00–23:59. La agenda
trabaja con el mes vigente y el servidor mantiene una sola confirmación
automática por día argentino. Para ejecutarla, Chrome debe seguir abierto
con una sesión vigente de Fox. La importación manual conserva su sesión
de Administración de NAVE.Plan.

La agenda reutiliza y recarga la pestaña del reporte Fox si ya existe.
Si Fox está en su panel u otra pantalla de la aplicación, usa esa pestaña
para abrir el reporte. Si Fox está pidiendo iniciar sesión, espera el ingreso.

## Habilitación en un corte autorizado

1. Configurar como secreto del Worker `FOX_CONNECTOR_DEVICES` un objeto JSON
   con un ID por instalación y el SHA-256 hexadecimal de un token distinto
   por instalación. El token debe corresponder a 32 bytes aleatorios
   codificados como Base64 URL sin relleno. No guardar el token en Git.
2. Copiar de forma segura `id.token` en Autorización del conector, desde el
   popup de cada Chrome autorizado, o seleccionar un archivo de texto local
   con ese único valor y eliminarlo después de autorizar. La credencial queda restringida a los
   contextos de confianza de esa instalación y no viaja por Chrome Sync.
   El endpoint no otorga acceso a métricas, Legajos, Supabase ni otras APIs.
3. Mantener el ID y carpeta de instalación. Recargar la extensión después
   de actualizar los archivos autorizados y guardar la agenda. Validar una
   corrida natural con NAVE.Plan cerrado. Verificar el recibo en NAVE.Plan
   al volver a ingresar.

Para revocar un dispositivo, quitar sólo su ID del secreto del Worker.
Una respuesta incierta conserva el ID local del intento y consulta un
recibo antes de permitir otro envío. Los pendientes 0.2.7 mantienen su
procedimiento de conciliación. Antes de revertir a 0.2.7, resolver
pendientes y pausar la agenda si el horario es anterior a las 08:00.
La reversión de código se hace con el Worker previo y el ZIP 0.2.7 de
la misma instalación. Esta actualización no tiene migraciones.

# Relevo diario 0.2.4 · 19/12/2026

Instalar el mismo paquete en cada Chrome de escritorio autorizado, con el ID
`bldpnblpnalnocbbkppfdcjaodcjejdg`. Actualizar en la misma carpeta sin quitar la
instalación previa. Verificar pendientes antes de actualizar. Abrir NAVE.Plan con
Administración y Fox con la cuenta autorizada. Recargar NAVE.Plan tras actualizar.
Elegir mes vigente, marcar sincronización diaria, guardar 08:00 ART. Comprobar
ambas sesiones en cada equipo. Chrome Sync comparte únicamente la hora, el modo
mensual y la activación. Si Sync no está disponible guardar en cada perfil.
Una selección personalizada permanece en pausa local. No copiar cookies ni claves.

El primer equipo disponible desde las 08:00 confirma el día. Los demás pueden
capturar y enviar un reporte concurrente pero reciben el comprobante original
sin volver a modificar la cartera. La barrera en servidor se aplica a las
automáticas marcadas por 0.2.4, no a versiones previas ni a las cargas manuales.
No usar agendas antiguas en paralelo. Si falta una pestaña se intenta abrir
una vez por día. Chrome debe estar en ejecución con sesiones vigentes. Al arrancar
tarde se intenta recuperar el mismo día. Los fallos previos al envío se reintentan
cada quince minutos. Si hay resultado incierto, comprobar el corte antes de reenviar.
La marca de servidor es summary.autoDay en fox_import_runs. Para verificar, cotejar
un único recibo completado del día con la agenda de Chrome y el período oficial.

Retorno: desactivar agenda en los perfiles participantes y verificar pausa. Ante
un problema de servidor, restaurar el Worker anterior de base 82e788b y su interfaz
juntos. Conservar recibos y datos. No degradar perfiles con pendientes ni reactivar
agendas antiguas en paralelo. Los procedimientos siguientes son históricos para 0.2.3.

# Fox Connector 0.2.3 · revisión local

## Reconstrucción independiente para DEV

Desde la raíz de esta revisión, con Git, Python 3.13 y zlib 1.3.1, ejecutar en una copia limpia sin ZIP previos:

```sh
python -I -B scripts/build-fox-mv3.py
```

No se necesita el historial Git de MKT. El generador trabaja en un directorio temporal, reproduce los finales de línea y las fechas de los ZIP originales, valida ambos SHA-256 con el arnés y crea tmp/Fox-MV3-DEV-review-0.2.3.zip sin sobrescribir. Contiene esta guía renovada, el arnés y los dos ZIP. El hash exterior cambia respecto del portable anterior por la documentación. Ante una diferencia de hash detener la preparación y verificar fuentes y versión de zlib.

- 0.2.3 procede de los once archivos de extension/fox-connector en esta revisión, equivalentes a 14c264c07659f04897921b3f70f69f646f7ffd6f. SHA-256 del ZIP 63cb19fabf90f16b099351869d0e8a97b5b250894f115bdeef37b1f40d507363.
- 0.2.2 se reconstruye aplicando scripts/fox-mv3-base.patch a la copia temporal de 0.2.3. Sólo restituye manifest.json y sync-core.js de 725364f74cb72fd072fc684f34245c89bb39355f. SHA-256 del ZIP 6a3e222c54de73646bd0e26b65c2d8a59a87efd0e3a8856b431d2f83ff48535d.

Este candidato incluye la inicialización segura de 0.2.2. Las preferencias válidas se conservan. Sólo se programa con autorización diaria explícita, horario válido y mes vigente. Los eventos posteriores de arranque o alarma pueden procesar pendientes. La primera automática observada desde el registro local no demuestra la primera histórica. Al confirmar una importación se invalida el pendiente en la misma escritura para evitar su conciliación tras un reinicio. Ensayar únicamente en aislamiento. No instalar en perfiles reales.
## DEV · ensayo MV3 pendiente en Linux aislado

Sólo se ejecutó localmente python -I -B scripts/fox-mv3.py --guards (8 rechazos de aislamiento, 6 de retorno, 2 controles positivos). Sin ejecución de Docker ni Chromium. No hay evidencia de actualización, persistencia o retorno real.

Usar una imagen local previamente auditada y sin credenciales ni perfiles con Python 3.11+, Playwright Python síncrono y Chromium completo compatible con MV3 y headless nuevo en /opt/chromium/chrome. Requiere sandbox Chromium con namespaces de usuario, seccomp compatible, UID 1001 y dependencias de sistema. Si falta alguna capacidad, detener sin desactivar protecciones. No usar navegador del anfitrión. La imagen debe tener sólo variables de entorno mínimas. Verificar previamente imagen, red none y ausencia de volúmenes, sockets y dispositivos adicionales. Las guardas internas no sustituyen la revisión del operador.

Extraer el paquete portable en una carpeta vacía. Desde ella, usar el subdirectorio input que contiene exclusivamente fox-mv3.py y los dos ZIP originales. Definir IMAGE_ID con el identificador sha256 de la imagen local aprobada. No montar el repositorio. Comando de referencia para el operador autorizado, sin descarga:

```sh
docker run --rm --pull=never --network=none --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges --user=1001:1001 --ipc=private --shm-size=256m \
  --tmpfs /tmp:rw,nosuid,nodev,size=768m,mode=1777 \
  --mount "type=bind,src=$PWD/input,dst=/input,readonly" \
  -e HOME=/tmp -e PATH=/usr/local/bin:/usr/bin:/bin \
  --entrypoint python3 "${IMAGE_ID:?imagen local obligatoria}" -I -B /input/fox-mv3.py --isolated
```

Exigir salida 0 y cinco líneas PASS. Primer perfil con legacy-seeded 0.2.2 y legacy-blocked 0.2.3. Agenda apagada, historial y recibo ficticios aparentemente coincidentes, pendiente sin protocolo y alarma que vence con navegador cerrado (espera de un minuto). Comprobar corte pendiente debe mostrar aviso de conservación, sincronización deshabilitada, almacenamiento íntegro y alarma inactiva. Descartar ese perfil sin retorno. En otro perfil exigir tres PASS clean para 0.2.2 → 0.2.3 → 0.2.2 con mismo ID, preferencias, historial y recibo. El retorno exige V2, agenda apagada, hora y período esperados, sin pendientes, vencimientos ni alarmas. El ensayo utiliza extensiones desempaquetadas y no prueba el actualizador de tienda. Ante error, descartar el contenedor, conservar sólo estado agregado y versión fallida. No exportar perfiles.

## Pendientes heredados

Todo pendiente sin confirmationProtocol numérico 2 permanece bloqueado, incluso con extracción, mes, hora y versión coincidentes. El recibo local puede pertenecer a otro perfil. La coincidencia sólo orienta la revisión y no autoriza retiro. El protocolo 2 distingue intentos nuevos y no certifica identidad por sí mismo.

Administración debe conservar el estado, no reenviar ni borrar, y solicitar el comprobante del intento original con una referencia única compartida y verificable en el registro autorizado de la corrida. El ID del último éxito aislado y las fechas no bastan. Si no existe tal vínculo, mantener el bloqueo y escalar a Dirección. Este candidato no habilita retiro manual ni automático de heredados.
### Conector por lotes

Antes de empaquetar el conector, ejecutar `npm run build:fox-connector` e incluir
`extension/fox-connector/report-parser.js`. El conector procesa el XLS en Chrome y
envía hasta 100 filas por solicitud autenticada. El Worker guarda los lotes en
Supabase por dispositivo e intento. Sólo la solicitud de publicación completa
cambia la cartera visible, dentro de la transacción de importación de Fox.
La instalación requiere el esquema de lotes y la API compatibles en ese orden.
