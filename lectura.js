/* =====================================================================
   lectura.js — Localizar burbujas y medir la tinta (corre en el Worker)
   ---------------------------------------------------------------------
   Lo comparten los dos formatos de hoja. Hace tres cosas:

     1. NORMALIZAR LA LUZ. Divide la foto entre el "blanco del papel" de
        cada zona. Después, 0 = papel y 1 = negro total, haya o no sombra.

     2. LOCALIZAR cada burbuja por su contorno, no por dónde "debería"
        estar. El papel siempre está un poco combado, y unos píxeles de
        desvío bastan para medir mal.

     3. PUNTUAR. Una burbuja se compara con las burbujas VACÍAS de su misma
        letra, cercanas en la hoja (así no molesta la letra impresa), y con
        la negrura de la tinta impresa ahí mismo (así una foto borrosa o con
        reflejo no baja la nota de todas las marcas).
        0 = igual que una vacía · 1 = tan oscura como la tinta impresa.

   La fórmula se eligió comparando varias contra 44 hojas reales (3520
   preguntas) revisadas a ojo; ver README, "Qué tan precisa es".
   ===================================================================== */

(function (global) {
  'use strict';

  function mediana(a) {
    if (!a.length) return NaN;
    const s = a.slice().sort(function (x, y) { return x - y; });
    return s[Math.floor(s.length / 2)];
  }

  function percentil(a, p) {
    if (!a.length) return NaN;
    const s = a.slice().sort(function (x, y) { return x - y; });
    return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
  }

  /* -------------------------------------------------------------------
     1. LUZ
     ------------------------------------------------------------------- */

  /**
   * normalizar — Devuelve { norm, papel }:
   *   norm  = gris dividido por el blanco local (255 = papel limpio)
   *   papel = mapa del blanco local (sirve para juzgar la iluminación)
   *
   * El blanco local sale de una dilatación (el píxel más claro alrededor)
   * con una ventana mayor que una burbuja rellena, para que la propia marca
   * no se tome por papel oscuro.
   */
  function normalizar(cv, gris, diametro, bolsa) {
    const limpio = bolsa.add(new cv.Mat());
    cv.medianBlur(gris, limpio, 3);

    // El blanco cambia despacio: se calcula a 1/4 de tamaño, 15 veces más rápido.
    const chico = bolsa.add(new cv.Mat());
    cv.resize(limpio, chico, new cv.Size(0, 0), 0.25, 0.25, cv.INTER_AREA);
    const k = Math.round(diametro * 1.5 / 4) | 1;
    const nucleo = bolsa.add(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(k, k)));
    cv.dilate(chico, chico, nucleo);
    cv.GaussianBlur(chico, chico, new cv.Size(k, k), 0);
    const papel = bolsa.add(new cv.Mat());
    cv.resize(chico, papel, new cv.Size(gris.cols, gris.rows), 0, 0, cv.INTER_LINEAR);

    const norm = bolsa.add(new cv.Mat());
    cv.divide(limpio, papel, norm, 255);
    return { norm: norm, papel: papel };
  }

  /* -------------------------------------------------------------------
     2. LOCALIZACIÓN
     ------------------------------------------------------------------- */

  /**
   * contornosRedondos — Centros de todo lo que tenga tamaño y forma de
   * burbuja. Un aro vacío y una burbuja rellena dan el mismo contorno
   * exterior, así que sirve para las dos.
   */
  function contornosRedondos(cv, norm, dMin, dMax, bolsa) {
    const vistos = [];
    // Dos cortes: el normal y uno más exigente que separa burbujas que se
    // tocan por un trazo suave o por el desenfoque.
    [225, 195, 160].forEach(function (corte) {
      const bin = bolsa.add(new cv.Mat());
      cv.threshold(norm, bin, corte, 255, cv.THRESH_BINARY_INV);
      const cont = bolsa.add(new cv.MatVector());
      const jer = bolsa.add(new cv.Mat());
      cv.findContours(bin, cont, jer, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      for (let i = 0; i < cont.size(); i++) {
        const c = cont.get(i);
        const b = cv.boundingRect(c);
        const area = cv.contourArea(c);
        c.delete();
        if (b.width < dMin || b.width > dMax || b.height < dMin || b.height > dMax) continue;
        const prop = b.width / b.height;
        if (prop < 0.75 || prop > 1.33) continue;
        const lleno = area / (b.width * b.height);        // círculo = 0.785
        if (lleno < 0.62 || lleno > 0.9) continue;
        const x = b.x + b.width / 2, y = b.y + b.height / 2, d = (b.width + b.height) / 2;
        const repetido = vistos.some(function (v) { return Math.abs(v.x - x) < dMin / 2 && Math.abs(v.y - y) < dMin / 2; });
        if (!repetido) vistos.push({ x: x, y: y, d: d });
      }
    });
    return vistos;
  }

  /** Resuelve A·w = b por mínimos cuadrados (ecuaciones normales + Gauss). */
  function minimosCuadrados(filas, valores) {
    const n = filas[0].length;
    const M = [];
    for (let i = 0; i < n; i++) M.push(new Float64Array(n + 1));
    for (let k = 0; k < filas.length; k++) {
      const f = filas[k];
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) M[i][j] += f[i] * f[j];
        M[i][n] += f[i] * valores[k];
      }
    }
    for (let i = 0; i < n; i++) M[i][i] += 1e-6;         // evita matrices singulares
    for (let i = 0; i < n; i++) {
      let p = i;
      for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
      const t = M[i]; M[i] = M[p]; M[p] = t;
      if (Math.abs(M[i][i]) < 1e-12) return null;
      for (let k = 0; k < n; k++) {
        if (k === i) continue;
        const q = M[k][i] / M[i][i];
        for (let j = i; j <= n; j++) M[k][j] -= q * M[i][j];
      }
    }
    return M.map(function (f, i) { return f[n] / f[i]; });
  }

  // Superficie suave: recoge perspectiva residual y papel combado.
  function base(u, v) { return [1, u, v, u * u, u * v, v * v, u * u * u, u * u * v]; }

  function evaluar(w, u, v) {
    const b = base(u, v);
    let s = 0;
    for (let i = 0; i < b.length; i++) s += b[i] * w[i];
    return s;
  }

  /**
   * ajustarMalla — Dadas burbujas detectadas con su (fila, columna), ajusta
   * una superficie suave y devuelve una función que da la posición de
   * CUALQUIER (fila, columna), también de las que no se detectaron.
   *
   * @param {Array} pts - [{ u, v, x, y }] con u (fila) y v (columna) en 0..1
   */
  function ajustarMalla(pts, tolerancia) {
    let vivos = pts, wx = null, wy = null;
    for (let it = 0; it < 4; it++) {
      if (vivos.length < 12) return null;
      const F = vivos.map(function (p) { return base(p.u, p.v); });
      wx = minimosCuadrados(F, vivos.map(function (p) { return p.x; }));
      wy = minimosCuadrados(F, vivos.map(function (p) { return p.y; }));
      if (!wx || !wy) return null;
      const lim = Math.max(tolerancia, [4, 2.5, 1.5, 1][it] * tolerancia);
      vivos = pts.filter(function (p) {
        return Math.hypot(evaluar(wx, p.u, p.v) - p.x, evaluar(wy, p.u, p.v) - p.y) <= lim;
      });
    }
    const res = vivos.map(function (p) {
      return { u: p.u, v: p.v, dx: p.x - evaluar(wx, p.u, p.v), dy: p.y - evaluar(wy, p.u, p.v) };
    });
    return {
      usados: vivos.length,
      /** Superficie + corrección local (promedio de los vecinos detectados). */
      en: function (u, v, du, dv) {
        let x = evaluar(wx, u, v), y = evaluar(wy, u, v);
        let sx = 0, sy = 0, sp = 0;
        for (let i = 0; i < res.length; i++) {
          const a = (res[i].u - u) / du, b = (res[i].v - v) / dv;
          const d2 = a * a + b * b;
          if (d2 > 4) continue;
          const peso = Math.exp(-d2 * 1.2);
          sx += peso * res[i].dx; sy += peso * res[i].dy; sp += peso;
        }
        if (sp > 0.3) { x += sx / sp; y += sy / sp; }
        return { x: x, y: y };
      }
    };
  }

  /* -------------------------------------------------------------------
     3. MEDICIÓN Y PUNTUACIÓN
     ------------------------------------------------------------------- */

  /**
   * medir — Mide una burbuja. Devuelve, de 0 (papel) a 1 (negro):
   *
   *   tinta   = mitad oscuridad media del interior, mitad oscuridad de su
   *             parte MÁS CLARA. En una burbuja vacía ahí queda papel aunque
   *             la letra impresa sea gruesa; en una rellena, no. Es lo que
   *             mejor distingue una Ⓑ vacía de una rellena con lápiz claro.
   *   impresa = oscuridad de la tinta impresa (aro y letra).
   */
  function medir(datos, ancho, alto, cx, cy, r) {
    const dentro2 = (r * 0.70) * (r * 0.70), todo = r * 1.05, todo2 = todo * todo;
    const hDentro = new Uint16Array(256), hTodo = new Uint16Array(256);
    let n = 0, suma = 0, nTodo = 0;
    const y0 = Math.max(0, Math.ceil(cy - todo)), y1 = Math.min(alto - 1, Math.floor(cy + todo));
    const x0 = Math.max(0, Math.ceil(cx - todo)), x1 = Math.min(ancho - 1, Math.floor(cx + todo));
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy, f = y * ancho;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx, d2 = dx * dx + dy * dy;
        if (d2 > todo2) continue;
        const o = 255 - datos[f + x];
        hTodo[o]++; nTodo++;
        if (d2 <= dentro2) { hDentro[o]++; suma += o; n++; }
      }
    }
    if (!n) return { tinta: 0, impresa: 0 };

    // Promedio del 35 % de píxeles más claros del interior.
    const tope = Math.max(1, Math.round(n * 0.35));
    let c = 0, s = 0;
    for (let o = 0; o < 256 && c < tope; o++) {
      const k = Math.min(hDentro[o], tope - c);
      s += k * o; c += k;
    }
    // Percentil 85 de toda la burbuja.
    let acum = 0, p85 = 255;
    for (let o = 0; o < 256; o++) { acum += hTodo[o]; if (acum >= nTodo * 0.85) { p85 = o; break; } }

    return { tinta: (0.5 * suma / n + 0.5 * s / c) / 255, impresa: p85 / 255 };
  }

  /**
   * halo — Oscuridad justo ALREDEDOR de una burbuja, por lados (derecha,
   * abajo, izquierda, arriba). Sirve para pillar la marca que cayó al lado:
   * un garabato junto a la burbuja no la rellena, pero tampoco es "en blanco".
   */
  function halo(datos, ancho, alto, cx, cy, r) {
    const a = r * 1.12, b = r * 1.36, a2 = a * a, b2 = b * b;
    const suma = [0, 0, 0, 0], n = [0, 0, 0, 0];
    for (let y = Math.max(0, Math.ceil(cy - b)); y <= Math.min(alto - 1, cy + b); y++) {
      for (let x = Math.max(0, Math.ceil(cx - b)); x <= Math.min(ancho - 1, cx + b); x++) {
        const dx = x - cx, dy = y - cy, d2 = dx * dx + dy * dy;
        if (d2 < a2 || d2 > b2) continue;
        const lado = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 0 : 2) : (dy > 0 ? 1 : 3);
        suma[lado] += 255 - datos[y * ancho + x]; n[lado]++;
      }
    }
    return suma.map(function (s, i) { return n[i] ? s / n[i] / 255 : 0; });
  }

  // Contraste mínimo que se le supone a la tinta impresa: evita que en una
  // foto lavada cualquier mancha parezca una marca.
  const CONTRASTE_MIN = 0.12;

  /**
   * puntuar — Convierte las medidas en una puntuación 0..1 por burbuja.
   *
   * @param {Mat} norm      - imagen con la luz ya normalizada
   * @param {Array} filas   - [{ grupo, burbujas:[{x,y,r}] }] en orden de lectura
   * @returns {{scores:number[][], alLado:Array, contraste:number}}
   *   alLado    = por fila, { indice, v }: la burbuja con más tinta extra a su
   *               alrededor y cuánta (0..1).
   *   contraste = cuánto se distingue la tinta impresa del papel: baja si la
   *               foto está borrosa, lejana o lavada.
   */
  function puntuar(norm, filas, nOpciones) {
    const datos = norm.data, W = norm.cols, H = norm.rows, n = filas.length;
    const m = filas.map(function (f) {
      return f.burbujas.map(function (b) { return medir(datos, W, H, b.x, b.y, b.r); });
    });

    // Punto de partida: la burbuja vacía típica de cada letra en toda la hoja.
    // Percentil 35 y no mediana: aguanta que un alumno repita la misma letra
    // en más de la mitad de la columna.
    const vacia = [], negro = [];
    for (let j = 0; j < nOpciones; j++) {
      vacia.push(percentil(m.map(function (f) { return f[j].tinta; }), 0.35));
      negro.push(percentil(m.map(function (f) { return f[j].impresa; }), 0.35));
    }
    const nota = function (v, b, k) { return (v - b) / Math.max(CONTRASTE_MIN, k - b); };
    let s = m.map(function (f) {
      return f.map(function (q, j) { return nota(q.tinta, vacia[j], negro[j]); });
    });

    // Las burbujas vacías más CERCANAS (misma letra, mismo bloque), leídas de
    // la matriz que se pida.
    let libre = null;
    function vaciasCerca(matriz, i, j) {
      const cerca = [];
      for (let d = 1; d < n && cerca.length < 9; d++) {
        [i - d, i + d].forEach(function (k) {
          if (k >= 0 && k < n && cerca.length < 9 && libre[k][j] && filas[k].grupo === filas[i].grupo) cerca.push(matriz[k][j]);
        });
      }
      return cerca;
    }

    // Dos pasadas afinando con ellas: la impresión y el enfoque cambian a lo
    // largo de la hoja.
    let contrastes = [];
    for (let pasada = 0; pasada < 2; pasada++) {
      libre = s.map(function (f) { return f.map(function (v) { return v < 0.25; }); });
      contrastes = [];
      s = m.map(function (f, i) {
        return f.map(function (q, j) {
          const cerca = vaciasCerca(m, i, j);
          let b = vacia[j], k = negro[j];
          if (cerca.length >= 4) {
            b = mediana(cerca.map(function (c) { return c.tinta; }));
            k = mediana(cerca.map(function (c) { return c.impresa; }));
          }
          contrastes.push(k - b);
          return nota(q.tinta, b, k);
        });
      });
    }

    // Tinta al lado de cada burbuja, comparada con la de sus vecinas vacías.
    const h = filas.map(function (f) {
      return f.burbujas.map(function (b) { return halo(datos, W, H, b.x, b.y, b.r); });
    });
    const alLado = h.map(function (f, i) {
      const r = { indice: -1, v: 0 };
      f.forEach(function (lados, j) {
        const cerca = vaciasCerca(h, i, j);
        if (cerca.length < 4) return;
        lados.forEach(function (v, l) {
          const extra = v - mediana(cerca.map(function (c) { return c[l]; }));
          if (extra > r.v) { r.v = extra; r.indice = j; }
        });
      });
      return r;
    });

    return {
      scores: s.map(function (f) { return f.map(function (v) { return Math.max(0, Math.min(1, v)); }); }),
      alLado: alLado,
      contraste: mediana(contrastes)
    };
  }

  /* -------------------------------------------------------------------
     4. CALIDAD DE LA FOTO
     ------------------------------------------------------------------- */

  /**
   * calidad — Juzga la foto con medidas que afectan de verdad a la lectura.
   *
   * @param {Object} d - { papel: Mat (blanco local), contraste, pixeles
   *        (diámetro de una burbuja en la foto ORIGINAL), encontradas (0..1) }
   * @returns {{nivel:'buena'|'regular'|'mala', nota:number, consejos:string[], medidas:Object}}
   */
  function calidad(d) {
    // Luz del papel en una rejilla (sin los bordes).
    const P = d.papel, luces = [];
    for (let i = 1; i < 20; i++) {
      for (let j = 1; j < 14; j++) {
        luces.push(P.data[Math.floor(P.rows * i / 20) * P.cols + Math.floor(P.cols * j / 14)]);
      }
    }
    const luz = mediana(luces);
    const parejo = percentil(luces, 0.05) / Math.max(1, percentil(luces, 0.95));
    const quemado = luces.filter(function (v) { return v >= 253; }).length / luces.length;

    // Cada criterio da 0 (mal) .. 1 (perfecto). Manda el peor.
    const tramo = function (v, mal, bien) { return Math.max(0, Math.min(1, (v - mal) / (bien - mal))); };
    const criterios = [
      { v: tramo(d.contraste, d.minContraste, d.buenContraste), c: 'Se ve borrosa: apoya el celular, toca la pantalla para enfocar y no te muevas al disparar.' },
      { v: tramo(d.pixeles, 9, 18), c: 'La hoja sale muy pequeña: acércate hasta que el recuadro llene la foto. Si llegó por WhatsApp, pídela como «Documento» para que no la comprima.' },
      { v: tramo(luz, 55, 120), c: 'Está oscura: busca más luz.' },
      { v: tramo(parejo, 0.25, 0.60), c: 'Hay una sombra fuerte sobre la hoja: gírate para no taparla.' },
      { v: 1 - tramo(quemado, 0.10, 0.45), c: 'Hay un reflejo o demasiada luz: apaga el flash o inclina un poco la hoja.' },
      { v: tramo(d.encontradas, 0.45, 0.80), c: 'El papel está arrugado o tapado en alguna parte: aplánalo y despeja la hoja.' }
    ];
    const nota = Math.min.apply(null, criterios.map(function (k) { return k.v; }));
    return {
      nivel: nota >= 0.6 ? 'buena' : (nota >= 0.2 ? 'regular' : 'mala'),
      nota: Math.round(nota * 100),
      consejos: criterios.filter(function (k) { return k.v < 0.6; })
        .sort(function (a, b) { return a.v - b.v; }).map(function (k) { return k.c; }),
      medidas: {
        contraste: Math.round(d.contraste * 100) / 100, pixeles: Math.round(d.pixeles * 10) / 10,
        luz: luz, parejo: Math.round(parejo * 100) / 100, quemado: Math.round(quemado * 100) / 100,
        encontradas: Math.round(d.encontradas * 100) / 100
      }
    };
  }

  global.LECTURA = {
    mediana: mediana,
    percentil: percentil,
    normalizar: normalizar,
    contornosRedondos: contornosRedondos,
    ajustarMalla: ajustarMalla,
    puntuar: puntuar,
    calidad: calidad
  };
})(self);
