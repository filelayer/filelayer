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

Filelayer trata los datos personales solo siguiendo instrucciones documentadas del cliente. Son instrucciones los términos de servicio, este contrato, la configuración de la cuenta y las llamadas a la API de la aplicación del cliente. La excepción es el tratamiento que exija el Derecho de la Unión o de un Estado miembro; en ese caso, Filelayer informará al cliente antes de tratar los datos, salvo que esa ley lo prohíba. Filelayer avisará de inmediato al cliente si, en su opinión, una instrucción infringe la normativa de protección de datos.

## 3. Confidencialidad

Filelayer garantiza que las personas autorizadas a tratar los datos se han comprometido a respetar la confidencialidad o están sujetas a una obligación legal de confidencialidad.

- **Administradores de los workspaces del cliente.** Por defecto, no pueden leer los archivos privados de otros usuarios. Solo el cliente puede cambiarlo, en su configuración.
- **Personal de Filelayer.**
  - No accede ordinariamente al contenido del cliente. Solo puede hacerlo de forma excepcional, cuando sea estrictamente necesario para prestar el soporte que el cliente solicite, investigar abusos, proteger la seguridad o cumplir una obligación legal, y siempre personal autorizado, sujeto a confidencialidad y a controles de acceso.
  - Solo accede al contenido del cliente en los supuestos de la cláusula 5 de los términos de servicio.
  - El acceso a los sistemas donde se guarda ese contenido está limitado a las personas que operan el servicio y queda registrado en los registros de auditoría de los proveedores.
  - Filelayer opera esos sistemas con sus propias credenciales, y el cifrado en reposo lo aplica el proveedor de almacenamiento. Por eso, las medidas anteriores son organizativas y de control de acceso, no una imposibilidad técnica.

## 4. Seguridad

Filelayer aplica las medidas técnicas y organizativas del **anexo II** (art. 32 RGPD). Puede actualizarlas siempre que no baje el nivel global de protección.

## 5. Subencargados

- El cliente otorga una **autorización general** para que Filelayer recurra a subencargados. La lista vigente figura en el **anexo III**.
- Filelayer anunciará cada subencargado nuevo o sustituto con al menos **30 días** de antelación, por correo al titular de la cuenta y en https://filelayer.dev/subprocessors. El cliente puede oponerse en ese plazo por motivos razonables de protección de datos. Si las partes no resuelven la oposición, el cliente puede terminar el servicio afectado sin penalización.
- Filelayer impone a cada subencargado las mismas obligaciones de protección de datos que este contrato y responde ante el cliente de sus subencargados.

## 6. Transferencias internacionales

El contenido y los metadatos de cada proyecto se almacenan en la región seleccionada por el cliente al crearlo: UE o EE. UU. Los datos de cuenta se gestionan desde la UE. Cuando el acceso o almacenamiento implique una transferencia internacional de datos personales, Filelayer aplicará el mecanismo del capítulo V del RGPD que corresponda, incluidas, cuando proceda, las cláusulas contractuales tipo de la Decisión de Ejecución (UE) 2021/914 y una evaluación del impacto de la transferencia. La selección de la región EE. UU. constituye una instrucción documentada del cliente para alojar el proyecto en dicha región.

## 7. Asistencia con los derechos de los interesados

La API permite al cliente listar los archivos que subió un usuario, descargarlos y borrarlos sin ayuda de Filelayer. Para rectificar un archivo, el cliente sube la versión corregida y borra la anterior. Si un interesado se dirige directamente a Filelayer, Filelayer trasladará la solicitud al cliente sin dilación indebida y no la contestará salvo instrucción del cliente.

## 8. Violaciones de la seguridad de los datos

- Filelayer notificará al cliente **sin dilación indebida, y en todo caso en un plazo de 48 horas** desde que tenga conocimiento de una violación que afecte al contenido del cliente.
- La notificación incluirá lo conocido según el art. 33.3 RGPD: la naturaleza de la violación, las categorías y el número aproximado de interesados y registros afectados, las consecuencias probables, las medidas adoptadas o propuestas y un punto de contacto. La información que aún no esté disponible se facilitará de forma gradual.
- Filelayer ayudará al cliente a cumplir sus propias obligaciones de notificación de los arts. 33 y 34.

## 9. Otra asistencia

Filelayer prestará una ayuda razonable, teniendo en cuenta la naturaleza del tratamiento y la información de que disponga, para las evaluaciones de impacto y las consultas previas del cliente (arts. 35 y 36). La ayuda que vaya más allá de la documentación podrá facturarse a la tarifa vigente de asistencia extraordinaria, comunicada al cliente y aceptada por este antes de iniciar el trabajo, acordada de antemano.

## 10. Fin del tratamiento

Al terminar el servicio, el cliente puede exportar el contenido del cliente durante 30 días. Una vez finalizado ese plazo, Filelayer lo elimina de los sistemas activos en un plazo máximo adicional de 30 días.

