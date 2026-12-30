# Política de privacidad

Esta política explica cómo trata Technology Pro Bono S.L. ("nosotros") los datos personales de:
- quienes visitan filelayer.dev;
- quienes compran un plan de Filelayer o abren una cuenta de Filelayer Managed;
- quienes nos escriben.

No cubre los archivos que las aplicaciones guardan con Filelayer:
- **Filelayer Core**, la librería autoalojable, funciona en la base de datos y el bucket del propio cliente, y nunca recibimos esos datos.
- En **Filelayer Managed** guardamos esos archivos por cuenta de nuestro cliente, como encargados suyos. Los usuarios finales de la aplicación de un cliente deben dirigirse primero a ese cliente.

Cuando aloja Filelayer por su cuenta, la librería, la Agent Skill, el plugin de Claude Code y el servidor MCP funcionan en sus propias máquinas e infraestructura. No recogen, guardan ni nos envían ningún dato. Solo se conectan a la base de datos y al almacenamiento que usted configura. Instalarlos, o arrancar el servidor MCP con `npx`, descarga el paquete del registro de npm. Solo se conectan a api.filelayer.dev si usa Filelayer Managed.

En Filelayer Managed, nuestro papel depende de la finalidad de cada tratamiento:
- **Como responsables**, decidimos las finalidades. Tratamos datos para vender y facturar nuestros planes, gestionar la cuenta del cliente, operar, proteger y mejorar el servicio con los datos del servicio que describe el apartado 2, prevenir abusos y responder a quien nos escribe. Esta política cubre esos tratamientos.
- **Como encargados**, actuamos por cuenta del cliente. Guardamos, protegemos, entregamos y borramos los archivos que envía su aplicación, con sus metadatos, los identificadores de usuarios y de workspaces que envía, los registros de auditoría y el resumen que sirve para reconocer una petición repetida. Ese tratamiento se rige por el contrato de encargado del tratamiento.

## 1. Responsable

El responsable es Technology Pro Bono S.L., NIF B88502364, Paseo de la Castellana 43, 28046 Madrid (España), constituida mediante escritura pública otorgada en Madrid el 17 de octubre de 2019 ante el notario Francisco Javier Barreiros Fernández, e inscrita en el Registro Mercantil de Madrid, protocolo 2019/2767, asiento 110 del diario 125, inscripción 1.ª de la hoja M-705482, al folio 98 del tomo 39704.

Contacto para cualquier cuestión de esta política: privacy@filelayer.dev.

## 2. Qué datos recogemos y para qué

**Si visita filelayer.dev.** El sitio no instala cookies. Lo sirve Cloudflare, que trata los datos técnicos de cada petición, como la dirección IP, para entregar la página y proteger el sitio. Para saber qué páginas se leen usamos Cloudflare Web Analytics, que cuenta visitas sin cookies y no guarda los parámetros de la dirección de la página. Lo mismo ocurre cuando una página de otro sitio, como el README de otro proyecto, carga una imagen de filelayer.dev, como el distintivo de Filelayer: esa petición también llega a Cloudflare, y Web Analytics no la cuenta.

**Si compra un plan de soporte.** El pago lo gestiona Stripe. Stripe recoge los datos de la tarjeta, y nosotros nunca vemos ni guardamos el número completo. De Stripe recibimos:
- el nombre y el correo de quien compra;
- el nombre de la organización, su dirección de facturación y su NIF-IVA;
- el plan;
- el historial de pagos, facturas y cancelaciones.

**Si abre una cuenta de Managed.** Es gratuita y no le pedimos datos de pago. Guardamos el correo de la cuenta, los nombres que usted da a sus proyectos y claves de API, sus sesiones (el nombre con que se identifica cada programa o dispositivo y las fechas de uso) y los registros de uso: el almacenamiento usado, medido cada hora, y los totales mensuales de unidades de uso. Usamos estos datos para prestar el servicio y aplicar sus límites.

