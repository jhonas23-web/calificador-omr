/* =====================================================================
   omr-externa.js — Lectura de hojas de respuesta EXTERNAS
   ---------------------------------------------------------------------
   Para hojas pre-impresas que NO son plantilla.html. Pensado para el
   formato típico institucional:

     - Un marco rectangular de color (naranja/rojizo) alrededor de la grilla,
       en vez de los 4 cuadrados negros de nuestra plantilla.
     - Las burbujas llevan la LETRA IMPRESA dentro (Ⓐ Ⓑ Ⓒ Ⓓ Ⓔ).
     - Varios bloques de preguntas en columnas (ej. 1–40 y 41–80).

   Las dos diferencias obligan a cambiar el enfoque respecto a omr.js:

   1. ALINEACIÓN. No hay marcadores que buscar. Usamos el marco de color:
      lo aislamos por CROMATICIDAD (R−B alto), no por brillo, y ajustamos
      una recta a cada uno de sus 4 lados. Intersecándolas salen las
      esquinas — y esto funciona aunque el marco esté cortado por el borde
      de la foto, porque una recta se puede extrapolar.

   2. LOCALIZACIÓN. La grilla no se asume: se reconstruye a partir de las
      burbujas que se ven en la foto. Así se absorbe la curvatura del
      papel, que una transformación plana no corrige.

   La medición de la tinta (que descuenta la letra impresa) y la nota de
   calidad son comunes a los dos formatos: ver lectura.js.
   ===================================================================== */