Los plazos por categoría de datos son los siguientes:

- **Contenido del cliente en el almacenamiento de objetos (Cloudflare R2):** se elimina conforme al procedimiento de supresión de Filelayer y dentro de los plazos anteriores. El almacenamiento no conserva versiones ni réplicas de los objetos eliminados.
- **Datos activos en la base de datos:** se eliminan dentro de los plazos anteriores.
- **Copias de recuperación de la base de datos gestionadas por Filelayer:** Filelayer configura una ventana de restauración de un máximo de 7 días. Este plazo describe la capacidad de recuperación configurada y no constituye una garantía de eliminación de todas las copias o registros internos de la infraestructura del proveedor.
- **Copias de seguridad de la plataforma gestionadas por Neon:** Neon, como subencargado, mantiene copias de seguridad de su plataforma conforme a sus propias políticas y condiciones. Filelayer no controla su plazo de conservación y no garantiza un plazo específico de eliminación para esas copias. Neon debe aplicar las medidas de seguridad y las obligaciones de protección de datos que le correspondan como subencargado.
- **Registros operativos y de seguridad de Neon:** los registros operativos y de seguridad generados y gestionados por Neon, como subencargado, pueden contener determinados datos personales, incluidos identificadores técnicos y mensajes de error. Estos registros se utilizan para la operación, supervisión, seguridad y auditoría del servicio. Su conservación y eliminación se rigen por las políticas y condiciones aplicables del proveedor, que deberá aplicar medidas apropiadas de seguridad, limitar el acceso a personal autorizado y conservar dichos registros únicamente durante el tiempo necesario para las finalidades indicadas.
- **Registros de ejecución de Cloudflare Workers:** con la configuración y la arquitectura de Filelayer, no contienen el contenido de los archivos y se conservan un máximo de 7 días.
- **Registros de peticiones de la red de Cloudflare:** Cloudflare, como subencargado, conserva durante al menos 31 días un registro de cada petición al servicio, para su analítica y su seguridad y conforme a sus propios términos. Filelayer no amplía ese plazo ni exporta esos registros. Con la arquitectura de Filelayer, la dirección de una petición contiene solo identificadores de proyecto y de archivo, nombres de operación y tokens de acceso cifrados que caducan a los 5 minutos. No contiene el contenido de los archivos, nombres de archivo, secretos de enlaces compartidos ni otros datos de los usuarios finales del cliente. El registro puede incluir datos técnicos de la petición, como la dirección IP.

Las copias de seguridad no se utilizan para recuperar datos eliminados, salvo cuando resulte necesario restaurar el servicio; si una restauración recupera datos que ya debían estar eliminados, se vuelve a aplicar el procedimiento de supresión. Se exceptúan los datos cuya conservación exija el Derecho de la Unión o de un Estado miembro, cuyo tratamiento se limita a esa finalidad. Filelayer confirmará el borrado por escrito si se le pide.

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
5. Acceso del personal a los sistemas de producción con mínimo privilegio y autenticación reforzada. Las acciones sobre las cuentas de los proveedores quedan registradas en sus registros de auditoría. Las acciones administrativas quedan registradas cuando la infraestructura lo permite.
6. Secretos aislados del código y rotados ante cualquier sospecha de exposición.
7. Copias de seguridad de la base de datos, con pruebas de restauración cada tres meses.
8. Procedimiento de divulgación de vulnerabilidades (SECURITY.md) y de gestión de violaciones de seguridad.
9. Purga de la papelera y borrado de la cuenta, al final del servicio y a petición.

## Anexo III. Subencargados

| Subencargado | Servicio | Ubicación de los datos | Base de transferencia |
|---|---|---|---|
| Cloudflare, Inc. | Almacenamiento de objetos (R2), red, CDN y entrega | Región de almacenamiento del proyecto (UE o EE. UU.); red global para la entrega | Mecanismo aplicable del capítulo V RGPD, según entidad contratante, certificación y acceso efectivo; SCC cuando proceda |
| Databricks, Inc. (servicio Neon) | Base de datos de Managed (metadatos, permisos y auditoría) y sus registros operativos y de seguridad | Instancia en Fráncfort para proyectos UE e instancia en EE. UU. para proyectos EE. UU. | Mecanismo del capítulo V RGPD aplicable a la instancia y entidad contratada; SCC cuando proceda |
| Google LLC (Google Workspace) | Correo corporativo y soporte; el cliente debe evitar incluir contenido sensible en las solicitudes | UE/EE. UU. según configuración y servicio | Mecanismo del capítulo V RGPD aplicable; SCC o adecuación cuando proceda |

Stripe no figura como subencargado de los datos del contenido del cliente. Trata los datos de pago y facturación conforme a sus propios términos y a los roles que le correspondan. Nunca recibe contenido del cliente.
