# Calificador SVP

App web que califica exámenes de opción múltiple (A–E) a partir de fotos de las hojas de
respuestas. Funciona en la computadora y en el celular, también **sin internet**.

Las fotos y los resultados **no salen del dispositivo**: todo se procesa en el navegador. Lo
único que se descarga es la librería OpenCV.js, una sola vez (unos 3 MB comprimidos).

---

## Abrir la app

**En Windows:** doble clic en `iniciar-app.bat`. Deja abierta la ventana negra mientras califiques.

**En Mac/Linux:** `python3 servidor.py 8123` y abre `http://localhost:8123/index.html`.

> No abras `index.html` con doble clic: el navegador bloquea los procesos en segundo plano en
> archivos sueltos y la app no puede arrancar.

**En el celular:** la app tiene que estar publicada en una dirección `https://` (GitHub Pages,
Netlify…). Es una carpeta de archivos estáticos: basta con copiarla. Después:

- **Android (Chrome):** abre la dirección → **Instalar app** (o menú ⋮ → *Agregar a la pantalla principal*).
- **iPhone (Safari):** abre la dirección → **Compartir** → **Agregar a inicio**.

Cuando publiques cambios, la app avisa de que hay una versión nueva y ofrece actualizar.

---

## Uso

### 1. Configurar (una vez por examen)

- **Examen.** Cada uno guarda su clave, puntajes y resultados. Usa uno por nivel o por fecha.
- **Hoja de respuestas.** *Plantilla propia* (se imprime desde `plantilla.html`, a escala 100 %)
  u *hoja externa* (pre-impresa, con un marco naranja/rojizo y la letra dentro de cada burbuja).
- **Clave.** Pégala (`1:A,2:C…` o `ACBED…`), márcala con clics, o fotografía una hoja con las
  respuestas correctas.
- **Puntajes.** Rangos de preguntas con su curso y sus puntos. Deben cubrir todo sin superponerse.
- **Exigencia.** Cuánta tinta hace falta para dar por válida una marca (ver abajo).
- **Lista de estudiantes** (opcional). Completa nombres y dice quién falta.

Si cambias la clave, los puntajes o la exigencia con hojas ya calificadas, la app pregunta si las
**recalifica**. No hace falta volver a subir las fotos.

### 2. Calificar

- **Fotos sueltas o en lote:** elígelas o arrástralas. El nombre del archivo se usa como nombre
  del estudiante (`Ana_Perez.jpg` → `Ana Perez`).
- **Cámara guiada** (celular): dice qué corregir y dispara sola cuando la hoja se ve bien.
- **Al tomar una foto** la app pregunta *¿De quién es este resultado?*: primer nombre, segundo
  nombre (opcional) y los dos apellidos, o se elige de la lista de estudiantes.

Consejos: buena luz, sin sombras ni flash, la hoja completa y lo más plana posible.

### 3. Ver la hoja

| Regla | Resultado |
|---|---|
| Dos marcas | **Nula**, 0 puntos |
| Marca poco clara | **Nula**, 0 puntos |
| Leída por poco | Cuenta como se leyó y se señala como **dudosa** |

**Ver hoja** abre la foto con esas preguntas ampliadas. Las respuestas **no se pueden cambiar en la
app**; solo el nombre y el código. Si una foto salió mal, se repite y se elige *Reemplazar*.

### 4. Resultados

Ranking con puestos, acierto por curso y por pregunta, avisos (demasiadas nulas, posible error en
la clave, fotos malas), CSV y **boletas** para compartir o
imprimir. A igual puntaje, va primero quien tiene más respuestas correctas.

Dos formas de Excel:

- **Completo**: 4 hojas con notas, respuestas de cada pregunta, resultados por pregunta y por curso.
- **Resumido**: puesto, apellidos y nombres, nota y porcentaje, más la nota más alta y la más baja.

En el detalle de respuestas: `-` en blanco, `X` doble marca, `?` marca poco clara.

> **Copia de seguridad.** Los datos viven en ese navegador y ese dispositivo. En *Configuración*
> puedes guardar todo (con fotos) en un archivo y abrirlo en otro equipo.

---

## Qué mide el porcentaje de tinta

**0 %** es una burbuja vacía y **100 %** una tan oscura como la tinta impresa. Cada burbuja se
compara con las vacías de su misma letra que tiene cerca, así que no influyen la letra impresa ni
la luz de cada zona.

| Exigencia | Válida desde | Nula entre | En blanco por debajo de |
|---|---|---|---|
| Flexible | 28 % | 12–28 % | 12 % |
| **Normal** | 35 % | 15–35 % | 15 % |
| Estricta | 45 % | 15–45 % | 15 % |

**No subas mucho el umbral:** al 60 %, en las hojas de prueba, se anulaban 217 de 3018 respuestas
bien marcadas.

## Qué tan precisa es

Medido con **44 hojas reales** (3520 preguntas) comparadas con una revisión a ojo, en *Normal*:

| | |
|---|---|
| Marcas claras bien leídas | 3003 de 3018 (99,5 %) |
| Marcas claras leídas como **otra letra** | 0 |
| Marcas claras anuladas o en blanco (quedan para revisar) | 15 |
| Dobles marcas no contadas como válidas | 18 de 18 (una muy tenue queda en blanco) |
| Diferencias que la app **no** avisa | 14 (0,4 %), casi todas marcas muy tenues |

La lectura se ajustó con esas mismas hojas, así que con otras puede variar. Las mismas 44 fotos,
montadas sobre mesas de madera, blancas y negras, se leyeron todas y sin cambiar ninguna letra
por otra. La cámara guiada se probó con vídeo simulado, no con todos los modelos de teléfono.

---

## Si algo falla

| Síntoma | Qué hacer |
|---|---|
| *No se encontró el marco de color* | El marco debe verse entero. Si tu hoja no tiene marco, usa la plantilla propia. |
| *No se detectaron los 4 marcadores* | La plantilla sale cortada, oscura o sobre un fondo tan blanco como el papel. |
| *Se detectaron N filas pero se esperaban M* | El número de preguntas no coincide, o algo tapa la grilla. |
| Demasiadas nulas | Usa *Normal* o *Flexible*, y revisa que las fotos no estén borrosas. |
| La plantilla se lee corrida | Se imprimió con "ajustar a la página". Debe ser al 100 %. |
| La cámara guiada no abre | Da permiso de cámara al sitio, o usa *Tomar una foto*. |

---

## Archivos

| Archivo | Contenido |
|---|---|
| `index.html`, `style.css`, `app.js` | Interfaz, exámenes, calificación y resultados. |
| `omr.js` | Lectura de hojas con OpenCV, en un Web Worker para no congelar la página. |
| `omr-externa.js` | Búsqueda del marco y la grilla en hojas pre-impresas. |
| `lectura.js` | Medición de la tinta y calidad de la foto (común a los dos formatos). |
| `geometria.js`, `plantilla.html` | Posición de las burbujas y plantilla imprimible. |
| `camara.js`, `rapida.js` | Cámara guiada y recorte ampliado de cada pregunta. |
| `almacen.js` | Fotos guardadas en el navegador (IndexedDB). |
| `informe.js`, `xlsx.js` | Estadísticas, boletas y archivos de Excel. |
| `sw.js`, `pwa.js`, `manifest.webmanifest`, `iconos/` | Instalación, uso sin internet y actualizaciones. |
| `iniciar-app.bat`, `servidor.py` | Servidor local para la computadora. |
