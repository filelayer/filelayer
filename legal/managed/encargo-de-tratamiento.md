# Contrato de encargado del tratamiento (art. 28 RGPD)

Este contrato forma parte de los términos de servicio de Filelayer Managed. Lo celebran:
- el cliente titular de una cuenta de Filelayer Managed, como **responsable del tratamiento** ("el cliente");
- Technology Pro Bono S.L., NIF B88502364, con domicilio en Paseo de la Castellana 43, 28046 Madrid (España), como **encargado del tratamiento** ("Filelayer").

Si el cliente es a su vez encargado de sus propios clientes, Filelayer actúa como su subencargado, y el cliente responde de contar con las autorizaciones necesarias.

## 1. Objeto, duración, naturaleza y finalidad

- **Objeto:** almacenar, organizar, proteger, entregar y borrar los archivos y metadatos (contenido del cliente) que el cliente y sus usuarios finales envían a Filelayer Managed.
- **Duración:** la de los términos de servicio, más los plazos de exportación y borrado de la cláusula 10.
- **Naturaleza:** alojamiento, estructuración, control de acceso, entrega por red y registro de auditoría.
- **Finalidad:** prestar el servicio al cliente. Filelayer no trata el contenido del cliente para fines propios.

Las categorías de datos y de interesados figuran en el **anexo I**.

## 2. Instrucciones

Filelayer trata los datos personales solo siguiendo instrucciones documentadas del cliente. Son instrucciones los términos de servicio, este contrato, la configuración de la cuenta y las llamadas a la API de la aplicación del cliente. Incluyen la región que el cliente selecciona para cada proyecto y el almacenamiento, el tratamiento y los registros que describe la cláusula 6, que el cliente conoce y acepta al abrir la cuenta, para todos sus proyectos en cualquiera de las dos regiones. La excepción es el tratamiento que exija el Derecho de la Unión o de un Estado miembro; en ese caso, Filelayer informará al cliente antes de tratar los datos, salvo que esa ley lo prohíba. Filelayer avisará de inmediato al cliente si, en su opinión, una instrucción infringe la normativa de protección de datos.

## 3. Confidencialidad

Filelayer garantiza que las personas autorizadas a tratar los datos se han comprometido a respetar la confidencialidad o están sujetas a una obligación legal de confidencialidad.

- **Administradores de los workspaces del cliente.** Por defecto, no pueden leer los archivos privados de otros usuarios. Solo el cliente puede cambiarlo, en su configuración.
- **Personal de Filelayer.**
  - No accede ordinariamente al contenido del cliente. Solo puede hacerlo de forma excepcional, cuando sea estrictamente necesario para prestar el soporte que el cliente solicite, investigar abusos, proteger la seguridad o cumplir una obligación legal, y siempre personal autorizado, sujeto a confidencialidad y a controles de acceso.
  - Solo accede al contenido del cliente en los supuestos de la cláusula 5 de los términos de servicio.
  - El acceso a los sistemas donde se guarda ese contenido está limitado a las personas que Filelayer ha designado para operar el servicio. Lo que hacen en las cuentas de Filelayer en Cloudflare y GitHub queda en los registros de auditoría de esos proveedores. El proveedor de la base de datos no facilita a Filelayer un registro de los accesos directos a la base, así que Filelayer lleva su propio registro. Su personal debe anotar cada acceso manual a la base de datos de producción, también por la consola web del proveedor, antes de empezarlo: quién, cuándo, por qué, a qué sistema y, si la hay, la autorización o incidencia a la que corresponde. El registro está protegido contra cambios no autorizados y pocas personas pueden leerlo; quien administra la cuenta de almacenamiento de Filelayer podría quitar esa protección. Es una norma interna y no una barrera técnica: Filelayer no tiene medios para detectar un acceso que no se haya anotado. El registro tampoco incluye los accesos del personal del proveedor a su propia infraestructura, que Filelayer no puede ver y que se rigen por el contrato con ese proveedor.
  - Filelayer opera esos sistemas con sus propias credenciales, y el cifrado en reposo lo aplica el proveedor de almacenamiento. Por eso, las medidas anteriores son organizativas y de control de acceso, no una imposibilidad técnica.

## 4. Seguridad

