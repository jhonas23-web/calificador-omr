/* =====================================================================
   omr.js — Lógica de visión por computadora (OpenCV.js)
   ---------------------------------------------------------------------
   ESTE ARCHIVO SE EJECUTA EN DOS CONTEXTOS DISTINTOS:

     1. Dentro de un Web Worker  -> hace el trabajo pesado con OpenCV.
     2. En la página (index.html) -> es solo el intermediario que le
        manda las fotos al worker y recibe las respuestas.

   ¿Por qué un Worker? OpenCV.js pesa ~10 MB (3 MB
   comprimidos). Descargarlo y compilarlo
   en el hilo principal congela la pestaña entera y Chrome llega a
   mostrar "La página no responde". Dentro de un Worker eso ocurre en un
   hilo aparte: la interfaz sigue viva mientras carga, y también mientras
   califica cada hoja.

   Consecuencia práctica: la app DEBE servirse por http/https (los
   Workers no funcionan abriendo el archivo con doble clic, file://).
   Usa iniciar-app.bat.
   ===================================================================== */

(function (global) {
  'use strict';

  // Solo existe importScripts dentro de un Worker: así sabemos dónde estamos.
  const EN_WORKER = (typeof importScripts === 'function');

  // Umbrales por defecto (la interfaz puede sobrescribirlos).
  // 0 = igual que una burbuja vacía · 1 = tan oscura como la tinta impresa.
  const UMBRAL_MARCA_DEF = 0.35;   // desde aquí la marca es válida
  const MARGEN_ANULA_DEF = 0.15;   // si 2 burbujas están más cerca que esto -> anulada
  const MINIMA_DEF = 0.15;         // por debajo de esto no hay marca: papel limpio
  const TINTA_AL_LADO = 0.055;     // tinta junto a una burbuja que ya merece mirarse

  // De dónde sale OpenCV.js. Versión FIJA a propósito: con "4.x" la librería
  // cambiaba sola cuando salía una nueva, y con ella podían cambiar las notas.
  // jsDelivr además permite guardarla para usar la app sin internet (sw.js).
  const URL_OPENCV = 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.12.0-release.1/dist/opencv.js';

  /* ---------------------------------------------------------------
     DECISIÓN POR PREGUNTA (la usan los dos contextos: el worker al leer la
     foto, y la página al recalificar si cambia la exigencia)
     --------------------------------------------------------------- */

  /**
   * decidirPregunta — Convierte 5 puntuaciones en una respuesta.
   *
   * Reglas de examen de ranking (estrictas). De menos a más tinta:
   *
   *   1. Nada llega a `minima`                 -> 'blanco'
   *      No contestó: la burbuja está limpia.
   *
   *   2. Hay tinta pero no llega a `umbral`    -> 'dudosa'  (NULA)
   *      Marcó, pero no lo bastante claro para afirmar QUÉ marcó
   *      (lápiz flojo, un aspa, la burbuja a medio rellenar). En un
   *      examen de ranking esto no se adivina: se anula.
   *
   *   3. Dos marcas                            -> 'anulada' (NULA)
   *      La segunda también es una marca válida (y no un borrado, que
   *      queda a menos de la mitad que la primera), o las dos son
   *      demasiado parecidas.
   *
   *   4. El resto                              -> 'ok'
   *
   * @param {number[]} ratios - puntuación 0..1 de cada burbuja (lectura.js)
   * @param {Object} alLado   - { indice, v }: tinta junto a una burbuja
   * @param {Object} op       - { umbral, margen, minima }
   *
   * Aparte del veredicto se devuelve la CONFIANZA. 'baja' no cambia la
   * nota: solo pone la pregunta en la lista para que el docente la mire.
   */
  function decidirPregunta(ratios, alLado, op) {
    const umbral = op.umbral, margen = op.margen;
    // La zona de duda nunca puede ser mayor que el umbral: si lo fuera, no
    // existiría el estado "en blanco".
    const minima = Math.min(op.minima, umbral);
    const orden = ratios
      .map(function (v, i) { return { i: i, v: v }; })
      .sort(function (a, b) { return b.v - a.v; });
    const mejor = orden[0], segundo = orden[1];

    // 1. Ni rastro de marca.
    if (mejor.v < minima) {
      // …pero si hay un garabato JUNTO a una burbuja, que lo mire el docente.
      const cerca = alLado && alLado.v > TINTA_AL_LADO;
      return {
        indice: -1, estado: 'blanco', ratios: ratios,
        confianza: cerca || mejor.v >= minima * 0.75 ? 'baja' : 'alta',
        candidatos: [cerca ? alLado.indice : mejor.i]
      };
    }

    // 2. Marcó, pero no se puede afirmar qué.
    if (mejor.v < umbral) {
      return { indice: -1, estado: 'dudosa', ratios: ratios, confianza: 'baja', candidatos: [mejor.i] };
    }

    // 3. Doble marca.
    const dosMarcas = segundo.v >= umbral && segundo.v >= mejor.v * 0.55;
    const parecidas = segundo.v >= minima && (mejor.v - segundo.v) < margen;
    if (dosMarcas || parecidas) {
      return {
        indice: -1, estado: 'anulada', ratios: ratios, confianza: 'baja',
        candidatos: orden.filter(function (o) { return o.v >= minima; }).map(function (o) { return o.i; })
      };
    }

    // 4. Respuesta clara… o válida por poco.
    const porPoco = mejor.v < umbral + 0.10 || segundo.v >= Math.max(0.22, minima);
    return { indice: mejor.i, estado: 'ok', ratios: ratios, confianza: porPoco ? 'baja' : 'alta' };
  }

  /* ###################################################################
     PARTE 1 — CÓDIGO QUE CORRE DENTRO DEL WORKER
     ################################################################### */
  if (EN_WORKER) {

    importScripts('geometria.js');
    importScripts('lectura.js');
    importScripts('omr-externa.js');

    const ANCHO_TRABAJO = 1600;   // reducimos fotos gigantes a este ancho

    /* ---------------------------------------------------------------
       Utilidades de memoria
       OpenCV.js NO tiene recolector de basura: cada Mat debe liberarse
       a mano o el worker se queda sin memoria tras unos escaneos.
       --------------------------------------------------------------- */
    function crearBolsa() {
      const items = [];
      return {
        add: function (m) { items.push(m); return m; },
        liberar: function () {
          items.forEach(function (m) {
            try { if (m && !m.isDeleted()) m.delete(); } catch (e) { /* ya liberado */ }
          });
          items.length = 0;
        }
      };
    }

    /* ---------------------------------------------------------------
       PASO 2 — Detección de los marcadores de esquina
       --------------------------------------------------------------- */

    /**
     * binarizarParaMarcadores — Deja los marcadores como manchas BLANCAS
     * sobre fondo negro.
     *
     * Probamos dos estrategias porque ninguna sirve en toda condición:
     *   modo 0: Otsu global -> ideal con luz pareja.
     *   modo 1: umbral adaptativo de bloque grande -> salva fotos con
     *           sombra o iluminación desigual.
     */
    function binarizarParaMarcadores(cv, gris, modo, bolsa) {
      const bin = bolsa.add(new cv.Mat());
      if (modo === 0) {
        cv.threshold(gris, bin, 0, 255, cv.THRESH_BINARY_INV + cv.THRESH_OTSU);
      } else {
        cv.adaptiveThreshold(gris, bin, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C,
          cv.THRESH_BINARY_INV, 75, 15);
      }
      return bin;
    }

    /**
     * buscarCandidatos — Busca contornos que "parezcan" un marcador:
     * cuadrados, convexos, sólidos y de tamaño razonable.
     *
     * Detalle clave: usamos minAreaRect (rectángulo rotado), no
     * boundingRect. Dos motivos:
     *
     *   1. Una BURBUJA RELLENA también es una mancha sólida. Su área
     *      frente a su rectángulo es PI/4 = 0.785; la de un cuadrado es
     *      ~0.95. Con minAreaRect la separación es limpia; con
     *      boundingRect habría que aceptar ~0.72 y las burbujas rellenas
     *      se colarían como falsos marcadores (y en una hoja muy marcada
     *      llegarían a desplazar a los marcadores de verdad).
     *   2. boundingRect no rota: un cuadrado girado 45° da 0.5 de solidez
     *      y quedaría descartado. minAreaRect es invariante al giro, que
     *      es justo lo que necesitamos con fotos torcidas.
     */
    function buscarCandidatos(cv, bin, areaImagen, bolsa) {
      const contornos = bolsa.add(new cv.MatVector());
      const jerarquia = bolsa.add(new cv.Mat());
      cv.findContours(bin, contornos, jerarquia, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

      const candidatos = [];
      const areaMin = areaImagen * 0.00035;
      const areaMax = areaImagen * 0.02;

      for (let i = 0; i < contornos.size(); i++) {
        const c = contornos.get(i);
        try {
          const area = cv.contourArea(c);
          if (area < areaMin || area > areaMax) continue;

          const peri = cv.arcLength(c, true);
          const aprox = new cv.Mat();
          try {
            cv.approxPolyDP(c, aprox, 0.04 * peri, true);
            if (aprox.rows !== 4 || !cv.isContourConvex(aprox)) continue;

            const rot = cv.minAreaRect(c);
            const lado1 = rot.size.width;
            const lado2 = rot.size.height;
            if (lado1 <= 0 || lado2 <= 0) continue;

            const proporcion = lado1 / lado2;
            const solidez = area / (lado1 * lado2);

            if (proporcion > 0.75 && proporcion < 1.33 && solidez > 0.85) {
              candidatos.push({ x: rot.center.x, y: rot.center.y, area: area });
            }
          } finally {
            aprox.delete();
          }
        } finally {
          // MatVector.get() devuelve un Mat nuevo: hay que liberarlo o se
          // filtra memoria en cada contorno de cada escaneo.
          c.delete();
        }
      }
      return candidatos;
    }

    /**
     * filtrarPorAreaSimilar — Los 4 marcadores reales son del mismo
     * tamaño. Descartamos manchas sueltas (texto en negrita, sombras)
     * cuya área se aleje mucho de la mediana.
     */
    function filtrarPorAreaSimilar(candidatos) {
      if (candidatos.length <= 4) return candidatos;
      const areas = candidatos.map(function (c) { return c.area; }).sort(function (a, b) { return a - b; });
      const mediana = areas[Math.floor(areas.length / 2)];
      const filtrados = candidatos.filter(function (c) {
        return c.area > mediana * 0.45 && c.area < mediana * 2.2;
      });
      return filtrados.length >= 4 ? filtrados : candidatos;
    }

    /**
     * ordenarEsquinas — Ordena 4 puntos como [sup-izq, sup-der, inf-der, inf-izq].
     *
     * Truco clásico y robusto ante rotaciones moderadas:
     *   - la suma  (x+y) es mínima arriba-izquierda y máxima abajo-derecha.
     *   - la resta (y-x) es mínima arriba-derecha y máxima abajo-izquierda.
     */
    function ordenarEsquinas(pts) {
      const porSuma = pts.slice().sort(function (a, b) { return (a.x + a.y) - (b.x + b.y); });
      const porResta = pts.slice().sort(function (a, b) { return (a.y - a.x) - (b.y - b.x); });

      const elegidos = [porSuma[0], porResta[0], porSuma[porSuma.length - 1], porResta[porResta.length - 1]];

      // Si un mismo punto ocupó dos esquinas, la selección no es válida.
      for (let i = 0; i < 4; i++) {
        for (let j = i + 1; j < 4; j++) {
          if (elegidos[i] === elegidos[j]) return null;
        }
      }
      return elegidos;
    }

    function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

    /**
     * validarCuadrilatero — Rechaza selecciones absurdas (marcadores casi
     * encima uno de otro, hoja vista de canto, etc.).
     */
    function validarCuadrilatero(esq, anchoImg) {
      const ladoMin = anchoImg * 0.12;
      const arriba = dist(esq[0], esq[1]);
      const abajo = dist(esq[3], esq[2]);
      const izq = dist(esq[0], esq[3]);
      const der = dist(esq[1], esq[2]);

      if (Math.min(arriba, abajo, izq, der) < ladoMin) return false;

      // Lados opuestos muy distintos = perspectiva tan extrema que la
      // lectura no sería fiable.
      if (Math.max(arriba, abajo) / Math.min(arriba, abajo) > 2.2) return false;
      if (Math.max(izq, der) / Math.min(izq, der) > 2.2) return false;
      return true;
    }

    /** Orquesta la búsqueda probando cada binarización hasta dar con 4 esquinas. */
    function detectarMarcadores(cv, gris, anchoImg, altoImg) {
      const areaImagen = anchoImg * altoImg;

      for (let modo = 0; modo < 2; modo++) {
        const bolsa = crearBolsa();
        try {
          const bin = binarizarParaMarcadores(cv, gris, modo, bolsa);

          // Cierre morfológico: rellena huecos por impresión irregular.
          const kernel = bolsa.add(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
          cv.morphologyEx(bin, bin, cv.MORPH_CLOSE, kernel);

          let candidatos = buscarCandidatos(cv, bin, areaImagen, bolsa);
          if (candidatos.length < 4) continue;

          candidatos = filtrarPorAreaSimilar(candidatos);
          const esquinas = ordenarEsquinas(candidatos);
          if (!esquinas) continue;
          if (!validarCuadrilatero(esquinas, anchoImg)) continue;

          return esquinas;
        } finally {
          bolsa.liberar();
        }
      }
      return null;
    }

    /* ---------------------------------------------------------------
       PASO 3 — Enderezado (corrección de perspectiva)
       --------------------------------------------------------------- */

    /**
     * enderezar — Mapea los centros de los 4 marcadores detectados hacia
     * sus coordenadas EXACTAS del lienzo ideal (GEO). El resultado es una
     * hoja frontal de 850x1100 lista para medir.
     */
    function enderezar(cv, src, esquinas, bolsa) {
      const M = GEO.MARCA_CENTROS;

      const origen = bolsa.add(cv.matFromArray(4, 1, cv.CV_32FC2, [
        esquinas[0].x, esquinas[0].y,
        esquinas[1].x, esquinas[1].y,
        esquinas[2].x, esquinas[2].y,
        esquinas[3].x, esquinas[3].y
      ]));
      const destino = bolsa.add(cv.matFromArray(4, 1, cv.CV_32FC2, [
        M.sup_izq.x, M.sup_izq.y,
        M.sup_der.x, M.sup_der.y,
        M.inf_der.x, M.inf_der.y,
        M.inf_izq.x, M.inf_izq.y
      ]));

      const T = bolsa.add(cv.getPerspectiveTransform(origen, destino));
      const salida = bolsa.add(new cv.Mat());
      cv.warpPerspective(src, salida, T, new cv.Size(GEO.ANCHO, GEO.ALTO),
        cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(255, 255, 255, 255));
      return salida;
    }

    /* ---------------------------------------------------------------
       PASO 4 — Localizar las burbujas en la hoja enderezada
       --------------------------------------------------------------- */

    /**
     * localizarBurbujas — La geometría dice dónde DEBERÍA estar cada burbuja
     * si el papel fuera perfectamente plano. Aquí se corrige con las que se
     * ven de verdad: se empareja cada una con su contorno más cercano y se
     * ajusta una superficie suave a los desvíos.
     */
    function localizarBurbujas(cv, norm, layout, bolsa) {
      const d = layout.radio * 2;
      const vistas = LECTURA.contornosRedondos(cv, norm, d * 0.75, d * 1.45, bolsa);
      const paso = Math.min(layout.dy, 34);
      const todas = [];
      layout.preguntas.forEach(function (p) {
        p.burbujas.forEach(function (b) { todas.push({ u: b.y / GEO.ALTO, v: b.x / GEO.ANCHO, x: b.x, y: b.y }); });
      });

      let malla = null;
      for (let vuelta = 0; vuelta < 3; vuelta++) {
        // Al principio se acepta más desvío; luego se busca cerca de lo ajustado.
        const lejos = paso * (vuelta === 0 ? 0.48 : 0.35);
        const pares = [];
        todas.forEach(function (t) {
          const e = malla ? malla.en(t.u, t.v, 0.03, 0.045) : t;
          let mejor = null, mejorD = lejos;
          vistas.forEach(function (c) {
            const q = Math.hypot(c.x - e.x, c.y - e.y);
            if (q < mejorD) { mejorD = q; mejor = c; }
          });
          if (mejor) pares.push({ u: t.u, v: t.v, x: mejor.x, y: mejor.y });
        });
        const nueva = pares.length >= todas.length * 0.35 ? LECTURA.ajustarMalla(pares, d * 0.14) : null;
        if (!nueva || nueva.usados < todas.length * 0.3) break;
        malla = nueva;
      }

      return {
        encontradas: malla ? malla.usados / todas.length : 0,
        filas: layout.preguntas.map(function (p) {
          return {
            numero: p.numero,
            grupo: p.columna,
            burbujas: p.burbujas.map(function (b) {
              const q = malla ? malla.en(b.y / GEO.ALTO, b.x / GEO.ANCHO, 0.03, 0.045) : b;
              return { x: q.x, y: q.y, r: b.r };
            })
          };
        })
      };
    }

    /* ---------------------------------------------------------------
       Tubería completa
       --------------------------------------------------------------- */

    /**
     * volcar — Copia los píxeles de un Mat a un buffer transferible.
     * Hay que COPIAR: `.data` apunta al heap de wasm, que se libera al
     * borrar el Mat.
     */
    function volcar(mat) {
      const px = new Uint8ClampedArray(mat.data);
      return { buf: px.buffer, w: mat.cols, h: mat.rows };
    }

    /**
     * procesarImageData — Punto de entrada del worker.
     * Recibe los píxeles crudos de la foto y devuelve las respuestas
     * más la hoja enderezada (también como píxeles crudos).
     */
    function procesarImageData(imgData, opciones) {
      const cv = global.cv;
      const numPreguntas = opciones.numPreguntas;
      const limites = {
        umbral: typeof opciones.umbral === 'number' ? opciones.umbral : UMBRAL_MARCA_DEF,
        margen: typeof opciones.margen === 'number' ? opciones.margen : MARGEN_ANULA_DEF,
        minima: typeof opciones.minima === 'number' ? opciones.minima : MINIMA_DEF
      };

      const bolsa = crearBolsa();
      try {
        // --- 1. Cargar y reducir ---------------------------------
        let src = bolsa.add(cv.matFromImageData(imgData));
        if (src.cols > ANCHO_TRABAJO) {
          const escala = ANCHO_TRABAJO / src.cols;
          const chico = bolsa.add(new cv.Mat());
          cv.resize(src, chico, new cv.Size(0, 0), escala, escala, cv.INTER_AREA);
          src = chico;
        }

        // --- Desvío al lector de hojas externas -------------------
        // Otro formato de hoja = otra forma de alinear y de medir.
        // Ver omr-externa.js.
        if (opciones.formato === 'externa') {
          const rx = OMR_EXTERNA.procesarExterna(cv, src, {
            numPreguntas: numPreguntas,
            bloques: opciones.bloques || 2
          }, bolsa);
          if (!rx.ok) return rx;

          return calificarHoja(rx.luz, rx.filas, rx.enderezada, {
            encontradas: rx.encontradas, pixeles: rx.pixeles, minContraste: 0.10, buenContraste: 0.24
          });
        }

        const gris = bolsa.add(new cv.Mat());
        cv.cvtColor(src, gris, cv.COLOR_RGBA2GRAY);

        const suave = bolsa.add(new cv.Mat());
        cv.GaussianBlur(gris, suave, new cv.Size(5, 5), 0);

        // --- 2. Marcadores ----------------------------------------
        const esquinas = detectarMarcadores(cv, suave, src.cols, src.rows);
        if (!esquinas) {
          return {
            ok: false,
            error: 'No se detectaron los 4 marcadores de las esquinas. ' +
                   'Repite la foto: que la hoja completa entre en el encuadre, ' +
                   'sobre una superficie de color contrastante, bien iluminada y sin sombras ni brillos.'
          };
        }

        // --- 3. Enderezar ------------------------------------------
        const enderezada = enderezar(cv, src, esquinas, bolsa);
        const grisEnd = bolsa.add(new cv.Mat());
        cv.cvtColor(enderezada, grisEnd, cv.COLOR_RGBA2GRAY);

        // --- 4. Localizar y 5. medir --------------------------------
        const layout = GEO.calcularLayout(numPreguntas);
        const luz = LECTURA.normalizar(cv, grisEnd, layout.radio * 2.4, bolsa);
        const loc = localizarBurbujas(cv, luz.norm, layout, bolsa);
        const M = GEO.MARCA_CENTROS;
        return calificarHoja(luz, loc.filas, enderezada, {
          encontradas: loc.encontradas,
          pixeles: layout.radio * 2 * dist(esquinas[0], esquinas[1]) / (M.sup_der.x - M.sup_izq.x),
          minContraste: 0.12, buenContraste: 0.30
        });

        /** Puntúa, decide y juzga la calidad: igual para los dos formatos. */
        function calificarHoja(luz, filas, hoja, q) {
          const p = LECTURA.puntuar(luz.norm, filas, 5);
          q.papel = luz.papel;
          q.contraste = p.contraste;
          return {
            ok: true,
            respuestas: filas.map(function (f, i) {
              const d = decidirPregunta(p.scores[i], p.alLado[i], limites);
              d.numero = f.numero;
              d.alLado = p.alLado[i];
              return d;
            }),
            posiciones: filas,
            warped: volcar(hoja),
            calidad: LECTURA.calidad(q)
          };
        }
      } catch (e) {
        return { ok: false, error: 'Error al procesar la imagen: ' + (e.message || e) };
      } finally {
        bolsa.liberar();
      }
    }

    /**
     * buscarHoja — Versión rápida para la cámara en vivo: ¿se ve la hoja en
     * este fotograma, y cómo se ve? No lee respuestas.
     * @returns {{esquinas:Array|null, luz:number, nitidez:number}} esquinas en
     *          proporción (0..1) del ancho y alto del fotograma.
     */
    function buscarHoja(imgData, formato) {
      const cv = global.cv;
      const bolsa = crearBolsa();
      try {
        const src = bolsa.add(cv.matFromImageData(imgData));
        const gris = bolsa.add(new cv.Mat());
        cv.cvtColor(src, gris, cv.COLOR_RGBA2GRAY);

        let esq;
        if (formato === 'externa') {
          esq = OMR_EXTERNA.buscarMarco(cv, src, bolsa);
          if (esq && !validarCuadrilatero(esq, src.cols)) esq = null;
        } else {
          const suave = bolsa.add(new cv.Mat());
          cv.GaussianBlur(gris, suave, new cv.Size(3, 3), 0);
          esq = detectarMarcadores(cv, suave, src.cols, src.rows);
        }
        if (!esq) return { esquinas: null, luz: cv.mean(gris)[0], nitidez: 0 };

        // Luz y nitidez, solo en el centro de la hoja.
        const cx = (esq[0].x + esq[1].x + esq[2].x + esq[3].x) / 4;
        const cy = (esq[0].y + esq[1].y + esq[2].y + esq[3].y) / 4;
        const w = Math.round(dist(esq[0], esq[1]) * 0.6), h = Math.round(dist(esq[0], esq[3]) * 0.6);
        const x = Math.max(0, Math.round(cx - w / 2)), y = Math.max(0, Math.round(cy - h / 2));
        const zona = bolsa.add(gris.roi(new cv.Rect(x, y, Math.min(w, src.cols - x), Math.min(h, src.rows - y))));
        const bordes = bolsa.add(new cv.Mat()), media = bolsa.add(new cv.Mat()), desv = bolsa.add(new cv.Mat());
        cv.Laplacian(zona, bordes, cv.CV_64F);
        cv.meanStdDev(bordes, media, desv);
        return {
          esquinas: esq.map(function (p) { return { x: p.x / src.cols, y: p.y / src.rows }; }),
          luz: cv.mean(zona)[0],
          nitidez: desv.data64F[0]
        };
      } catch (e) {
        return { esquinas: null, luz: 0, nitidez: 0 };
      } finally {
        bolsa.liberar();
      }
    }

    /* ---------------------------------------------------------------
       Carga de OpenCV y canal de mensajes
       --------------------------------------------------------------- */
    let cargado = false;

    try {
      // Síncrono, pero estamos en el worker: solo bloquea ESTE hilo.
      importScripts(URL_OPENCV);
    } catch (e) {
      global.postMessage({
        tipo: 'error',
        mensaje: 'No se pudo descargar OpenCV.js desde ' + URL_OPENCV +
                 '. Revisa tu conexión a internet (la primera vez hay que descargarlo).'
      });
    }

    // OpenCV define `cv` antes de terminar de inicializar su runtime:
    // esperamos a que cv.Mat exista de verdad.
    (function esperarRuntime(intentos) {
      if (global.cv && typeof global.cv.Mat === 'function') {
        cargado = true;
        global.postMessage({ tipo: 'listo' });
        return;
      }
      if (intentos > 1200) {   // ~2 minutos
        global.postMessage({ tipo: 'error', mensaje: 'OpenCV.js tardó demasiado en inicializarse.' });
        return;
      }
      setTimeout(function () { esperarRuntime(intentos + 1); }, 100);
    })(0);

    global.onmessage = function (e) {
      const msg = e.data;
      if (msg.tipo === 'buscar') {
        const h = cargado
          ? buscarHoja({ data: new Uint8ClampedArray(msg.buf), width: msg.w, height: msg.h }, msg.opciones.formato)
          : { esquinas: null, luz: 0, nitidez: 0 };
        h.tipo = 'busqueda';
        h.id = msg.id;
        global.postMessage(h);
        return;
      }
      if (msg.tipo !== 'procesar') return;

      if (!cargado) {
        global.postMessage({ tipo: 'resultado', id: msg.id, ok: false, error: 'OpenCV.js todavía no está listo.' });
        return;
      }

      const imgData = { data: new Uint8ClampedArray(msg.buf), width: msg.w, height: msg.h };
      const r = procesarImageData(imgData, msg.opciones);
      r.tipo = 'resultado';
      r.id = msg.id;

      // Devolvemos la hoja enderezada por transferencia (sin copiar).
      global.postMessage(r, r.warped ? [r.warped.buf] : []);
    };

    return;   // el worker no expone nada más
  }

  /* ###################################################################
     PARTE 2 — CÓDIGO QUE CORRE EN LA PÁGINA (intermediario)
     ################################################################### */

  let worker = null;
  let secuencia = 0;
  const pendientes = new Map();

  let resolverListo, rechazarListo;
  const promesaListo = new Promise(function (res, rej) {
    resolverListo = res;
    rechazarListo = rej;
  });

  /** Convierte los píxeles que devuelve el worker en un canvas usable. */
  function canvasDesde(buf, w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(buf), w, h), 0, 0);
    return c;
  }

  /** Arranca el worker que carga OpenCV en segundo plano. */
  function iniciar() {
    try {
      worker = new Worker('omr.js');
    } catch (e) {
      rechazarListo(new Error(
        'Este navegador no pudo iniciar el procesador en segundo plano. ' +
        'Suele pasar al abrir el archivo con doble clic (file://): usa iniciar-app.bat ' +
        'para abrir la app en http://localhost:8123.'));
      return;
    }

    worker.onmessage = function (e) {
      const msg = e.data;

      if (msg.tipo === 'listo') { resolverListo(true); return; }
      if (msg.tipo === 'error') { rechazarListo(new Error(msg.mensaje)); return; }

      if (msg.tipo === 'resultado' || msg.tipo === 'busqueda') {
        const resolver = pendientes.get(msg.id);
        if (!resolver) return;
        pendientes.delete(msg.id);

        if (msg.tipo === 'busqueda') { resolver(msg); return; }

        if (!msg.ok) { resolver({ ok: false, error: msg.error }); return; }
        resolver({
          ok: true,
          respuestas: msg.respuestas,
          posiciones: msg.posiciones,
          warpedCanvas: canvasDesde(msg.warped.buf, msg.warped.w, msg.warped.h),
          calidad: msg.calidad
        });
      }
    };

    worker.onerror = function (e) {
      rechazarListo(new Error('Falló el procesador en segundo plano: ' + (e.message || 'error desconocido')));
    };
  }

  /** Manda los píxeles de un lienzo al worker y espera su respuesta. */
  function pedir(tipo, canvas, opciones) {
    return promesaListo.then(function () {
      const img = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      const id = ++secuencia;
      return new Promise(function (resolver) {
        pendientes.set(id, resolver);
        // Transferimos el buffer: cruza el hilo sin copiarse.
        worker.postMessage({
          tipo: tipo, id: id, buf: img.data.buffer, w: img.width, h: img.height, opciones: opciones
        }, [img.data.buffer]);
      });
    });
  }

  /**
   * procesar — Lee una hoja. Es ASÍNCRONA: devuelve una promesa.
   *
   * @param {HTMLCanvasElement} canvas - foto de la hoja
   * @param {Object} opciones - { numPreguntas, formato, bloques, umbral, margen, minima }
   * @returns {Promise<Object>} { ok, error, respuestas, posiciones, warpedCanvas, calidad }
   */
  function procesar(canvas, opciones) { return pedir('procesar', canvas, opciones); }

  /** ¿Se ve la hoja en este fotograma de la cámara? Ver buscarHoja. */
  function buscar(canvas, formato) { return pedir('buscar', canvas, { formato: formato }); }

  /** Vuelve a decidir respuestas ya medidas con otra exigencia, sin la foto. */
  function redecidir(respuestas, op) {
    return respuestas.map(function (r) {
      const d = decidirPregunta(r.ratios, r.alLado, op);
      d.numero = r.numero;
      d.alLado = r.alLado;
      return d;
    });
  }

  iniciar();

  global.OMR = {
    URL_OPENCV: URL_OPENCV,
    esperarOpenCV: function () { return promesaListo; },
    procesar: procesar,
    buscar: buscar,
    redecidir: redecidir
  };
})(self);
