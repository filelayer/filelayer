# Datos en la UE

Cuando creas un proyecto de Filelayer Managed en la región UE, sus archivos, con sus nombres, metadatos, permisos y registros de auditoría, se guardan en la UE. La región se elige al crear el proyecto y no se puede cambiar después. Elegir la región elige dónde se guardan los datos. No es una promesa de que ningún dato, ni ninguna operación, pase nunca por un servidor fuera de la UE, y esta página dice dónde ocurre eso.

[In English](https://filelayer.dev/managed/data-in-the-eu).

## Lo que se guarda en la UE, para un proyecto UE

- **Archivos.** En un bucket de Cloudflare R2 bajo la jurisdicción UE de Cloudflare ([lo que Cloudflare dice que significa](https://developers.cloudflare.com/r2/reference/data-location/)). El servicio que los escribe llega al bucket por el endpoint de la jurisdicción UE. Una comprobación que se ejecuta tras los despliegues de producción lee cada bucket con la cabecera de jurisdicción; pasó en el despliegue del 30 de diciembre de 2026.
- **La base de datos del proyecto:** nombres de archivo y metadatos, permisos y el registro de auditoría. En la instancia de Neon en Fráncfort, como dice el Anexo III del [contrato de encargado del tratamiento](https://filelayer.dev/managed/encargo-de-tratamiento).

## Lo que se guarda en la UE para todos los proyectos, UE o EE. UU.

Cuentas, sesiones, hashes de las claves de API, ajustes y el nombre y la región de cada proyecto, las aceptaciones de región, la dirección pública de la app, el identificador, tamaño y hora de cada subida, el almacenamiento medido cada hora, uso y límites, peticiones fallidas, alertas, contadores de abuso, registros de borrado y el registro de los accesos manuales a la base de datos de producción. Nada de esto contiene archivos, nombres de archivo ni los ids de usuario de tu app.

El registro de los accesos manuales a la base de datos de producción se guarda en un bucket bajo la jurisdicción UE, durante 12 meses, bloqueado contra cambios.

## Dónde se atienden las peticiones

El servicio que sirve los datos de un proyecto UE está configurado para ejecutarse junto a su base de datos, en AWS Europe Central 1 ([cómo lo coloca Cloudflare](https://developers.cloudflare.com/workers/configuration/placement/)).

Los servicios que reciben las peticiones a la API (api.filelayer.dev) y entregan las descargas (filelayercontent.com) no tienen ubicación fija: Cloudflare los ejecuta en el centro de datos más cercano a quien llama. Así que nombres de archivo, metadatos y los bytes de una descarga pueden pasar por centros de datos fuera de la UE por el camino. No se guardan allí.

## Copias de seguridad y cuánto se guarda cada cosa

Un resumen. La cláusula 10 del contrato de encargado del tratamiento tiene todos los casos.

- **Los archivos no tienen copia de seguridad.** Un archivo en la papelera se queda en ella al menos el plazo que fija tu app, 30 días por defecto; cuando sale de la papelera, ni tú ni Filelayer podéis recuperarlo.
- **Registros de auditoría:** 90 días como máximo. Puedes fijar un plazo más corto, de al menos 30 días, y exportarlos para guardarlos más tiempo.
- **La base de datos** tiene una ventana de restauración de 7 días como máximo, que sirve para devolver el servicio tras un fallo. No se usa para recuperar datos que hayas borrado, salvo cuando la ley lo exige. Esa ventana se comprueba antes de cada despliegue de producción que migra la base de datos; pasó en el despliegue del 30 de diciembre de 2026. Un proyecto o rama de base de datos borrado se puede recuperar durante 7 días.

## Cachés

- La caché de Cloudflare no guarda nada nuestro: las respuestas se envían como privadas y para no guardarse.
- El pool de conexiones a la base de datos (Hyperdrive) tiene la caché de consultas desactivada, como se comprobó en el despliegue del 30 de diciembre de 2026.
- Cloudflare KV solo guarda los ids de los proyectos suspendidos, ningún dato de archivos.

## Registros

- **Nuestras propias líneas de registro** no tienen contenido de archivos ni un registro por petición, y se guardan 7 días como máximo.
- **La analítica de uso** (proyecto, operación, región, resultado, unidades y bytes) se guarda 3 meses y no se guarda en la región del proyecto.
- **Los registros de peticiones de la red de Cloudflare** (dirección IP, ruta, query, user agent) se guardan al menos 31 días y pueden guardarse fuera de la región del proyecto. Nuestras URL no llevan nombres de archivo, secretos de enlaces ni ids de los usuarios de tu app. Una URL de descarga lleva un token cifrado que vale como mucho 5 minutos; su ruta, con el token, queda en estos registros. Los bytes de una subida van directos a una URL firmada de R2, no por nuestros dominios; empezar y terminar la subida son llamadas a nuestra API, y sus URL no llevan nada de lo anterior.
- Neon guarda sus propios registros operativos y de seguridad, durante los plazos que fija Neon.

## Subencargados

Los [subencargados](https://filelayer.dev/subencargados) y dónde guarda datos cada uno:

| Empresa | Para qué | Dónde |
|---|---|---|
| Cloudflare, Inc. | Almacenamiento de archivos (R2), red y entrega | Los archivos, en la región del proyecto; su red global, para recibir peticiones, entregar y registrar peticiones |
| Databricks, Inc. (servicio Neon) | Base de datos | El Anexo III da su instancia de Fráncfort para los proyectos UE y para los datos de cuenta de arriba |
| Google LLC (Google Workspace) | Nuestro correo y el soporte | UE o EE. UU., según la configuración del servicio |

Neon usa Grafana Labs, en EE. UU., para su infraestructura, también para proyectos UE. Los correos del servicio (avisos y alertas) se envían desde dentro de Cloudflare.

Avisamos de un cambio de subencargados con 30 días de antelación, por correo y en [/subencargados](https://filelayer.dev/subencargados). Las transferencias fuera de la UE usan el mecanismo aplicable del capítulo V RGPD, con las cláusulas contractuales tipo 2021/914 y una evaluación de impacto de la transferencia cuando se exige.

## Lo que esta página no dice

No dice que todo el tratamiento ocurra en la UE, que nada se transfiera fuera ni que Filelayer tenga una certificación: Filelayer Managed no tiene ISO 27001 ni ninguna otra certificación. No promete una copia de seguridad de los archivos.
