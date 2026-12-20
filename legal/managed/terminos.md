# Términos de servicio de Filelayer Managed

Estos términos son un acuerdo entre Technology Pro Bono S.L., NIF B88502364, con domicilio en Paseo de la Castellana 43, 28046 Madrid (España) ("nosotros"), y la organización que abre una cuenta de Filelayer Managed ("usted"). Al abrir la cuenta o usar el servicio, usted los acepta en nombre de esa organización y declara que tiene facultades para hacerlo.

## 1. Definiciones

- **Servicio:** Filelayer Managed. Es la API de Filelayer operada por nosotros tras un endpoint HTTPS, con el almacenamiento, la base de datos, la entrega y las herramientas que operamos para ella.
- **Su aplicación:** el software que usted construye y que usa el servicio.
- **Usuarios finales:** las personas y organizaciones que usan su aplicación.
- **Contenido del cliente:** los archivos, metadatos y demás datos que usted o sus usuarios finales envían al servicio. Incluye los identificadores de usuarios y de workspaces que envía su aplicación y el resumen de peticiones que se describe en la cláusula 5.
- **Datos de la cuenta:** los datos que necesitamos para gestionar la cuenta: su correo, los nombres de sus proyectos y claves de API, sus sesiones y el uso.
- **Datos del servicio:** los registros técnicos que guardan los servidores de Managed sobre las peticiones de cada proyecto: los identificadores de la petición y de la subida, si la hay, la hora, el proyecto, la operación, la región, el resultado, las unidades de uso y los bytes y, en las peticiones fallidas, el código de error. No incluyen nombres de archivo, contenido de archivos, identificadores de usuario ni claves de idempotencia, ni tampoco el resumen de peticiones que describe la cláusula 5, que es contenido del cliente.

## 2. Solo empresas y profesionales

El servicio se ofrece exclusivamente a personas jurídicas, empresas y profesionales que actúan en el ámbito de su actividad empresarial o profesional. Al contratar, usted confirma que actúa con ese carácter y que tiene facultades para obligar a la organización. Podemos solicitar información razonable para verificarlo. No está permitido contratar el servicio para fines personales o domésticos.

## 3. El servicio

- Prestamos el servicio tal como lo describe su documentación en el momento de uso. Podemos mejorarlo o cambiarlo. Si un cambio reduce de forma material una función de la que usted depende, se lo avisaremos con al menos 30 días de antelación, salvo que el cambio venga exigido por la seguridad o por la ley.
- **Región de almacenamiento.** Al crear cada proyecto, usted selecciona la región UE o EE. UU. Los archivos y metadatos de ese proyecto se almacenan en la región seleccionada. Seleccionar una región no significa que todos los datos ni todas las operaciones permanezcan en ella. Para prestar el servicio guardamos además en la UE algunos datos de todos los proyectos, también de los de EE. UU. Las peticiones y las descargas pasan por la red global de Cloudflare, sea cual sea la región que seleccione. La cláusula 6 del DPA enumera ambas cosas. Usted acepta esta organización al abrir la cuenta, para todos los proyectos que cree en cualquiera de las dos regiones, y forma parte de sus instrucciones. Los datos de cuenta y autenticación se gestionan desde la UE. La disponibilidad de cada región se indica en la documentación.
- **Beta.** Mientras el servicio, o parte de él, lleve la etiqueta de beta, se presta sin compromiso de nivel de servicio y puede tener los límites que describa la documentación.
- El servicio es de código cerrado. **Filelayer Core**, la librería autoalojable, sigue bajo la licencia Apache 2.0. Estos términos no la modifican ni la restringen.

## 4. Su cuenta y sus claves de API

- Usted responde de todo lo que se haga con su cuenta y sus claves. Manténgalas en secreto y rótelas si cree que una se ha expuesto.
- Avísenos sin dilación indebida en security@filelayer.dev si detecta un uso no autorizado de su cuenta.
- Usted decide qué usuarios finales actúan a través de su aplicación y con qué permisos. El servicio aplica los permisos que su aplicación le pide aplicar. No sabe quiénes son sus usuarios finales salvo que su aplicación se lo indique.

## 5. Contenido del cliente y protección de datos