Filelayer aplica las medidas técnicas y organizativas del **anexo II** (art. 32 RGPD). Puede actualizarlas siempre que no baje el nivel global de protección.

## 5. Subencargados

- El cliente otorga una **autorización general** para que Filelayer recurra a subencargados. La lista vigente figura en el **anexo III**.
- Filelayer anunciará cada subencargado nuevo o sustituto con al menos **30 días** de antelación, por correo al titular de la cuenta y en https://filelayer.dev/subprocessors. El cliente puede oponerse en ese plazo por motivos razonables de protección de datos. Si las partes no resuelven la oposición, el cliente puede terminar el servicio afectado sin penalización.
- Filelayer impone a cada subencargado las mismas obligaciones de protección de datos que este contrato y responde ante el cliente de sus subencargados.

## 6. Transferencias internacionales

Los archivos de cada proyecto, con sus nombres, metadatos, permisos y registros de auditoría, se almacenan en la región seleccionada por el cliente al crearlo: UE o EE. UU.

Seleccionar una región es elegir dónde se almacenan esos archivos y datos. No garantiza que todos los datos ni todas las operaciones permanezcan en ella. **Seleccionar EE. UU. no significa que todos los datos del proyecto se almacenen solo en EE. UU.:** una parte se almacena en la UE para todos los proyectos. **Seleccionar la UE no significa que cada petición y cada descarga se procesen solo en la UE:** pasan por la red global de Cloudflare. En detalle:

- **Se almacenan en la UE para todos los proyectos:** 
  - los datos de la cuenta, con sus sesiones, sus claves de API en forma de resumen y sus aceptaciones de regiones;
  - el nombre, los ajustes y la región de cada proyecto, y la dirección pública de la aplicación del cliente;
  - los registros de uso, porque los límites se cuentan en un solo sitio para todas las regiones: unidades, almacenamiento medido cada hora, y el identificador, el tamaño y la hora de cada subida;
  - los registros de peticiones fallidas, las alertas del servicio y los contadores que previenen abusos;
  - los registros de borrados, con identificadores internos de proyectos y archivos, y el registro de accesos manuales a la base de datos de producción.

  Estos datos no incluyen archivos, nombres de archivo ni los identificadores de usuario que envía la aplicación.
- **Registros de peticiones en el servicio de analítica de Cloudflare:** proyecto, operación, región, resultado, unidades de uso y bytes, sin nombres de archivo ni identificadores de usuarios. No se guardan en la región del proyecto.
- **Pasan por otro lugar, sin que Filelayer los almacene allí:** Cloudflare recibe cada petición y cada descarga en su red global, normalmente en el centro de datos más cercano a quien la hace, que puede estar fuera de la región seleccionada. Allí pueden procesarse nombres, metadatos y contenido de archivos, de camino a la región del proyecto o desde ella. Los registros de peticiones de la propia Cloudflare también pueden guardarse fuera de la región seleccionada; los describe la cláusula 10.
- **Subencargados de los proveedores:** los proveedores del anexo III usan otras empresas, algunas fuera del Espacio Económico Europeo. Neon, por ejemplo, usa Grafana Labs, en Estados Unidos, para servicios de infraestructura, y no excluye los proyectos de la UE.

Cuando el acceso o almacenamiento implique una transferencia internacional de datos personales, Filelayer aplicará el mecanismo del capítulo V del RGPD que corresponda, incluidas, cuando proceda, las cláusulas contractuales tipo de la Decisión de Ejecución (UE) 2021/914 y una evaluación del impacto de la transferencia. La selección de la región EE. UU. constituye una instrucción documentada del cliente para almacenar en ella los archivos y datos del proyecto que se indican al principio de esta cláusula.

## 7. Asistencia con los derechos de los interesados

La API permite al cliente listar los archivos que subió un usuario, descargarlos y borrarlos sin ayuda de Filelayer. Un archivo borrado permanece en la papelera durante el plazo que fije el cliente. Una vez finalizado ese plazo, Filelayer elimina el contenido del archivo junto con su nombre y sus metadatos libres, y elimina su vínculo con los usuarios que lo subieron, lo compartieron o lo borraron. Solo quedan registros mínimos de auditoría, durante el plazo de la cláusula 10. Las copias de recuperación de la base de datos pueden contener todavía el nombre, los metadatos y ese vínculo durante el plazo de la cláusula 10. Los identificadores de usuarios y de workspaces que envía la aplicación permanecen hasta que se eliminan los datos del proyecto. Para rectificar un archivo, el cliente sube la versión corregida y borra la anterior. Si un interesado se dirige directamente a Filelayer, Filelayer trasladará la solicitud al cliente sin dilación indebida y no la contestará salvo instrucción del cliente.