**Dónde nos conoció.** Al abrir una cuenta de Managed, la página le pregunta dónde conoció Filelayer. Responder es opcional, y las respuestas son una lista cerrada. Si elige una, no la guardamos con su cuenta: sumamos uno al recuento de esa respuesta en esa semana (de lunes a domingo, en UTC). Guardamos solo la semana, la respuesta y cuántas cuentas la eligieron, sin correo, cuenta, día ni hora. En una semana con muy pocas cuentas nuevas, ese recuento podría aun así mostrar qué eligió una cuenta. Si deja "Prefiero no decirlo", que es la opción por defecto, no se registra nada. Usamos estos recuentos para saber por qué canales llegan las cuentas nuevas.

**Si se da de alta o entra en Managed.** Enviamos un código de un solo uso al correo que escriba, y guardamos ese correo junto al código para comprobarlo, aunque no termine el alta. Para limitar los intentos repetidos y prevenir abusos, también los contamos por dirección IP y por dirección de correo. Para esos recuentos, nuestra base de datos guarda solo un resumen con clave (hash) de cada una. Como se deriva de la dirección, puede ser un dato personal seudonimizado.

**Si nos escribe.** Si escribe a cualquier dirección de Filelayer, recibimos su nombre, su correo y lo que escriba, adjuntos incluidos. Lo usamos para responderle y prestar los servicios de su plan.

**Si hacemos una revisión** (plan Business y revisión del modelo de archivos). Trabajamos con el material que usted decida enviarnos. Envíe solo lo que la revisión necesite. Lo usamos solo para esa revisión y lo borramos al cerrarla.

**Datos del servicio de Filelayer Managed.** Los servidores de Managed registran, por cada petición de un proyecto, los identificadores de la petición y de la subida, si la hay, la hora, el proyecto, la operación, la región, el resultado, las unidades de uso y los bytes. En las peticiones fallidas registran también el código de error. Estos registros no incluyen contenido de archivos, nombres de archivo, identificadores de usuario ni claves de idempotencia. Los tratamos como responsables, para operar el servicio, detectar errores y mejorarlo. Se rigen por esta política y no por el contrato de encargado del tratamiento. La librería autoalojada (Filelayer Core) no envía ningún dato de este tipo.

**Peticiones repetidas en Filelayer Managed.** Cuando la aplicación del cliente envía una clave de idempotencia, los servidores calculan un resumen con clave (hash) a partir del proyecto y de valores que envía la aplicación: el identificador de usuario, esa clave y el contenido de la petición. El resumen no es un dato del servicio. Su única finalidad es reconocer una petición repetida y, como se deriva de esos valores, puede ser un dato personal seudonimizado. Tratamos los valores originales y el resumen como encargados, por cuenta del cliente. Se rigen por el contrato de encargado del tratamiento y no por esta política.

**Seguridad y abuso.** Conservamos registros de acceso y de seguridad del servicio, así como las notificaciones de contenido ilícito que recibimos y lo que hicimos con ellas. Los usamos para proteger el servicio y cumplir nuestras obligaciones como prestador de alojamiento.

## 3. Base jurídica

- **Vender y prestar un plan o una cuenta de Managed, y el soporte que incluyen:** ejecución del contrato con su organización (art. 6.1.b RGPD). Para las personas que actúan por esa organización: nuestro interés legítimo en tratar con los representantes de nuestro cliente (art. 6.1.f).
- **Facturas, contabilidad y registros fiscales:** obligación legal (art. 6.1.c).
- **Correos de quien no tiene plan:** nuestro interés legítimo en responder (art. 6.1.f).
- **Recuento de visitas, datos técnicos de cada petición y registros de seguridad y abuso:** nuestro interés legítimo en entregar y proteger el sitio y el servicio (art. 6.1.f). Atender las notificaciones de contenido ilícito es además una obligación legal (Reglamento (UE) 2022/2065, de Servicios Digitales).
- **El código de un solo uso que enviamos al darse de alta o entrar:** las medidas previas al contrato con su organización que usted pide, y su ejecución (art. 6.1.b), o, para las personas que actúan por esa organización, nuestro interés legítimo en comprobar quién abre o usa la cuenta (art. 6.1.f).
- **El recuento de intentos de alta y de entrada:** nuestro interés legítimo en prevenir abusos del servicio (art. 6.1.f).
- **Los recuentos de dónde nos conocieron las cuentas nuevas:** nuestro interés legítimo en saber por qué canales nos llegan clientes (art. 6.1.f).
- **El registro del borrado de una cuenta y los mensajes en que se pidió, y la aceptación de los documentos:** nuestro interés legítimo en demostrar que hicimos lo que se nos pidió y en atender reclamaciones (art. 6.1.f).
- **Datos del servicio de Managed:** nuestro interés legítimo en operar, mantener y mejorar el servicio (art. 6.1.f). Estos registros pueden referirse a una persona, por ejemplo cuando la cuenta es de un profesional individual.