- Usted conserva todos los derechos sobre el contenido del cliente. Nos concede solo los derechos necesarios para almacenarlo, procesarlo y entregarlo con el fin de prestar el servicio.
- Sobre los datos personales que contenga, usted es el responsable del tratamiento y nosotros el encargado. Ese tratamiento se rige por el **contrato de encargado del tratamiento**, que forma parte de estos términos.
- No accedemos al contenido del cliente salvo en estos casos: para prestar el servicio; para atender una petición de soporte suya; para investigar un abuso conforme a la política de uso aceptable; por seguridad; o cuando la ley lo exija.
- **Datos del servicio.** Tratamos los datos del servicio como responsables, para operar, mantener y mejorar el servicio, conforme a nuestra política de privacidad. No forman parte del contenido del cliente ni se rigen por el DPA. Los registros de peticiones, incluidas las fallidas, se conservan durante 3 meses. Los registros adicionales de códigos de error se conservan durante 7 días.
- **Peticiones repetidas.** Cuando su aplicación envía una clave de idempotencia, calculamos un resumen con clave (hash) a partir del proyecto y de valores que envía su aplicación: el identificador de usuario, esa clave y el contenido de la petición, que puede incluir el nombre del archivo. El resumen es distinto de esos valores originales. Su única finalidad es reconocer la misma petición si se repite. Como se deriva de ellos, puede ser un dato personal seudonimizado. Es contenido del cliente: lo tratamos como encargados suyos, conforme al DPA, y lo eliminamos en un plazo máximo de 48 horas.

- **Categorías especiales de datos.** No puede utilizar el servicio para tratar categorías especiales de datos personales en el sentido del artículo 9 del RGPD, incluidos los datos de salud, los datos genéticos o biométricos dirigidos a identificar de manera unívoca a una persona, el origen racial o étnico, las opiniones políticas, las convicciones religiosas o filosóficas, la afiliación sindical o los datos relativos a la vida sexual o la orientación sexual, ni datos personales relativos a condenas e infracciones penales del artículo 10 del RGPD.

## 6. Uso aceptable

Usted debe cumplir la política de uso aceptable y hacer que sus usuarios finales la cumplan. La política forma parte de estos términos. Usted responde del contenido que sus usuarios finales suben a través de su aplicación.

## 7. El plan gratuito y sus límites

- Ofrecemos el servicio con un plan gratuito. Lo que incluye está publicado en https://filelayer.dev/pricing. No lo cobramos ni pedimos una tarjeta de pago.
- Si más adelante ofrecemos planes de pago, su cuenta solo pasará a uno si usted lo elige, tras aceptar los términos que se le apliquen.
- **Cómo se cuenta el almacenamiento.** Es lo que su cuenta almacena en cada momento, incluidos los archivos en la papelera, hasta que vence su plazo, y las subidas en curso. Un GB son 1.000.000.000 de bytes.
- **Cuando se agotan las unidades del mes,** se rechazan las subidas nuevas y no se borra nada. Los enlaces compartidos y los archivos públicos dejan de abrirse antes, al llegar al 80 % de las unidades del mes. Puede seguir listando y borrando archivos, y ver y revocar enlaces compartidos. También puede descargar archivos con su clave de API, hasta un margen adicional cada mes del 10 % de las unidades mensuales del plan. Ese margen no abarca los enlaces compartidos ni los archivos públicos. Las unidades vuelven a estar disponibles el mes siguiente.
- **Cuando una subida nueva no cabe en el almacenamiento que queda,** se rechaza. Lo demás sigue funcionando. El almacenamiento no se renueva cada mes: vuelve a haber sitio cuando los archivos salen definitivamente de la papelera, y puede tardar alrededor de una hora en notarse.
- Avisamos por correo al titular de la cuenta cuando vemos que el uso se acerca a esos límites. Si sube deprisa, el aviso puede llegar cuando ya se ha alcanzado uno.
- Podemos reducir lo que incluye el plan gratuito avisando con al menos 30 días de antelación. Si no acepta el cambio, puede cancelar antes de que se aplique.

## 8. Seguridad y confidencialidad