## 8. Violaciones de la seguridad de los datos

- Filelayer notificará al cliente **sin dilación indebida, y en todo caso en un plazo de 48 horas** desde que tenga conocimiento de una violación que afecte al contenido del cliente.
- La notificación incluirá lo conocido según el art. 33.3 RGPD: la naturaleza de la violación, las categorías y el número aproximado de interesados y registros afectados, las consecuencias probables, las medidas adoptadas o propuestas y un punto de contacto. La información que aún no esté disponible se facilitará de forma gradual.
- Filelayer ayudará al cliente a cumplir sus propias obligaciones de notificación de los arts. 33 y 34.

## 9. Otra asistencia

Filelayer prestará una ayuda razonable, teniendo en cuenta la naturaleza del tratamiento y la información de que disponga, para las evaluaciones de impacto y las consultas previas del cliente (arts. 35 y 36). La ayuda que vaya más allá de la documentación podrá facturarse a la tarifa vigente de asistencia extraordinaria, comunicada al cliente y aceptada por este antes de iniciar el trabajo, acordada de antemano.

## 10. Fin del tratamiento

Al terminar el servicio, el cliente puede exportar el contenido del cliente durante 30 días. Una vez finalizado ese plazo, Filelayer lo elimina de los sistemas activos en un plazo máximo adicional de 30 días.

Si el cliente pide que se borre su cuenta, Filelayer elimina la cuenta y su contenido del cliente de los sistemas activos en un plazo máximo de 30 días naturales desde una solicitud válida, sin esperar a que termine el plazo de exportación. La solicitud es válida cuando se ha confirmado desde el correo de la cuenta.

Los plazos por categoría de datos son los siguientes:

- **Contenido del cliente en el almacenamiento de objetos (Cloudflare R2):** se elimina del almacenamiento activo conforme al procedimiento de supresión de Filelayer y dentro de los plazos anteriores. Un archivo en la papelera sigue en el almacenamiento activo. **Filelayer no guarda una copia de seguridad de los archivos.** Una vez eliminado un archivo del almacenamiento activo, ni el cliente ni Filelayer pueden recuperarlo.
- **Datos activos en la base de datos:** se eliminan dentro de los plazos anteriores.
- **Registros de auditoría:** muestran quién actuó sobre qué archivo, cuándo, y si se permitió o se denegó. Se conservan por cuenta del cliente, para la seguridad, la trazabilidad y la defensa de reclamaciones, con acceso restringido, durante un máximo de 90 días. El cliente puede fijar un plazo más corto, de 30 días como mínimo, y puede exportarlos para conservarlos más tiempo en sus propios sistemas. Se eliminan con la cuenta.
- **Resumen de peticiones para la idempotencia:** cuando la aplicación envía una clave de idempotencia, Filelayer calcula un resumen con clave (hash) a partir del proyecto y de valores que envía la aplicación: el identificador de usuario, esa clave y el contenido de la petición, que puede incluir el nombre del archivo. Esos valores originales son contenido del cliente y se les aplican los plazos anteriores. El resumen es distinto de ellos. Su única finalidad es reconocer la misma petición si se repite. Como se deriva de ellos, puede ser un dato personal seudonimizado. Filelayer lo calcula y lo guarda solo como encargado del cliente, para prestar esa función. Se elimina en un plazo máximo de 48 horas.
- **Copias de recuperación de la base de datos gestionadas por Filelayer:** Filelayer configura una ventana de restauración de un máximo de 7 días. Este plazo describe la capacidad de recuperación configurada y no constituye una garantía de eliminación de todas las copias o registros internos de la infraestructura del proveedor.
- **Copias de seguridad de la plataforma gestionadas por Neon:** Neon, como subencargado, mantiene copias de seguridad de su plataforma conforme a sus propias políticas y condiciones. Filelayer no controla su plazo de conservación y no garantiza un plazo específico de eliminación para esas copias. Neon debe aplicar las medidas de seguridad y las obligaciones de protección de datos que le correspondan como subencargado.
- **Registros operativos y de seguridad de Neon:** los registros operativos y de seguridad generados y gestionados por Neon, como subencargado, pueden contener determinados datos personales, incluidos identificadores técnicos y mensajes de error. Estos registros se utilizan para la operación, supervisión, seguridad y auditoría del servicio. Su conservación y eliminación se rigen por las políticas y condiciones aplicables del proveedor, que deberá aplicar medidas apropiadas de seguridad, limitar el acceso a personal autorizado y conservar dichos registros únicamente durante el tiempo necesario para las finalidades indicadas.
- **Registros de ejecución de Cloudflare Workers:** con la configuración y la arquitectura de Filelayer, no contienen el contenido de los archivos y se conservan un máximo de 7 días.
- **Registros de peticiones de la red de Cloudflare:** Cloudflare conserva durante al menos 31 días un registro de cada petición al servicio. Filelayer no amplía ese plazo ni exporta esos registros. El papel de Cloudflare depende del tratamiento:
  - Es **subencargado** cuando transporta y almacena contenido del cliente y cuando guarda los registros de peticiones que pone a disposición de Filelayer. Ese tratamiento se rige por su contrato de encargado con Filelayer.
  - Declara ser **responsable independiente** de lo que llama datos de red, que deriva del tráfico para operar y proteger su propia red y que pueden incluir direcciones IP. Ese tratamiento se rige por su política de privacidad, y Filelayer no decide sobre él.

  La dirección de una petición puede contener identificadores generados por Filelayer (como los de proyectos, archivos y subidas), nombres de operación, fechas, límites, valores de filtro y cursores de listado. Las claves de acceso y los secretos de los enlaces compartidos viajan en cabeceras. Hay dos excepciones, porque el archivo se envía o se recibe directamente en esa dirección: el token cifrado de una descarga, válido durante 5 minutos, y la firma de la dirección de una subida, válida durante 15 minutos como máximo. Filelayer no introduce intencionadamente en la dirección de una petición el contenido de los archivos, nombres de archivo, metadatos libres, ni identificadores o correos de usuarios finales. Cloudflare puede guardar estos registros en sus centros de datos centrales de cualquier parte del mundo, sea cual sea la región del proyecto. El registro puede incluir datos técnicos de la petición, como la dirección IP.

Las copias de recuperación de la base de datos no se utilizan para recuperar datos eliminados, salvo cuando resulte necesario restaurar el servicio o cumplir una obligación de conservación que imponga el Derecho de la Unión o de un Estado miembro; si una restauración recupera datos que ya debían estar eliminados, se vuelve a aplicar el procedimiento de supresión. Filelayer guarda para ello un registro separado de los cambios de estado de archivos y enlaces: subidas completadas, borrados, restauraciones, enlaces creados o revocados y descargas hechas con ellos. Contiene solo identificadores internos, el estado y el acceso de cada archivo, subida o enlace, las horas y el número de descargas gastadas, se guarda en la región del proyecto y se elimina a los 8 días. Los cambios hechos en los minutos anteriores a un fallo pueden no constar en él; si una restauración ha podido deshacer alguno, Filelayer indica a los clientes afectados qué periodo deben revisar. Se exceptúan los datos cuya conservación exija el Derecho de la Unión o de un Estado miembro, cuyo tratamiento se limita a esa finalidad. Esos datos quedan bloqueados, en la región del proyecto y con acceso restringido, y se eliminan cuando termina la obligación. Filelayer confirmará el borrado por escrito si se le pide.

## 11. Auditorías

- Filelayer pondrá a disposición del cliente la información necesaria para demostrar el cumplimiento del art. 28: este contrato, el anexo II, la lista de subencargados y, cuando existan, sus informes o certificaciones de seguridad.
- El cliente puede realizar una auditoría, por sí o mediante un auditor independiente sujeto a confidencialidad, como máximo una vez al año, con 30 días de preaviso y a su costa. También puede hacerse en cualquier momento tras una violación de seguridad o a petición de una autoridad de control.

## 12. Responsabilidad y prevalencia