No usamos sus datos para publicidad, no los vendemos y no enviamos correos comerciales.

## 4. Cuánto tiempo los conservamos

- **Facturación de los planes de soporte:** el tiempo que exige la normativa fiscal y mercantil española, hoy hasta seis años desde el final del ejercicio al que se refieren.
- **Datos de la cuenta de Managed:** mientras la cuenta esté activa. Al borrar la cuenta, su correo, sus proyectos, sus claves de API, sus sesiones y sus totales de uso se eliminan de los sistemas activos en un plazo máximo de 30 días naturales desde una solicitud válida o, si el servicio termina sin ella, de 60 días desde su fin.
- **Copias de recuperación de la base de datos de Managed:** los datos de una cuenta borrada pueden permanecer en ellas 7 días como máximo. Las copias de seguridad de la plataforma que gestiona Neon siguen las políticas del proveedor.
- **Alta y entrada:** el correo guardado junto a un código de un solo uso, hasta aproximadamente un día después de que el código caduque; los resúmenes que sirven para contar intentos, 8 días.
- **Recuentos de dónde nos conocieron las cuentas nuevas:** 12 meses desde el inicio de cada semana.
- **Registro de cada borrado de cuenta:** 12 meses. Contiene solo identificadores internos, fechas y recuentos, y sirve para demostrar que se hizo y repetirlo tras una restauración. Los mensajes en que se pidió y confirmó el borrado, con el correo desde el que llegaron, se conservan como máximo 12 meses, para demostrar quién lo pidió y que se hizo, y para atender reclamaciones. Se guardan separados de los sistemas del servicio, con acceso restringido, y no se usan para nada más. Los eliminamos antes si dejan de ser necesarios.
- **Correos que le envía el servicio, como los códigos de un solo uso:** Cloudflare conserva un registro de cada uno, con la dirección y el asunto, durante 31 días. Si una dirección rechaza nuestro correo o lo marca como no deseado, Cloudflare puede conservarla más tiempo en una lista de direcciones a las que no se escribe.
- **Correos de soporte:** mientras el plan o la cuenta estén activos y durante un año después.
- **Su aceptación de los documentos de Managed,** con el correo, la empresa, la persona que aceptó, las versiones y la fecha: mientras la cuenta esté activa y durante un año después, para demostrar lo acordado y atender reclamaciones. El acceso es restringido y, una vez borrada la cuenta, se guarda separada de los sistemas del servicio.
- **Material de revisión:** se borra al cerrar la revisión, salvo el informe escrito, que se conserva con los correos de soporte.
- **Registros de seguridad y abuso generados y gestionados por Filelayer:** 12 meses, salvo que una investigación o una obligación legal justifique una conservación superior.
- **Registro de brechas de seguridad:** 3 años desde el día en que se cierra cada una. Contiene los hechos, los efectos, las medidas tomadas, las fechas y los identificadores internos de las cuentas afectadas. La ley nos obliga a documentar toda brecha, pero no fija un plazo. Este lo fijamos nosotros, para disponer de evidencia de los incidentes, las decisiones y las medidas correctoras, y atender posibles reclamaciones.
- **Registros operativos y de seguridad gestionados por subencargados, como Neon:** conforme a las políticas y condiciones aplicables del proveedor, con las garantías de seguridad y limitación de conservación correspondientes.
- **Datos del servicio de Managed:** los registros de peticiones, incluidas las fallidas, 3 meses; los registros adicionales de códigos de error, 7 días; las mediciones por hora del almacenamiento usado, 3 meses; el registro de los avisos de uso que le enviamos por correo (qué límite, el porcentaje, el mes, cuándo se envió y cuántos intentos hicieron falta), 3 meses.