- Protegemos el contenido del cliente con las medidas técnicas y organizativas que describe el DPA. Incluyen cifrado en tránsito y en reposo, aislamiento entre clientes y acceso restringido de nuestro personal. Los archivos son privados por defecto y nuestro personal no accede ordinariamente al contenido del cliente. Solo puede hacerlo de forma excepcional, cuando sea estrictamente necesario para prestar el soporte que usted solicite, investigar abusos, proteger la seguridad o cumplir una obligación legal, y siempre personal autorizado, sujeto a confidencialidad y a controles de acceso. Las acciones administrativas quedan registradas cuando la infraestructura lo permite.
- Cada parte mantendrá confidencial la información no pública que reciba de la otra y la usará solo para este acuerdo.

## 9. Suspensión

Podemos suspender todo el servicio o parte de él, con aviso previo cuando sea posible, si:
- usted incumple de forma grave estos términos o la política de uso aceptable;
- existe un riesgo de seguridad para el servicio o para otros clientes;
- la ley o una autoridad lo exigen.

Limitaremos la suspensión a lo necesario y la levantaremos cuando se haya resuelto la causa.

## 10. Duración, terminación y sus datos

- Estos términos se aplican mientras tenga una cuenta. Usted puede cancelar en cualquier momento. Nosotros podemos terminar el acuerdo con 30 días de preaviso, o de inmediato ante un incumplimiento grave o reiterado.
- **Exportación y borrado.** Tras la terminación, usted dispone de 30 días para exportar el contenido del cliente mediante la API. Durante ese plazo, descargar archivos con su clave de API para exportarlos no gasta unidades; abrir enlaces compartidos y archivos públicos, sí. Una vez finalizado ese plazo, eliminamos el contenido del cliente de los sistemas activos en un plazo máximo adicional de 30 días.
- **Borrado de la cuenta a petición.** Si nos pide que borremos su cuenta, la eliminamos junto con su contenido del cliente de los sistemas activos en un plazo máximo de 30 días naturales desde una solicitud válida, sin esperar a que termine el plazo de exportación. La solicitud es válida cuando se ha confirmado desde el correo de la cuenta. Después del borrado ya no podrá exportar el contenido.
- **Lo que conservamos.** El correo de la cuenta se elimina de los sistemas activos con ella. Permanece un tiempo limitado en el registro de su aceptación de estos documentos, en los mensajes en que se pidió el borrado y en los registros de correos enviados, como explica la política de privacidad.
- **Plazos por categoría de datos:**

  - **Contenido del cliente en el almacenamiento de objetos (Cloudflare R2):** se elimina del almacenamiento activo conforme a nuestro procedimiento de supresión y dentro de los plazos anteriores. Un archivo en la papelera sigue en el almacenamiento activo. **No guardamos una copia de seguridad de los archivos.** Una vez eliminado un archivo del almacenamiento activo, ni usted ni nosotros podemos recuperarlo. Conserve su propia copia de los archivos que no pueda permitirse perder.
  - **Datos activos en la base de datos:** se eliminan dentro de los plazos anteriores.
  - **Copias de recuperación de la base de datos gestionadas por nosotros:** configuramos una ventana de restauración de un máximo de 7 días. Este plazo describe la capacidad de recuperación configurada y no constituye una garantía de eliminación de todas las copias o registros internos de la infraestructura del proveedor.
  - **Copias de seguridad de la plataforma gestionadas por Neon:** Neon, como subencargado, mantiene copias de seguridad de su plataforma conforme a sus propias políticas y condiciones. No controlamos su plazo de conservación y no garantizamos un plazo específico de eliminación para esas copias. Neon debe aplicar las medidas de seguridad y las obligaciones de protección de datos que le correspondan como subencargado.
  - **Registros operativos y de seguridad de Neon:** los registros operativos y de seguridad generados y gestionados por Neon, como subencargado, pueden contener determinados datos personales, incluidos identificadores técnicos y mensajes de error. Estos registros se utilizan para la operación, supervisión, seguridad y auditoría del servicio. Su conservación y eliminación se rigen por las políticas y condiciones aplicables del proveedor, que deberá aplicar medidas apropiadas de seguridad, limitar el acceso a personal autorizado y conservar dichos registros únicamente durante el tiempo necesario para las finalidades indicadas.
  - **Registros de ejecución de Cloudflare Workers:** con nuestra configuración y arquitectura, no contienen el contenido de los archivos y se conservan un máximo de 7 días.
  - **Registros de peticiones de la red de Cloudflare:** Cloudflare los conserva durante al menos 31 días. La cláusula 10 del DPA describe qué pueden contener y el papel de Cloudflare en cada tratamiento.

  Las copias de recuperación de la base de datos no se utilizan para recuperar datos eliminados, salvo cuando resulte necesario restaurar el servicio o cumplir una obligación de conservación que imponga la ley; si una restauración recupera datos que ya debían estar eliminados, volvemos a aplicar el procedimiento de supresión. Guardamos para ello un registro separado de los cambios de estado de archivos y enlaces: subidas completadas, borrados, restauraciones, enlaces creados o revocados y descargas hechas con ellos. Contiene solo identificadores internos, el estado y el acceso de cada archivo, subida o enlace, las horas y el número de descargas gastadas, se guarda en la región del proyecto y se elimina a los 8 días. Los cambios hechos en los minutos anteriores a un fallo pueden no constar en él; si una restauración ha podido deshacer alguno, indicamos a los clientes afectados qué periodo deben revisar. Se exceptúan los datos cuya conservación exija la ley, cuyo tratamiento se limita a esa finalidad. Esos datos quedan bloqueados, en la región del proyecto y con acceso restringido, y se eliminan cuando termina la obligación.