(function (global) {
  'use strict';

  // ---- Parámetros de la detección del marco -------------------------
  const CROMA_RB = 25;   // R−B mínimo para considerar un píxel "del marco"
  const CROMA_RG = 12;   // R−G mínimo
  const CAIDA_AZUL = 12;   // cuánto azul pierde la línea respecto al papel de al lado
  const CAIDA_COLOR = 12;  // y cuánto más azul que rojo pierde (la tinta negra: 0)
  const ANCHO_CANON = 900;   // ancho al que enderezamos la hoja
  const ALTO_CANON = 1420;

  // ---- Tamaño de una burbuja en la hoja ya enderezada ---------------
  const DIAMETRO_MIN = 19;
  const DIAMETRO_MAX = 40;

  /**
   * mascaraCromatica — Marca los píxeles del marco de color.
   *
   * Usamos la diferencia entre canales, no el brillo: el papel y el fondo
   * son neutros (R≈G≈B) aunque cambie la iluminación, mientras que el
   * marco naranja mantiene R−B alto en sombra y a plena luz. Eso lo hace
   * mucho más estable que cualquier umbral de gris.
   */
  function mascaraCromatica(src) {
    const n = src.rows * src.cols;
    const s = src.data;
    const m = new Uint8Array(n);
    let total = 0;
    for (let i = 0; i < n; i++) {
      const R = s[i * 4], G = s[i * 4 + 1], B = s[i * 4 + 2];
      if ((R - B) > CROMA_RB && (R - G) > CROMA_RG) { m[i] = 1; total++; }
    }
    return { m: m, total: total, w: src.cols, h: src.rows, caja: { ancho: src.cols, alto: src.rows } };
  }

  /**
   * mascaraDeLinea — Solo el marco, aunque la mesa sea de su mismo color.
   *
   * Una mesa de madera también tiene R−B alto y la máscara anterior la
   * confunde con el marco. Lo que distingue al marco es que es una LÍNEA
   * FINA SOBRE PAPEL: respecto a lo que hay a ambos lados, a poca
   * distancia, pierde azul y casi no pierde rojo. La tinta negra pierde
   * los dos por igual, y las vetas de la madera pierden más rojo que azul.
   * Al comparar con el papel vecino, y no con un color fijo, también se ve
   * la línea pálida y no importa el tono de la luz.
   *
   * De lo que queda se toma la pieza conectada más grande: el rectángulo.
   * Los recuadros de la cabecera y las vetas de la madera son otras piezas.
   */
  function mascaraDeLinea(cv, src, bolsa) {
    const W = src.cols, H = src.rows, s = src.data;
    const k = Math.max(5, Math.round(Math.max(W, H) * 0.009));
    const fina = bolsa.add(cv.Mat.zeros(H, W, cv.CV_8UC1)), f = fina.data;
    const claro = function (n, i) {
      const azul = s[n * 4 + 2] - s[i * 4 + 2];
      return azul > CAIDA_AZUL && azul - (s[n * 4] - s[i * 4]) > CAIDA_COLOR;
    };
    // Se mira a dos distancias: en una puede haber justo una burbuja o un número.
    const lejos = Math.round(k * 1.6);
    const papel = function (i, paso) { return claro(i + paso * k, i) || claro(i + paso * lejos, i); };
    for (let y = lejos; y < H - lejos; y++) {
      for (let x = lejos; x < W - lejos; x++) {
        const i = y * W + x;
        if ((papel(i, 1) && papel(i, -1)) || (papel(i, W) && papel(i, -W))) f[i] = 255;
      }
    }
    // Une los cortes pequeños de la línea antes de separar en piezas.
    const lado = k | 1;
    const unida = bolsa.add(new cv.Mat()), piezas = bolsa.add(new cv.Mat());
    const datos = bolsa.add(new cv.Mat()), centros = bolsa.add(new cv.Mat());
    cv.dilate(fina, unida, bolsa.add(cv.Mat.ones(lado, lado, cv.CV_8U)));
    const n = cv.connectedComponentsWithStats(unida, piezas, datos, centros, 8, cv.CV_32S);

    let mejor = 0, area = 0;
    for (let j = 1; j < n; j++) {
      const a = datos.data32S[j * 5 + 2] * datos.data32S[j * 5 + 3];
      if (a > area) { area = a; mejor = j; }
    }
    if (!mejor) return null;
    const m = new Uint8Array(W * H), id = piezas.data32S;
    let total = 0;
    for (let i = 0; i < m.length; i++) if (f[i] && id[i] === mejor) { m[i] = 1; total++; }
    return {
      m: m, total: total, w: W, h: H,
      caja: { ancho: datos.data32S[mejor * 5 + 2], alto: datos.data32S[mejor * 5 + 3] }
    };
  }

  /**
   * marcosPosibles — Esquinas del marco, de la búsqueda más fiable a la más
   * tolerante. La segunda sirve cuando la línea sale rota (brillo, tinta
   * gastada) y ya no forma una sola pieza.
   */
  function marcosPosibles(cv, src, bolsa) {
    const color = mascaraCromatica(src);
    const linea = mascaraDeLinea(cv, src, bolsa);
    const minimo = (src.rows + src.cols) * 0.8;
    return {
      hayColor: color.total >= minimo || (linea !== null && linea.total >= minimo),
      marcos: [linea && detectarMarco(linea, 0.35), detectarMarco(color, 0.35)].filter(Boolean)
    };
  }

  /**
   * ajustarRecta — Mínimos cuadrados con descarte iterativo de atípicos.
   * Los puntos que se desvían más de 3 veces la mediana se descartan y se
   * reajusta. Sin esto, cualquier mancha del color del marco torcería la
   * recta y desplazaría toda la grilla.
   */
  function ajustarRecta(ps) {
    function ls(arr) {
      const n = arr.length;
      let sx = 0, sy = 0, sxy = 0, sxx = 0;
      for (let i = 0; i < n; i++) { sx += arr[i][0]; sy += arr[i][1]; sxy += arr[i][0] * arr[i][1]; sxx += arr[i][0] * arr[i][0]; }
      const den = n * sxx - sx * sx;
      if (Math.abs(den) < 1e-9) return null;
      const m = (n * sxy - sx * sy) / den;
      return { m: m, q: (sy - m * sx) / n };
    }
    let cur = ps, r = ls(cur);
    if (!r) return null;
    for (let it = 0; it < 3; it++) {
      const res = cur.map(function (p) { return Math.abs(p[1] - (r.m * p[0] + r.q)); });
      const ord = res.slice().sort(function (a, b) { return a - b; });
      const med = ord[Math.floor(ord.length / 2)];
      const lim = Math.max(3, med * 3);
      const keep = cur.filter(function (p, i) { return res[i] <= lim; });
      if (keep.length < 10) break;
      cur = keep;
      const r2 = ls(cur);
      if (!r2) break;
      r = r2;
    }
    r.n = cur.length;
    return r;
  }

  /**
   * detectarMarco — Devuelve las 4 esquinas del marco de color.
   *
   * Para cada fila tomamos el píxel de marco más a la izquierda y más a la
   * derecha; para cada columna, el más arriba y el más abajo. Eso da cuatro
   * nubes de puntos, una por lado. Ajustamos una recta a cada nube y las
   * intersecamos.
   *
   * Exigimos que la fila cruce más de la mitad del marco para no confundir
   * el borde con la línea divisoria entre bloques.
   *
   * @param {number} minimo - tamaño mínimo del marco, como parte de la foto
   */
  function detectarMarco(mask, minimo) {
    const W = mask.w, H = mask.h, m = mask.m;
    const izq = [], der = [], sup = [], inf = [];

    for (let y = 0; y < H; y += 2) {
      let a = -1, b = -1;
      const f = y * W;
      for (let x = 0; x < W; x++) if (m[f + x]) { if (a < 0) a = x; b = x; }
      if (a >= 0 && (b - a) > mask.caja.ancho * 0.5) { izq.push([y, a]); der.push([y, b]); }
    }
    for (let x = 0; x < W; x += 2) {
      let t = -1, u = -1;
      for (let y = 0; y < H; y++) if (m[y * W + x]) { if (t < 0) t = y; u = y; }
      if (t >= 0 && (u - t) > mask.caja.alto * 0.5) { sup.push([x, t]); inf.push([x, u]); }
    }
    if (izq.length < 20 || sup.length < 20) return null;

    const Li = ajustarRecta(izq), Ld = ajustarRecta(der);
    const Ls = ajustarRecta(sup), Lf = ajustarRecta(inf);
    if (!Li || !Ld || !Ls || !Lf) return null;

    // Corta x = mv*y + qv  con  y = mh*x + qh
    function corte(v, h) {
      const den = 1 - h.m * v.m;
      if (Math.abs(den) < 1e-9) return null;
      const y = (h.m * v.q + h.q) / den;
      return { x: v.m * y + v.q, y: y };
    }
    const SI = corte(Li, Ls), SD = corte(Ld, Ls), ID = corte(Ld, Lf), II = corte(Li, Lf);
    if (!SI || !SD || !ID || !II) return null;

    // Validación: tiene que parecerse a un rectángulo grande
    const anchoS = SD.x - SI.x, anchoI = ID.x - II.x;
    const altoI = II.y - SI.y, altoD = ID.y - SD.y;
    if (anchoS < W * minimo || anchoI < W * minimo) return null;
    if (altoI < H * minimo || altoD < H * minimo) return null;
    const rp = Math.max(anchoS, anchoI) / Math.min(anchoS, anchoI);
    const ra = Math.max(altoI, altoD) / Math.min(altoI, altoD);
    if (rp > 1.6 || ra > 1.6) return null;

    return [SI, SD, ID, II];
  }

  /** Endereza la hoja usando las 4 esquinas del marco. */
  function enderezar(cv, src, esq, bolsa) {
    const o = bolsa.add(cv.matFromArray(4, 1, cv.CV_32FC2, [
      esq[0].x, esq[0].y, esq[1].x, esq[1].y, esq[2].x, esq[2].y, esq[3].x, esq[3].y
    ]));
    const d = bolsa.add(cv.matFromArray(4, 1, cv.CV_32FC2, [
      0, 0, ANCHO_CANON, 0, ANCHO_CANON, ALTO_CANON, 0, ALTO_CANON
    ]));
    const T = bolsa.add(cv.getPerspectiveTransform(o, d));
    const out = bolsa.add(new cv.Mat());
    cv.warpPerspective(src, out, T, new cv.Size(ANCHO_CANON, ALTO_CANON),
      cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(255, 255, 255, 255));
    return out;
  }

  /**
   * leerBloque — Reconstruye la grilla de un bloque a partir de las
   * burbujas detectadas por su contorno.
   *
   *   1. MEDIDAS: distancia típica entre burbujas vecinas, a lo ancho y a
   *      lo alto.
   *   2. RECORRIDO: se va de burbuja en burbuja, a la de al lado o a la de
   *      abajo, anotando su fila y su columna. Como solo importan las
   *      distancias entre vecinas, da igual que el papel esté combado o la
   *      foto torcida. Las columnas A–E son las 5 seguidas con más burbujas:
   *      así quedan fuera el número de pregunta y las marcas del profesor.
   *   3. MALLA: superficie suave ajustada a todo lo anterior. Da la posición
   *      de las que no se vieron (dos marcas pegadas, un tachón encima).
   */
  function leerBloque(centros, x0, x1, nFilas, nOpciones) {
    const pts = centros.filter(function (c) { return c.x > x0 && c.x < x1; });
    if (pts.length < nFilas * nOpciones * 0.35) return { error: 'columnas', detectadas: pts.length };
    const d = LECTURA.mediana(pts.map(function (c) { return c.d; }));

    // --- 1. Medidas ---
    const alLado = [], abajo = [];
    pts.forEach(function (a) {
      let dx = Infinity, dy = Infinity;
      pts.forEach(function (b) {
        const x = b.x - a.x, y = b.y - a.y;
        if (Math.abs(y) < d * 0.35 && x > d * 1.2 && x < dx) dx = x;
        if (Math.abs(x) < d * 0.35 && y > d * 0.8 && y < dy) dy = y;
      });
      if (dx < Infinity) alLado.push(dx);
      if (dy < Infinity) abajo.push(dy);
    });
    if (alLado.length < nFilas || abajo.length < nFilas) return { error: 'columnas', detectadas: pts.length };
    const paso = LECTURA.mediana(alLado), alto = LECTURA.mediana(abajo);

    // --- 2. Recorrido ---
    // Enlaces entre vecinas, tolerando huecos de 1 columna y 2 filas.
    // Costo = cuánto se aparta el salto de lo ideal.
    const enlaces = pts.map(function () { return []; });
    for (let i = 0; i < pts.length; i++) {
      for (let k = 0; k < pts.length; k++) {
        const x = (pts[k].x - pts[i].x) / paso, y = (pts[k].y - pts[i].y) / alto;
        const c = Math.round(x), f = Math.round(y);
        const deLado = f === 0 && (c === 1 || c === 2) && Math.abs(y) < 0.3 && Math.abs(x - c) < 0.2;
        const haciaAbajo = c === 0 && f >= 1 && f <= 3 && Math.abs(y - f) < 0.25 && Math.abs(x) * paso < d * 0.3;
        if (!deLado && !haciaAbajo) continue;
        const costo = Math.abs(x - c) + Math.abs(y - f) + 0.1 * (c + f);
        enlaces[i].push({ a: k, f: f, c: c, costo: costo });
        enlaces[k].push({ a: i, f: -f, c: -c, costo: costo });
      }
    }
    // Se avanza siempre por el enlace más fiable disponible. Si la hoja
    // quedara partida en islas, nos quedamos con la más grande.
    let grilla = [];
    const visto = new Array(pts.length).fill(false);
    pts.forEach(function (_, inicio) {
      if (visto[inicio]) return;
      const isla = [], cola = [{ a: inicio, f: 0, c: 0, costo: 0 }];
      while (cola.length) {
        let m = 0;
        for (let i = 1; i < cola.length; i++) if (cola[i].costo < cola[m].costo) m = i;
        const q = cola.splice(m, 1)[0];
        if (visto[q.a]) continue;
        visto[q.a] = true;
        isla.push({ x: pts[q.a].x, y: pts[q.a].y, fila: q.f, col: q.c });
        enlaces[q.a].forEach(function (e) {
          if (!visto[e.a]) cola.push({ a: e.a, f: q.f + e.f, c: q.c + e.c, costo: e.costo });
        });
      }
      if (isla.length > grilla.length) grilla = isla;
    });

    // Columnas A–E: las 5 seguidas que más burbujas reúnen.
    const porCol = {};
    grilla.forEach(function (p) { porCol[p.col] = (porCol[p.col] || 0) + 1; });
    let colA = 0, mejorN = -1;
    Object.keys(porCol).map(Number).forEach(function (c0) {
      let n = 0;
      for (let j = 0; j < nOpciones; j++) n += porCol[c0 + j] || 0;
      if (n > mejorN) { mejorN = n; colA = c0; }
    });
    const porFila = {};
    grilla.forEach(function (p) {
      p.v = p.col - colA;
      if (p.v >= 0 && p.v < nOpciones) (porFila[p.fila] = porFila[p.fila] || []).push(p);
    });
    // Una mancha suelta arriba o abajo de la grilla no es una fila.
    const indices = Object.keys(porFila).map(Number).filter(function (f) { return porFila[f].length >= 2; });
    const primera = Math.min.apply(null, indices);
    const total = indices.length ? Math.max.apply(null, indices) - primera + 1 : 0;
    if (total !== nFilas) return { error: 'filas', detectadas: total, esperadas: nFilas };

    // --- 3. Malla ---
    const du = 1 / Math.max(1, nFilas - 1), dv = 1 / (nOpciones - 1);
    const vistos = [];
    indices.forEach(function (f) {
      for (let j = 0; j < nOpciones; j++) {
        const c = porFila[f].filter(function (p) { return p.v === j; });
        if (c.length === 1) vistos.push({ u: (f - primera) * du, v: j * dv, x: c[0].x, y: c[0].y });
      }
    });
    const malla = LECTURA.ajustarMalla(vistos, d * 0.14);
    if (!malla || malla.usados < nFilas * nOpciones * 0.3) return { error: 'columnas', detectadas: vistos.length };

    const filas = [];
    for (let i = 0; i < nFilas; i++) {
      const burbujas = [];
      for (let j = 0; j < nOpciones; j++) {
        const q = malla.en(i * du, j * dv, du, dv);
        burbujas.push({ x: q.x, y: q.y, r: d / 2 });
      }
      filas.push({ burbujas: burbujas });
    }
    return { filas: filas, vistos: malla.usados };
  }

  /**
   * procesarExterna — Punto de entrada.
   *
   * @param {Object} cv        - OpenCV
   * @param {Object} imgData   - {data,width,height} de la foto
   * @param {Object} op        - { numPreguntas, bloques, umbral, margen, minima }
   * @param {Object} bolsa     - gestor de Mats a liberar
   */
  function procesarExterna(cv, src, op, bolsa) {
    const hallado = marcosPosibles(cv, src, bolsa);
    if (!hallado.hayColor) {
      return {
        ok: false,
        error: 'No se encontró el marco de color de la hoja. Comprueba que la foto incluya ' +
               'el rectángulo completo que rodea las preguntas, y que no esté descolorido ' +
               'ni tapado. Si tu hoja no tiene marco de color, usa el formato "Plantilla propia".'
      };
    }
    let r = {
      ok: false,
      error: 'No se pudo reconstruir el marco de la hoja. Repite la foto con la hoja ' +
             'completa dentro del encuadre, bien iluminada y lo más plana posible.'
    };
    for (let i = 0; i < hallado.marcos.length && !r.ok; i++) {
      r = leerConMarco(cv, src, hallado.marcos[i], op, bolsa);
    }
    return r;
  }

  /** Endereza la hoja con esas esquinas y lee sus bloques. */
  function leerConMarco(cv, src, esq, op, bolsa) {
    const nOpciones = 5;
    const bloques = op.bloques || 2;
    const porBloque = Math.ceil(op.numPreguntas / bloques);

    // --- 1. Enderezar y emparejar la luz ---
    const end = enderezar(cv, src, esq, bolsa);
    const gris = bolsa.add(new cv.Mat());
    cv.cvtColor(end, gris, cv.COLOR_RGBA2GRAY);

    const luz = LECTURA.normalizar(cv, gris, 28, bolsa);
    const centros = LECTURA.contornosRedondos(cv, luz.norm, DIAMETRO_MIN, DIAMETRO_MAX, bolsa);

    // --- 2. Localizar la grilla de cada bloque ---
    const anchoBloque = ANCHO_CANON / bloques;
    const filas = [];
    let vistos = 0;

    for (let b = 0; b < bloques; b++) {
      const x0 = Math.round(b * anchoBloque) + 8;
      const x1 = Math.round((b + 1) * anchoBloque) - 8;
      const desde = b * porBloque + 1;
      const hasta = Math.min(op.numPreguntas, (b + 1) * porBloque);
      const n = hasta - desde + 1;
      if (n <= 0) continue;

      const r = leerBloque(centros, x0, x1, n, nOpciones);
      if (r.error === 'filas') {
        return {
          ok: false,
          error: 'En el bloque ' + (b + 1) + ' se detectaron ' + r.detectadas + ' filas de ' +
                 'preguntas, pero se esperaban ' + r.esperadas + '. Comprueba que el número de ' +
                 'preguntas configurado (' + op.numPreguntas + ') coincide con la hoja, y repite ' +
                 'la foto sin sombras ni dedos sobre la grilla.'
        };
      }
      if (r.error === 'columnas') {
        return {
          ok: false,
          error: 'No se distinguen bien las burbujas del bloque ' + (b + 1) + '. Repite la foto ' +
                 'con más luz, más cerca y enfocada.'
        };
      }
      vistos += r.vistos;
      r.filas.forEach(function (f, i) { filas.push({ numero: desde + i, grupo: b, burbujas: f.burbujas }); });
    }

    return {
      ok: true,
      filas: filas,
      enderezada: end,
      luz: luz,
      encontradas: vistos / (filas.length * nOpciones),
      // Diámetro de una burbuja en la foto original (para juzgar la calidad).
      pixeles: 2 * filas[0].burbujas[0].r * Math.hypot(esq[1].x - esq[0].x, esq[1].y - esq[0].y) / ANCHO_CANON
    };
  }

  global.OMR_EXTERNA = {
    procesarExterna: procesarExterna,
    /** Para la cámara en vivo: solo la búsqueda fiable, aunque la hoja esté lejos. */
    buscarMarco: function (cv, src, bolsa) {
      const linea = mascaraDeLinea(cv, src, bolsa);
      return linea && detectarMarco(linea, 0.2);
    },
    ANCHO_CANON: ANCHO_CANON,
    ALTO_CANON: ALTO_CANON
  };
})(self);