La responsabilidad derivada de este contrato sigue los términos de servicio, salvo donde la normativa de protección de datos no permita limitarla. Si este contrato y los términos de servicio se contradicen en materia de tratamiento de datos personales, prevalece este contrato.

---

## Anexo I. Datos e interesados

- **Interesados:** los usuarios finales del cliente y cualquier persona cuyos datos aparezcan en los archivos que suban; el personal del cliente que usa la cuenta.
- **Categorías de datos:**
  - contenido de archivos de cualquier tipo subidos por la aplicación del cliente;
  - metadatos de archivos (nombre, tipo, tamaño, fechas, propietario, workspace y metadatos libres);
  - identificadores de usuarios y workspaces enviados por la aplicación;
  - resúmenes con clave (hash) de las peticiones que llevan una clave de idempotencia, descritos en la cláusula 10;
  - registros de auditoría (quién actuó sobre qué archivo, cuándo, y si se permitió o se denegó). Los registros de auditoría no guardan direcciones IP.
- **Categorías especiales:** No se admiten categorías especiales de datos del artículo 9 del RGPD ni datos relativos a condenas e infracciones penales del artículo 10 del RGPD.
- **Frecuencia:** continua mientras se usa el servicio.

## Anexo II. Medidas técnicas y organizativas

1. Cifrado en tránsito (TLS 1.2 o superior) y en reposo (por el proveedor de almacenamiento).
2. Aislamiento lógico entre clientes y entre workspaces. Toda lectura requiere una de estas tres cosas: un usuario con permiso; un enlace compartido vigente creado por un usuario con permiso; o un archivo que el cliente haya hecho público.
3. Archivos privados por defecto. Los archivos se entregan de tres formas:
   - mediante URL de descarga firmadas de corta duración;
   - mediante enlaces compartidos que caducan y que el cliente puede limitar y revocar;
   - mediante una ruta autenticada.

   Un archivo solo es público si el cliente activa esa opción y marca el archivo.
4. Registro de auditoría de las operaciones sobre archivos, incluidos los intentos denegados. Las descargas de archivos públicos no se registran una a una.
5. Acceso del personal a los sistemas de producción con mínimo privilegio y autenticación reforzada. Las acciones en las cuentas de Cloudflare y GitHub quedan en los registros de auditoría de esos proveedores. El personal de Filelayer debe anotar cada acceso manual a la base de datos de producción en un registro aparte, como describe la cláusula 3.
6. Secretos aislados del código y rotados ante cualquier sospecha de exposición.
7. Copias de recuperación de la base de datos, con pruebas de restauración cada tres meses. Filelayer no guarda copias de seguridad de los archivos. Un registro separado de los cambios de estado de archivos y enlaces, que se conserva 8 días, para volver a aplicarlos tras una restauración.
8. Procedimiento de divulgación de vulnerabilidades (SECURITY.md) y de gestión de violaciones de seguridad.
9. Purga de la papelera, y borrado de la cuenta al final del servicio y a petición, en los plazos de la cláusula 10.

## Anexo III. Subencargados

| Subencargado | Servicio | Ubicación de los datos | Base de transferencia |
|---|---|---|---|
| Cloudflare, Inc. | Almacenamiento de objetos (R2), red y entrega | Región de almacenamiento del proyecto (UE o EE. UU.) para los archivos; red global para recibir peticiones, para la entrega y para los registros de peticiones | Mecanismo aplicable del capítulo V RGPD, según entidad contratante, certificación y acceso efectivo; SCC cuando proceda |
| Databricks, Inc. (servicio Neon) | Base de datos de Managed (metadatos, permisos y auditoría) y sus registros operativos y de seguridad | Instancia en Fráncfort para proyectos UE e instancia en EE. UU. para proyectos EE. UU. La instancia de Fráncfort guarda además, para todos los proyectos, los datos indicados en la cláusula 6. Neon usa Grafana Labs (Estados Unidos) para servicios de infraestructura, en proyectos de las dos regiones | Mecanismo del capítulo V RGPD aplicable a la instancia y entidad contratada; SCC cuando proceda |
| Google LLC (Google Workspace) | Correo corporativo y soporte; el cliente debe evitar incluir contenido sensible en las solicitudes | UE/EE. UU. según configuración y servicio | Mecanismo del capítulo V RGPD aplicable; SCC o adecuación cuando proceda |

