# Objetivos comerciales · expediente de integración

Base comprobada: main 82e788b949e9c746291c35e9b53fc8479b012ae9.
Rama local: codex/objetivos-integracion. El SHA de revisión se obtiene con git rev-parse HEAD.

## Alcance y dependencias

Se aplicaron 61d9142, ecef508, 5bff6c9 y 2841f1d sobre main. El único ajuste adicional de código es exportar el tipo del reporte de Pacing y declarar su señal opcional de cobertura. El backend existente no emite esa señal, por lo que el resumen mantiene sin acreditar las ventas confirmadas y los cálculos que dependen de ellas. El rediseño de Resultados, padrón, Fox, Legajos, Parte Diario y Listas quedan fuera del diff.

Migración exclusiva: supabase/migrations/20261218180000_commercial_total_goals.sql. Agrega fechas excluidas, revisiones separadas para metas totales y funciones privadas de lectura y escritura. Una aprobación referencia la propuesta original; el bloqueo por período y la revisión esperada evitan aceptar cambios desactualizados. Las metas por marca existentes siguen en su circuito. Las fechas de calendario siguen sujetas a permiso, rango inclusivo, vigencia y control de solapamiento.

## Matriz por rol

| Perfil | Lectura | Escritura |
|---|---|---|
| Dirección | Empresa y equipos según el alcance global | Meta independiente de empresa/equipo, marca y calendario |
| Administración General | Mismo alcance global | Mismas acciones que Dirección |
| Gerencia | Equipos autorizados de su estructura | Aprobar propuesta vigente, con monto original o ajustado |
| Supervisión | Su equipo y vendedores autorizados | Proponer meta total para su equipo |
| Otros / sin sesión | Según rutas existentes; sin sesión se rechaza | Sin autorización para metas totales |

El circuito antiguo conserva sus permisos. El formulario de metas totales cierra solo por acción del usuario. Propuesta, aprobación y meta independiente se muestran separadas. Falta validar en el flujo completo que el resumen usa la meta efectiva acordada y que hay cobertura de ventas; el panel nuevo no certifica ni reinterpreta fuentes históricas.

## Evidencia y condiciones de salida

- En el candidato original, la migración se probó en PostgreSQL en memoria con un alcance sintético: propuesta 20, aprobación 24 y meta independiente 30; rechazo de acciones fuera de alcance y revisión desactualizada. El cálculo sintético deduplicó exclusiones y omitió domingos. Son pruebas aisladas, no aceptación productiva.
- Verificar calendario y escritura HTTP con base aislada usando el API completo. Verificar por separado Dirección, Administración General, Gerencia y Supervisión con sesiones autorizadas y alcance real en lectura. No hay aceptación autenticada de esos perfiles ni prueba de escritura con datos reales.
- La barrera de Listas se conserva en el diff: Worker, configuración Wrangler, endpoints y módulos de Listas no cambian respecto de main. El Worker observado al 100 % fue f44347d8-bbd2-42af-9e01-a11b6a925ff0, con último build exitoso asociado a 82e788b. b6355e06 no es la referencia de recuperación. Falta cotejar la barrera funcional con el responsable de Listas y revalidar versión, SHA y exclusividad antes de una eventual publicación.
- Compatibilidad: el código nuevo necesita la migración antes de servir el calendario o las metas totales. El código anterior puede convivir con la migración aditiva. La lectura nueva no sustituye las metas de marca o los registros previos.

## Reversión

- **Código:** conservar el identificador de versión activa verificado en la ventana. Si la revisión falla, volver a la versión anterior compatible del Worker y preparar una reversión Git por el flujo autorizado. Evitar desplegar por dos mecanismos.
- **Esquema:** mantener aplicada la migración aditiva durante el rollback de código. Si se autoriza retirar el esquema, primero comprobar lectores, escritores y referencias. Después preparar una migración compensatoria revisada con respaldo y restauración comprobables. La baja de objetos elimina el historial y las exclusiones.
- **Datos:** conservar las revisiones y los vínculos a las propuestas. Corregir por una nueva revisión autorizada o restauración selectiva verificada. No borrar ni reescribir historial como parte de la reversión rutinaria.

Este expediente se preparó en local. No habilita aplicar la migración, publicar ni editar metas reales.

## Verificación HTTP y Listas sobre 0c1ccf4

- Handler real de /api/commercial-goals por HTTP local, migración real en PostgreSQL en memoria y fixtures de identidad y alcance. Supervisión propuso 20; Gerencia aprobó 24; Administración fijó 31 y Dirección registró metas de equipo y empresa. El historial conserva los tres valores. Se comprobaron 401 sin sesión válida, 403 fuera de equipo o rol, 409 con revisión antigua, y relectura acotada para Gerencia y Supervisión. No prueba JWT ni el alcance real de Legajos.
- Render del componente con cinco operaciones (dos grupales sin vendedor y tres individuales). Con cobertura sin certificar muestra cinco registradas y deja el avance sin acreditar. Con cobertura sintética certificada suma cinco una vez. **Bloqueo:** con meta independiente 31 y meta anterior del equipo 70, el resumen muestra 70 y 7,1 %. La meta independiente se muestra en otro bloque y aún no alimenta avance, faltante ni proyección.
- HTTPS de lectura en gestioncomercial.naveplan.workers.dev: portada 200 y GET /api/price-lists sin sesión 401 JSON. Cloudflare reporta f44347d8-bbd2-42af-9e01-a11b6a925ff0 con 100 % de tráfico. Esto confirma presencia y rechazo anónimo, no el recorrido autenticado ni toda la barrera de Listas.
- No se verificó ninguna sesión real en este bloque. Pendiente obtener una sesión autorizada de consulta para cada perfil y contrastar con su alcance vigente.

## Corrección de meta efectiva

El resumen usa las revisiones devueltas por el servidor cuando coinciden la sesión, el ID del período seleccionado y el rango del reporte. Para un equipo, la meta independiente tiene prioridad sobre la aprobada, que a su vez prevalece sobre la meta anterior. Una propuesta pendiente no se usa como meta. En el panorama global, la meta empresa explícita prevalece sobre la suma por equipo.

La prueba focalizada de render reprodujo 5/70 = 7,1 % antes del cambio y 5/31 = 16,1 % con la meta independiente. También verificó la meta aprobada como alternativa, la propuesta sin aprobar, la meta empresa y el avance sin acreditar cuando falta cobertura. TypeScript y build pasaron. El bloqueo de consumo de meta efectiva indicado arriba queda resuelto localmente.

## Revalidación sobre main ba24b3c

El candidato incorporó main ba24b3cb6edcc581786369862c9cfc173f69afb6 mediante el merge local b165472, sin conflictos. El diff frente a esta base sigue limitado a Objetivos y su migración. Worker, Wrangler y api/price-lists.ts siguen idénticos a main. Pasaron diff --check, TypeScript, build:cloudflare y el rechazo de Pacing sin sesión.

La señal sales_coverage_certified sigue ausente del API. El candidato puede mostrar metas con cobertura sin certificar; acreditar avance real requiere una fuente certificada. Siguiente control: lectura autenticada por perfil y comprobación autenticada de Listas. Revalidar SHA remoto, versión activa, coordinación y mecanismo de publicación cuando exista autorización.