## 5. Quién los recibe

Estos proveedores tratan los datos por nuestra cuenta o según sus propias condiciones, solo en lo que necesita su servicio:
- **Stripe, para los planes de soporte:** cobro, pagos, facturas, cálculo de impuestos y portal del cliente.
- **Google, mediante Google Workspace:** las direcciones de correo de Filelayer, el correo corporativo, las comunicaciones de soporte y el registro de su aceptación de los documentos de Managed.
- **Cloudflare:** alojamiento de filelayer.dev, analítica web y, en Managed, almacenamiento y entrega del servicio y envío de sus correos.
- **Databricks, Inc. (servicio Neon):** la base de datos de Managed, con instancia de la región UE en Fráncfort y de la región EE. UU. en la ubicación estadounidense contratada.

- **GitHub:** las tareas automáticas que despliegan y vigilan el servicio. Pueden tratar identificadores internos de cuentas o proyectos, que no guardamos en los registros de GitHub. Las actualizaciones de las bases de datos se ejecutan en máquinas de GitHub con acceso de administrador: no están hechas para leer ni registrar los datos de las bases, pero técnicamente podrían alcanzarlos.

Google, Cloudflare y Databricks actúan como encargados nuestros para los datos que les confiamos. Cloudflare declara ser responsable independiente de los datos de red que deriva del tráfico para operar y proteger su propia red. Stripe actúa como encargado nuestro para gestionar los pagos, y como responsable para sus propios fines, como prevenir el fraude, cumplir sus obligaciones legales y mejorar sus productos. También comunicamos datos a la Administración tributaria, los juzgados y otros organismos públicos cuando la ley lo exige.

## 6. Transferencias fuera del Espacio Económico Europeo

Algunos proveedores pueden tratar datos desde fuera del Espacio Económico Europeo. Antes de activar cada proveedor y región, verificamos la entidad contratante, la ubicación efectiva del tratamiento y el mecanismo de transferencia aplicable. Cuando corresponda, utilizamos una decisión de adecuación (incluido el Marco de Privacidad de Datos UE-EE. UU. únicamente si la entidad receptora está certificada para el tratamiento correspondiente) o las cláusulas contractuales tipo de la Comisión Europea, junto con las medidas complementarias que resulten necesarias. En Managed, los archivos, nombres y metadatos de cada proyecto se almacenan en la región seleccionada por el cliente al crear el proyecto (UE o EE. UU.). Los datos de cuenta se gestionan desde la UE. Los datos del servicio se guardan en la UE y en el servicio de analítica de Cloudflare, sea cual sea la región del proyecto. Las peticiones y las descargas pasan por la red global de Cloudflare, sea cual sea la región del proyecto. La región es una elección de dónde se almacenan esos archivos, nombres y metadatos, no una garantía de que todos los datos ni todas las operaciones permanezcan en ella. La selección de la región EE. UU. implica que el cliente instruye el almacenamiento de los archivos, nombres y metadatos del proyecto en esa región; las transferencias ulteriores se ampararán en el mecanismo legal aplicable.

## 7. Sus derechos

Puede pedirnos acceso a sus datos, su rectificación, su supresión, la limitación del tratamiento o su portabilidad. Puede oponerse al tratamiento basado en nuestro interés legítimo y retirar su consentimiento en cualquier momento. Escríbanos a privacy@filelayer.dev. Respondemos en un mes. Algunos datos, como las facturas, debemos conservarlos durante los plazos del apartado 4 aunque nos pida borrarlos.

Si usted es usuario final de una aplicación construida sobre Filelayer Managed, diríjase primero a esa aplicación: es la responsable de sus archivos. Nosotros la ayudaremos a responderle.

Si cree que no hemos tratado bien sus datos, puede reclamar ante la Agencia Española de Protección de Datos (aepd.es) o ante la autoridad del país donde viva o trabaje.

## 8. Cambios

Si cambiamos esta política en algo que le afecte, actualizaremos esta página y avisaremos por correo, antes de que se aplique, a los clientes con un plan o una cuenta activos.

*Última actualización: 30 de diciembre de 2026*
