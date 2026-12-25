/* =====================================================================
   informe.js — Ranking, estadísticas, Excel y boletas
   ---------------------------------------------------------------------
   Todo sale de un "examen":
     { nombre, institucion, fecha, config, resultados }
   donde config.rangos lleva el curso y el valor de cada pregunta.
   Aquí no se lee la pantalla ni se guarda nada.
   ===================================================================== */

(function (global) {
  'use strict';

  const LETRAS = ['A', 'B', 'C', 'D', 'E'];

  function redondear(x) { return Math.round((x + Number.EPSILON) * 100) / 100; }

  function nulasDe(r) { return (r.anuladas || 0) + (r.dudosas || 0); }

  /** Rango al que pertenece la pregunta q (curso y puntos), o null. */
  function rangoDe(config, q) {
    return config.rangos.find(function (r) { return q >= r.desde && q <= r.hasta; }) || null;
  }

  /** ¿Qué pasó con la pregunta q de este registro? */
  function estadoDe(r, q, config) {
    const x = (r.respuestas || [])[q - 1];
    if (x === undefined || x === '') return 'sinDato';
    if (x === '-') return 'blanco';
    if (x === 'X' || x === '?') return 'nula';
    return LETRAS.indexOf(x) === config.clave[q - 1] ? 'correcta' : 'incorrecta';
  }

  /**
   * ranking — Ordena de mayor a menor puntaje; si empatan, gana quien tiene
   * más respuestas correctas. Si también empatan ahí, comparten el puesto
   * (1, 2, 2, 4).
   * @returns {Array<{puesto:number, r:Object}>}
   */
  function ranking(resultados) {
    const orden = resultados.slice().sort(function (a, b) {
      return b.puntaje - a.puntaje || b.correctas - a.correctas ||
             a.nombre.localeCompare(b.nombre, 'es');
    });
    let puesto = 0;
    return orden.map(function (r, i) {
      const antes = orden[i - 1];
      if (!antes || antes.puntaje !== r.puntaje || antes.correctas !== r.correctas) puesto = i + 1;
      return { puesto: puesto, r: r };
    });
  }

  function resumen(resultados) {
    const p = resultados.map(function (r) { return r.puntaje; });
    return {
      n: p.length,
      promedio: p.length ? redondear(p.reduce(function (s, v) { return s + v; }, 0) / p.length) : 0,
      alto: p.length ? Math.max.apply(null, p) : 0,
      bajo: p.length ? Math.min.apply(null, p) : 0
    };
  }

  /** Conteos de cada pregunta entre todos los estudiantes. */
  function porPregunta(ex) {
    const lista = [];
    for (let q = 1; q <= ex.config.numPreguntas; q++) {
      const rango = rangoDe(ex.config, q);
      const c = { correcta: 0, incorrecta: 0, blanco: 0, nula: 0, sinDato: 0 };
      const letras = [0, 0, 0, 0, 0];
      ex.resultados.forEach(function (r) {
        c[estadoDe(r, q, ex.config)]++;
        const i = LETRAS.indexOf((r.respuestas || [])[q - 1]);
        if (i >= 0) letras[i]++;
      });
      const n = ex.resultados.length - c.sinDato;
      const clave = ex.config.clave[q - 1];
      // La alternativa equivocada que más eligieron: señala una confusión
      // común, o una clave mal puesta.
      let trampa = -1;
      letras.forEach(function (v, i) { if (i !== clave && v > 0 && (trampa < 0 || v > letras[trampa])) trampa = i; });
      lista.push({
        numero: q,
        curso: rango ? rango.curso || '' : '',
        destacado: !!(rango && rango.destacado),
        valor: rango ? rango.puntos : 0,
        clave: clave === null || clave === undefined ? '' : LETRAS[clave],
        correctas: c.correcta, incorrectas: c.incorrecta, blancos: c.blanco, nulas: c.nula,
        acierto: n ? c.correcta / n : 0,
        trampa: trampa >= 0 ? { letra: LETRAS[trampa], veces: letras[trampa] } : null,
        // Medio salón coincide en otra alternativa y casi nadie en la clave: con
        // un examen difícil es normal fallar mucho, pero no fallar todos igual.
        sospechosa: trampa >= 0 && letras[trampa] >= Math.max(4, n * 0.5) && letras[trampa] > c.correcta * 4
      });
    }
    return lista;
  }

  /** Agrupa los rangos por nombre de curso, en orden de aparición. */
  function cursos(config) {
    const lista = [], porNombre = {};
    config.rangos.slice().sort(function (a, b) { return a.desde - b.desde; }).forEach(function (r) {
      const nombre = r.curso || 'Preguntas ' + r.desde + '–' + r.hasta;
      let c = porNombre[nombre];
      if (!c) {
        c = porNombre[nombre] = { nombre: nombre, destacado: !!r.destacado, preguntas: [], maximo: 0 };
        lista.push(c);
      }
      for (let q = r.desde; q <= Math.min(r.hasta, config.numPreguntas); q++) {
        c.preguntas.push(q);
        c.maximo = redondear(c.maximo + r.puntos);
      }
    });
    return lista;
  }

  /** Aciertos y puntos de un registro en cada curso. */
  function cursosDe(r, config) {
    return cursos(config).map(function (c) {
      let aciertos = 0, puntos = 0;
      c.preguntas.forEach(function (q) {
        if (estadoDe(r, q, config) === 'correcta') { aciertos++; puntos += rangoDe(config, q).puntos; }
      });
      return {
        nombre: c.nombre, destacado: c.destacado, preguntas: c.preguntas, maximo: c.maximo,
        aciertos: aciertos, puntos: redondear(puntos)
      };
    });
  }

  /** Promedio del grupo en cada curso. */
  function porCurso(ex) {
    const n = ex.resultados.length;
    const suma = cursos(ex.config).map(function (c) {
      return { nombre: c.nombre, destacado: c.destacado, preguntas: c.preguntas, maximo: c.maximo, aciertos: 0, puntos: 0 };
    });
    ex.resultados.forEach(function (r) {
      cursosDe(r, ex.config).forEach(function (c, i) { suma[i].aciertos += c.aciertos; suma[i].puntos += c.puntos; });
    });
    return suma.map(function (c) {
      c.acierto = n && c.preguntas.length ? c.aciertos / (n * c.preguntas.length) : 0;
      c.promedio = n ? redondear(c.puntos / n) : 0;
      return c;
    });
  }

  function fechaLarga(iso) {
    if (!iso) return '';
    const p = iso.slice(0, 10).split('-');
    return p[2] + '/' + p[1] + '/' + p[0];
  }

  function subtitulo(ex) {
    return [ex.institucion, fechaLarga(ex.fecha)].filter(Boolean).join(' · ');
  }

  /* -------------------------------------------------------------------
     Excel
     ------------------------------------------------------------------- */

  const OSCURO = '1F3864', AZUL = '2E75B6', CLARO = 'DDEBF7';

  const titulo = function (t) { return { v: t, e: { negrita: true, tam: 14 } }; };
  const nota = function (t) { return { v: t, e: { cursiva: true, tam: 9 } }; };
  const cab = function (t) { return { v: t, e: { negrita: true, color: 'FFFFFF', fondo: OSCURO, alinear: 'center', ajustar: true, borde: true } }; };
  // Filas alternas en celeste: con 40 alumnos el ojo se pierde de fila.
  const celda = function (v, i, extra) {
    const e = { borde: true };
    if (i % 2) e.fondo = CLARO;
    return { v: v, e: Object.assign(e, extra) };
  };
  const centro = { alinear: 'center' };

  /** Informe completo: Ranking, Respuestas, Por pregunta y Por curso. */
  function excel(ex) {
    const cfg = ex.config, N = cfg.numPreguntas;
    const lista = ranking(ex.resultados);
    const maximo = lista.length ? lista[0].r.maximo : 0;

    // --- 1. Ranking ---
    const h1 = [
      [titulo(ex.nombre)],
      [nota([subtitulo(ex), 'Ordenado de mayor a menor puntaje (desempate: más correctas)'].filter(Boolean).join(' · '))],
      [],
      ['Puesto', 'Nombre', 'Código', 'Puntaje (de ' + maximo + ')', 'Porcentaje', 'Correctas', 'Incorrectas', 'En blanco', 'Nulas'].map(cab)
    ];
    lista.forEach(function (x, i) {
      const r = x.r, podio = x.puesto <= 3 ? { negrita: true } : {};
      h1.push([
        celda(x.puesto, i, Object.assign({}, centro, podio)), celda(r.nombre, i, podio), celda(r.codigo, i, centro),
        celda(r.puntaje, i, Object.assign({}, centro, podio)),
        celda(r.porcentaje / 100, i, { alinear: 'center', formato: '0.0%' }),
        celda(r.correctas, i, centro), celda(r.incorrectas, i, centro),
        celda(r.blancos, i, centro), celda(nulasDe(r), i, centro)
      ]);
    });
    const s = resumen(ex.resultados);
    const pie = { negrita: true };
    h1.push([]);
    [['Promedio', s.promedio], ['Puntaje más alto', s.alto], ['Puntaje más bajo', s.bajo], ['Estudiantes', s.n]].forEach(function (p) {
      h1.push([null, { v: p[0], e: pie }, null, { v: p[1], e: { negrita: true, alinear: 'center' } }]);
    });

    // --- 2. Respuestas de cada estudiante ---
    const h2 = [
      [titulo(ex.nombre + ' — Respuestas por estudiante')],
      [nota('Verde = correcta · Rojo = incorrecta · Gris "-" = en blanco · Naranja "?" = nula (marca poco clara) / "X" = nula (doble marca)')],
      [], [], [], []
    ];
    const fusiones = [];
    const filaCurso = [null, cab('Curso')], filaValor = [null, cab('Valor (pts)')], filaClave = [null, cab('Clave')];
    const filaNum = [cab('Puesto'), cab('Nombre')];
    for (let q = 1; q <= N; q++) {
      const g = rangoDe(cfg, q) || { curso: '', puntos: 0 };
      const fondo = g.destacado ? OSCURO : AZUL;
      filaCurso.push({ v: q === g.desde || q === 1 ? g.curso : null, e: { negrita: true, tam: 8, color: 'FFFFFF', fondo: fondo, alinear: 'center', ajustar: true, borde: true } });
      filaValor.push({ v: g.puntos, e: { tam: 9, alinear: 'center', borde: true } });
      const k = cfg.clave[q - 1];
      filaClave.push({ v: k === null || k === undefined ? '' : LETRAS[k], e: { negrita: true, color: '0000FF', alinear: 'center', borde: true } });
      filaNum.push({ v: q, e: { negrita: true, tam: 9, color: 'FFFFFF', fondo: fondo, alinear: 'center', borde: true } });
    }
    cfg.rangos.forEach(function (g) {
      if (g.hasta > g.desde) fusiones.push({ f0: 2, c0: g.desde + 1, f1: 2, c1: Math.min(g.hasta, N) + 1 });
    });
    h2[2] = filaCurso; h2[3] = filaValor; h2[4] = filaClave; h2[5] = filaNum;
    const pinta = {
      correcta: { fondo: 'C6EFCE', color: '006100' }, incorrecta: { fondo: 'FFC7CE', color: '9C0006' },
      blanco: { fondo: 'E7E6E6', color: '7F7F7F' }, nula: { fondo: 'FFD966', color: '7F6000' }, sinDato: {}
    };
    lista.forEach(function (x, i) {
      const f = [celda(x.puesto, i, centro), celda(x.r.nombre, i)];
      for (let q = 1; q <= N; q++) {
        f.push({
          v: (x.r.respuestas || [])[q - 1] || '',
          e: Object.assign({ tam: 9, alinear: 'center', borde: true }, pinta[estadoDe(x.r, q, cfg)])
        });
      }
      h2.push(f);
    });

    // --- 3. Por pregunta ---
    const h3 = [
      [titulo(ex.nombre + ' — Resultados por pregunta')],
      [nota('Cuántos estudiantes acertaron, fallaron, dejaron en blanco o anularon cada pregunta.')],
      [],
      ['N.º', 'Curso', 'Valor (pts)', 'Clave', 'Correctas', 'Incorrectas', 'En blanco', 'Nulas', '% acierto', 'Error más común'].map(cab)
    ];
    porPregunta(ex).forEach(function (p, i) {
      h3.push([
        celda(p.numero, i, centro), celda(p.curso, i, p.destacado ? { negrita: true } : {}), celda(p.valor, i, centro),
        celda(p.clave, i, { alinear: 'center', negrita: true, color: '0000FF' }),
        celda(p.correctas, i, centro), celda(p.incorrectas, i, centro), celda(p.blancos, i, centro), celda(p.nulas, i, centro),
        celda(p.acierto, i, { alinear: 'center', formato: '0%' }),
        celda(p.trampa ? p.trampa.letra + ' (' + p.trampa.veces + ')' : '', i, centro)
      ]);
    });

    // --- 4. Por curso ---
    const cs = porCurso(ex);
    const h4 = [
      [titulo(ex.nombre + ' — Puntaje por curso')],
      [nota('Puntos que obtuvo cada estudiante en cada curso.')],
      [],
      [cab('Puesto'), cab('Nombre')].concat(cs.map(function (c) {
        return { v: c.nombre, e: { negrita: true, tam: 9, color: 'FFFFFF', fondo: c.destacado ? OSCURO : AZUL, alinear: 'center', ajustar: true, borde: true } };
      }), [cab('Total')]),
      [null, { v: 'Puntaje máximo', e: { negrita: true, borde: true } }].concat(cs.map(function (c) {
        return { v: c.maximo, e: { negrita: true, alinear: 'center', borde: true } };
      }), [{ v: maximo, e: { negrita: true, alinear: 'center', borde: true } }])
    ];
    lista.forEach(function (x, i) {
      h4.push([celda(x.puesto, i, centro), celda(x.r.nombre, i)].concat(
        cursosDe(x.r, cfg).map(function (c) { return celda(c.puntos, i, centro); }),
        [celda(x.r.puntaje, i, { alinear: 'center', negrita: true })]));
    });
    h4.push([null, { v: '% de acierto del grupo', e: { negrita: true, borde: true } }].concat(cs.map(function (c) {
      return { v: c.acierto, e: { negrita: true, alinear: 'center', formato: '0%', borde: true } };
    })));

    const anchosP = [8, 34];
    for (let q = 0; q < N; q++) anchosP.push(4.2);
    return XLSX.libro([
      { nombre: 'Ranking', filas: h1, anchos: [8, 34, 12, 13, 12, 11, 12, 11, 9], altos: { 0: 22, 3: 30 }, congelar: { filas: 4 } },
      { nombre: 'Respuestas', filas: h2, anchos: anchosP, altos: { 0: 22, 2: 30 }, congelar: { filas: 6, columnas: 2 }, fusiones: fusiones, horizontal: true },
      { nombre: 'Por pregunta', filas: h3, anchos: [6, 26, 11, 8, 11, 12, 11, 9, 11, 17], altos: { 0: 22 }, congelar: { filas: 4 } },
      { nombre: 'Por curso', filas: h4, anchos: [8, 34].concat(cs.map(function () { return 13; }), [9]), altos: { 0: 22, 3: 34 }, congelar: { filas: 5, columnas: 2 }, horizontal: true }
    ]);
  }

  /**
   * apellidoPrimero — "Luis Alberto Soto De la Vega" -> "Soto De la Vega, Luis Alberto".
   * Si los apellidos se escribieron por separado se usan tal cual. Si no (el
   * nombre vino del archivo o de la lista), son las dos últimas palabras,
   * o la última cuando solo hay dos. "de", "del", "la"… van con la siguiente.
   */
  function apellidoPrimero(nombre, apellidos) {
    const n = String(nombre || '').trim().replace(/\s+/g, ' ');
    if (/[,()]/.test(n)) return n;   // ya viene "Apellidos, Nombres", o es "(sin nombre)"
    if (apellidos && n.length > apellidos.length && n.slice(-apellidos.length - 1) === ' ' + apellidos) {
      return apellidos + ', ' + n.slice(0, -apellidos.length - 1);
    }
    const partes = [];
    let suelta = '';
    n.split(' ').forEach(function (p) {
      suelta += (suelta ? ' ' : '') + p;
      if (!/^(de|del|la|las|los|y|da|dos|van|von|san|santa)$/i.test(p)) { partes.push(suelta); suelta = ''; }
    });
    if (suelta) partes.push(suelta);
    if (partes.length < 2) return n;
    const corte = partes.length === 2 ? 1 : partes.length - 2;
    return partes.slice(corte).join(' ') + ', ' + partes.slice(0, corte).join(' ');
  }

  /** Excel resumido: una sola hoja con puesto, apellidos y nombres, nota y porcentaje. */
  function excelResumido(ex) {
    const lista = ranking(ex.resultados);
    const nombreDe = function (r) { return apellidoPrimero(r.nombre, r.apellidos); };
    const pct = { alinear: 'center', formato: '0.0%' };
    const filas = [
      [titulo(ex.nombre)],
      [nota([subtitulo(ex), 'De mayor a menor nota'].filter(Boolean).join(' · '))],
      [],
      ['Puesto', 'Apellidos y nombres', 'Nota (de ' + (lista.length ? lista[0].r.maximo : 0) + ')', 'Porcentaje'].map(cab)
    ];
    lista.forEach(function (x, i) {
      filas.push([celda(x.puesto, i, centro), celda(nombreDe(x.r), i),
        celda(x.r.puntaje, i, { alinear: 'center', negrita: true }), celda(x.r.porcentaje / 100, i, pct)]);
    });

    const extremo = function (texto, puntaje) {
      const quienes = lista.filter(function (x) { return x.r.puntaje === puntaje; });
      return [null, { v: texto + ': ' + nombreDe(quienes[0].r) + (quienes.length > 1 ? ' y ' + (quienes.length - 1) + ' más' : ''), e: { negrita: true } },
        { v: puntaje, e: { negrita: true, alinear: 'center' } },
        { v: quienes[0].r.porcentaje / 100, e: Object.assign({ negrita: true }, pct) }];
    };
    if (lista.length) {
      const s = resumen(ex.resultados);
      filas.push([], extremo('Nota más alta', s.alto), extremo('Nota más baja', s.bajo));
    }
    return XLSX.libro([{ nombre: 'Resumen', filas: filas, anchos: [9, 50, 14, 13], altos: { 0: 22, 3: 24 }, congelar: { filas: 4 } }]);
  }

  /** Tabla plana (una fila por estudiante) para el CSV. */
  function tabla(ex) {
    const cab = ['Puesto', 'Nombre', 'Codigo', 'Puntaje', 'Puntaje_maximo', 'Porcentaje', 'Correctas', 'Incorrectas',
      'En_blanco', 'Nulas_total', 'Nulas_doble_marca', 'Nulas_marca_dudosa', 'Corregidas_a_mano', 'Fecha'];
    for (let q = 1; q <= ex.config.numPreguntas; q++) cab.push('P' + q);
    return [cab].concat(ranking(ex.resultados).map(function (x) {
      const r = x.r;
      const f = [x.puesto, r.nombre, r.codigo, r.puntaje, r.maximo, r.porcentaje, r.correctas, r.incorrectas,
        r.blancos, nulasDe(r), r.anuladas || 0, r.dudosas || 0, r.corregidas || 0, new Date(r.fecha).toLocaleString()];
      for (let q = 0; q < ex.config.numPreguntas; q++) f.push((r.respuestas || [])[q] || '');
      return f;
    }));
  }

  /* -------------------------------------------------------------------
     Boleta del estudiante (una imagen: sirve para WhatsApp y para imprimir)
     ------------------------------------------------------------------- */

  /**
   * boleta — Dibuja el resultado de un estudiante.
   * @returns {HTMLCanvasElement}
   */
  function boleta(ex, registro) {
    const W = 1000, M = 48, esc = 1.5;
    const cs = cursosDe(registro, ex.config);
    const N = ex.config.numPreguntas, porFila = 20, filasN = Math.ceil(N / porFila);
    const yCursos = 372, altoCurso = 34;
    const yResp = yCursos + 46 + cs.length * altoCurso + 40;
    const H = yResp + 40 + filasN * 62 + 70;

    const c = document.createElement('canvas');
    c.width = W * esc; c.height = H * esc;
    const g = c.getContext('2d');
    g.scale(esc, esc);
    g.textBaseline = 'middle';

    const texto = function (t, x, y, tam, color, peso, alinear, anchoMax) {
      g.font = (peso || 400) + ' ' + tam + 'px system-ui, "Segoe UI", Roboto, sans-serif';
      g.fillStyle = color; g.textAlign = alinear || 'left';
      if (anchoMax) {   // un nombre muy largo se achica en vez de salirse
        while (tam > 10 && g.measureText(t).width > anchoMax) {
          tam--;
          g.font = (peso || 400) + ' ' + tam + 'px system-ui, "Segoe UI", Roboto, sans-serif';
        }
      }
      g.fillText(t, x, y);
    };
    const caja = function (x, y, w, h, r, color) {
      g.beginPath(); g.roundRect(x, y, w, h, r); g.fillStyle = color; g.fill();
    };

    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#1F3864'; g.fillRect(0, 0, W, 104);
    texto(ex.nombre, M, 42, 28, '#fff', 700, 'left', W - 2 * M);
    texto(subtitulo(ex) || 'Resultado del examen', M, 76, 17, '#c7d7f0', 400, 'left', W - 2 * M);

    texto(registro.nombre, M, 146, 32, '#111827', 700, 'left', W - 2 * M);
    if (registro.codigo) texto('Código: ' + registro.codigo, M, 178, 17, '#6b7280');

    const puesto = ranking(ex.resultados).find(function (x) { return x.r.id === registro.id; });
    const fichas = [
      [String(registro.puntaje), 'de ' + registro.maximo + ' puntos', '#1F3864', '#fff'],
      [puesto ? puesto.puesto + '.º' : '—', 'de ' + ex.resultados.length + ' estudiantes', '#DDEBF7', '#1F3864'],
      [String(registro.correctas), 'correctas', '#C6EFCE', '#006100'],
      [String(registro.incorrectas), 'incorrectas', '#FFC7CE', '#9C0006'],
      [String(registro.blancos), 'en blanco', '#E7E6E6', '#4b5563'],
      [String(nulasDe(registro)), 'nulas', '#FFE699', '#7F6000']
    ];
    const anchoF = (W - 2 * M - 5 * 12) / 6;
    fichas.forEach(function (f, i) {
      const x = M + i * (anchoF + 12);
      caja(x, 204, anchoF, 104, 12, f[2]);
      texto(f[0], x + anchoF / 2, 244, 36, f[3], 700, 'center', anchoF - 14);
      texto(f[1], x + anchoF / 2, 284, 14, f[3], 400, 'center', anchoF - 10);
    });

    texto('Resultado por curso', M, yCursos - 18, 19, '#111827', 700);
    cs.forEach(function (k, i) {
      const y = yCursos + 24 + i * altoCurso;
      const prop = k.preguntas.length ? k.aciertos / k.preguntas.length : 0;
      texto(k.nombre, M, y, 16, '#111827', k.destacado ? 700 : 400, 'left', 300);
      caja(M + 320, y - 8, 330, 16, 8, '#E5E7EB');
      if (prop > 0) caja(M + 320, y - 8, Math.max(16, 330 * prop), 16, 8, '#2E75B6');
      texto(k.aciertos + ' de ' + k.preguntas.length, M + 746, y, 16, '#4b5563', 400, 'right');
      texto(k.puntos + ' / ' + k.maximo + ' pts', W - M, y, 16, '#111827', 600, 'right');
    });

    texto('Respuestas', M, yResp, 19, '#111827', 700);
    texto('Arriba, lo que marcó. Abajo, la clave cuando no acertó.', M + 126, yResp + 1, 14, '#6b7280');
    const lado = (W - 2 * M) / porFila;
    const color = { correcta: ['#C6EFCE', '#006100'], incorrecta: ['#FFC7CE', '#9C0006'], blanco: ['#E7E6E6', '#6b7280'], nula: ['#FFE699', '#7F6000'], sinDato: ['#fff', '#fff'] };
    for (let q = 1; q <= N; q++) {
      const x = M + ((q - 1) % porFila) * lado, y = yResp + 34 + Math.floor((q - 1) / porFila) * 62;
      const est = estadoDe(registro, q, ex.config), k = ex.config.clave[q - 1];
      texto(String(q), x + lado / 2, y, 11, '#9ca3af', 400, 'center');
      caja(x + 3, y + 9, lado - 6, 24, 6, color[est][0]);
      texto((registro.respuestas || [])[q - 1] || '', x + lado / 2, y + 22, 15, color[est][1], 700, 'center');
      if (est !== 'correcta' && k !== null && k !== undefined) texto(LETRAS[k], x + lado / 2, y + 43, 12, '#4b5563', 600, 'center');
    }
    texto('Nula: dos marcas (X) o marca poco clara (?). No resta puntos.', M, H - 32, 13, '#6b7280');
    return c;
  }

  global.INFORME = {
    ranking: ranking, resumen: resumen, porPregunta: porPregunta, porCurso: porCurso,
    nulasDe: nulasDe, rangoDe: rangoDe, apellidoPrimero: apellidoPrimero,
    excel: excel, excelResumido: excelResumido, tabla: tabla, boleta: boleta
  };
})(window);