## 11. Propiedad intelectual

El servicio, su software (salvo Filelayer Core, que está bajo Apache-2.0), su documentación y la marca Filelayer son nuestros. Si usted nos envía sugerencias, podemos usarlas sin obligación alguna hacia usted.

## 12. Garantías

Prestaremos el servicio con una diligencia razonable. Salvo los compromisos expresamente establecidos en estos términos y en la medida permitida por la ley, no ofrecemos garantías implícitas de comerciabilidad, idoneidad para un fin particular o disponibilidad ininterrumpida. Nada de esta cláusula excluye garantías o responsabilidades que no puedan excluirse legalmente.

## 13. Responsabilidad

- Ninguna de las partes responde de daños indirectos, lucro cesante ni pérdida de negocio.
- La responsabilidad total agregada de cada parte derivada del contrato se limita, en la medida permitida por la ley, a las cantidades pagadas o pagaderas por el cliente a Filelayer por el servicio afectado durante los 12 meses anteriores al hecho que origine la reclamación. Para las reclamaciones derivadas de una violación de datos personales imputable a una parte, el límite agregado será el doble de esa cantidad. Ningún límite se aplicará cuando la responsabilidad no pueda limitarse conforme a la ley, incluidos el dolo y los supuestos legalmente indisponibles, ni limitará las obligaciones de pago del cliente.

## 14. Indemnidad

Cada parte defenderá e indemnizará a la otra frente a reclamaciones de terceros, daños y costes razonables (incluidos honorarios legales) en la medida en que deriven directamente de: (a) el incumplimiento de sus obligaciones legales o contractuales; (b) la infracción de derechos de propiedad intelectual por materiales o tecnología que aporte; o (c) en el caso del cliente, el contenido del cliente o el uso del servicio por sus usuarios finales contrario a estos términos. La parte que solicite indemnización notificará la reclamación sin demora, permitirá a la otra controlar la defensa y cooperará razonablemente. No podrá alcanzarse un acuerdo que imponga obligaciones o admita responsabilidad de la otra parte sin su consentimiento.

## 15. Cambios de estos términos

Podemos actualizar estos términos. Los cambios materiales se avisarán con al menos 30 días de antelación, por correo al titular de la cuenta y en esta página. Si no acepta un cambio, puede cancelar antes de que se aplique.

## 16. Ley aplicable y jurisdicción

Estos términos se rigen por la ley española. Las partes se someten a los juzgados y tribunales de Madrid, salvo que una norma imperativa establezca otro fuero.

## 17. Disposiciones generales

- Estos términos, el DPA, la política de uso aceptable y, en su caso, el pedido forman el acuerdo completo.
- Si una cláusula es nula, el resto sigue en vigor.
- Ninguna de las partes puede ceder el acuerdo sin el consentimiento de la otra, salvo a quien le suceda en su negocio.
- Las notificaciones se envían al correo del titular de la cuenta y, a nosotros, a legal@filelayer.dev.
- Si la versión española y la inglesa difieren, prevalece la española.
