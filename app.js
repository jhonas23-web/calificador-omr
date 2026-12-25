/* =====================================================================
   app.js — Interfaz y estado de la aplicación
   ---------------------------------------------------------------------
   Se encarga de todo lo que NO es visión por computadora:
     - Varios exámenes, cada uno con su clave, sus puntajes y sus resultados.
     - Subida de fotos (una, en lote, o con la cámara guiada).
     - Cálculo del puntaje con puntajes variables por rango.
     - Revisión manual: el docente puede decidir las preguntas dudosas
       y corregir cualquier lectura de la app.
     - Ranking, estadísticas, exportación y copias de seguridad.

   La detección vive en omr.js; la geometría de la hoja en geometria.js; las
   fotos se guardan con almacen.js; los informes se arman en informe.js.
   ===================================================================== */

(function () {
  'use strict';

  const CLAVE_LISTA = 'omr_examenes_v1';      // { activo, lista: [{ id, nombre }] }
  const PREFIJO_EXAMEN = 'omr_ex_';           // + id -> { nombre, institucion, fecha, config, ... }
  const CLAVE_CONFIG_VIEJA = 'omr_config_v1';         // versión con un solo examen
  const CLAVE_RESULTADOS_VIEJA = 'omr_resultados_v1';
  const LETRAS = ['A', 'B', 'C', 'D', 'E'];

  // La escala de tinta cambió en la versión 2 (ver lectura.js): los
  // porcentajes guardados por la versión 1 ya no significan lo mismo.
  const VERSION_CONFIG = 2;
  const NIVELES = {
    flexible: { umbral: 28, margen: 12, minima: 12 },
    normal:   { umbral: 35, margen: 15, minima: 15 },
    estricta: { umbral: 45, margen: 15, minima: 15 }
  };

  /* -------------------------------------------------------------------
     Estado global
     ------------------------------------------------------------------- */
  const estado = {
    examenes: [],          // [{ id, nombre }]
    // Examen abierto
    examen: { id: null, nombre: '', institucion: '', fecha: '' },
    config: configPorDefecto(),
    resultados: [],
    // Copia de la configuración con la que se calificaron esos resultados:
    // si la actual ya no coincide, hay que recalificar (ver hayPendiente).
    calificadoCon: null,
    avisoEscala: null,     // umbral viejo, si se migró desde la versión 1

    // Hoja en revisión: { respuestas, posiciones, warpedCanvas, calificacion,
    //   archivo, correcciones, registroId, calidad, formato }
    //   correcciones = { numeroPregunta: 'A'..'E' | 'blanco' | 'nula' }
    //   registroId   = null si es nueva; el id del registro si se está
    //                  re-revisando una hoja ya guardada.
    escaneoActual: null,
    ultimosIds: [],        // hojas del último lote (para la revisión rápida)
    cvListo: false,        // ¿ya cargó OpenCV dentro del worker?
    procesando: false,     // hay una foto o un lote en curso
    orden: { campo: 'puesto', asc: true },
    panel: 'ranking',
    buscar: ''
  };

  function configPorDefecto() {
    return Object.assign({
      version: VERSION_CONFIG,
      numPreguntas: 50,
      clave: new Array(50).fill(null),                 // índices 0..4, o null
      rangos: [{ curso: '', desde: 1, hasta: 50, puntos: 1, destacado: false }],
      formato: 'plantilla',   // 'plantilla' | 'externa'
      bloques: 2,             // columnas de preguntas (solo hoja externa)
      alumnos: []             // [{ nombre, codigo }]
    }, NIVELES.normal);       // umbral, margen y minima, en %
  }

  const $ = function (id) { return document.getElementById(id); };

  /** Crea un elemento con clase y texto. */
  function el(etiqueta, clase, texto) {
    const e = document.createElement(etiqueta);
    if (clase) e.className = clase;
    if (texto !== undefined) e.textContent = texto;
    return e;
  }

  function boton(texto, clase, alPulsar, titulo) {
    const b = el('button', 'btn ' + (clase || 'btn-suave'), texto);
    b.type = 'button';
    if (titulo) b.title = titulo;
    b.addEventListener('click', alPulsar);
    return b;
  }

  function copia(x) { return JSON.parse(JSON.stringify(x)); }
  function nuevoId() { return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7); }
  function plural(n, uno, varios) { return n + ' ' + (n === 1 ? uno : varios); }

  /* ===================================================================
     AVISOS Y PREGUNTAS
     =================================================================== */

  /**
   * avisar — Mensaje breve abajo de la pantalla. Con `accion` lleva un
   * botón (por ejemplo, "Deshacer").
   * @returns {{cerrar:Function}}
   */
  function avisar(texto, op) {
    op = op || {};
    const caja = el('div', 'aviso' + (op.tipo ? ' aviso-' + op.tipo : ''));
    caja.appendChild(el('span', '', texto));
    let cerrado = false;
    const cerrar = function (porAccion) {
      if (cerrado) return;
      cerrado = true;
      caja.classList.add('sale');
      setTimeout(function () { caja.remove(); }, 250);
      if (!porAccion && op.alVencer) op.alVencer();
    };
    if (op.accion) {
      caja.appendChild(boton(op.accion, 'btn-aviso', function () { cerrar(true); op.alAccion(); }));
    }
    const zona = $('avisos');
    zona.appendChild(caja);
    // Por encima de todo, también de la cámara a pantalla completa.
    if (zona.showPopover) {
      if (zona.matches(':popover-open')) zona.hidePopover();
      zona.showPopover();
    }
    setTimeout(cerrar, op.ms || (op.accion ? 8000 : 4000));
    return { cerrar: cerrar };
  }

  /**
   * preguntar — Ventana con botones. Devuelve una promesa con el valor del
   * botón elegido, o null si se cerró sin elegir.
   * @param {Array} botones - [[texto, valor, clase], …]
   */
  function preguntar(titulo, texto, botones) {
    return new Promise(function (resolver) {
      const d = $('dlgPregunta');
      let valor = null;
      $('dlgTitulo').textContent = titulo;
      $('dlgTexto').textContent = texto;
      $('dlgBotones').innerHTML = '';
      botones.forEach(function (b) {
        $('dlgBotones').appendChild(boton(b[0], b[2], function () { valor = b[1]; d.close(); }));
      });
      d.addEventListener('close', function () { resolver(valor); }, { once: true });
      d.showModal();
    });
  }

  /* ===================================================================
     PERSISTENCIA
     =================================================================== */

  function escribir(clave, valor) {
    try {
      localStorage.setItem(clave, JSON.stringify(valor));
      return true;
    } catch (e) {
      console.warn('No se pudo guardar', clave, e);
      avisar('No se pudo guardar en este navegador. Guarda una copia de seguridad.', { tipo: 'error', ms: 8000 });
      return false;
    }
  }

  function leerJSON(clave) {
    try { return JSON.parse(localStorage.getItem(clave)); } catch (e) { return null; }
  }

  function guardarLista() {
    escribir(CLAVE_LISTA, { activo: estado.examen.id, lista: estado.examenes });
  }

  /** Guarda el examen abierto (configuración y resultados). */
  function guardarExamen() {
    return escribir(PREFIJO_EXAMEN + estado.examen.id, {
      nombre: estado.examen.nombre, institucion: estado.examen.institucion, fecha: estado.examen.fecha,
      config: estado.config, resultados: estado.resultados,
      calificadoCon: estado.calificadoCon, avisoEscala: estado.avisoEscala
    });
  }

  /** Tras un cambio de configuración: guarda y avisa discretamente. */
  function guardarConfig() {
    // Si el cambio no afecta a las notas (nombre de un curso, lista de
    // alumnos…), la copia de referencia se pone al día sola.
    if (!hayPendiente()) estado.calificadoCon = estado.resultados.length ? copia(estado.config) : null;
    if (guardarExamen()) {
      const chip = $('estadoGuardado');
      chip.textContent = 'Guardado ' + new Date().toLocaleTimeString();
      clearTimeout(guardarConfig._t);
      guardarConfig._t = setTimeout(function () { chip.textContent = ''; }, 2500);
    }
    renderPendiente();
  }

  function entre(v, min, max, def) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
  }

  /**
   * sanearConfig — Devuelve una configuración válida a partir de datos
   * guardados o importados, por viejos o dañados que estén.
   */
  function sanearConfig(c) {
    const d = configPorDefecto();
    if (!c || typeof c !== 'object') return d;

    const n = entre(c.numPreguntas, 1, 200, 50);
    d.numPreguntas = n;

    // La clave se recorta/rellena para que siempre mida exactamente n.
    const clave = Array.isArray(c.clave) ? c.clave : [];
    d.clave = new Array(n).fill(null).map(function (_, i) {
      const v = clave[i];
      return Number.isInteger(v) && v >= 0 && v <= 4 ? v : null;
    });

    d.rangos = Array.isArray(c.rangos) && c.rangos.length ? c.rangos.map(function (r) {
      return {
        curso: String(r.curso || ''), desde: parseInt(r.desde, 10) || 1, hasta: parseInt(r.hasta, 10) || 1,
        puntos: parseFloat(r.puntos) || 0, destacado: !!r.destacado
      };
    }) : [{ curso: '', desde: 1, hasta: n, puntos: 1, destacado: false }];

    if (c.formato === 'externa' || c.formato === 'plantilla') d.formato = c.formato;
    d.bloques = entre(c.bloques, 1, 4, 2);
    d.alumnos = Array.isArray(c.alumnos) ? c.alumnos.filter(function (a) { return a && a.nombre; }).map(function (a) {
      return { nombre: String(a.nombre), codigo: String(a.codigo || '') };
    }) : [];

    if (c.version === VERSION_CONFIG) {
      d.umbral = entre(c.umbral, 20, 60, d.umbral);
      d.margen = entre(c.margen, 5, 30, d.margen);
      d.minima = Math.min(entre(c.minima, 8, 30, d.minima), d.umbral);
    }
    return d;
  }

  function sanearResultados(lista) {
    return (Array.isArray(lista) ? lista : []).filter(function (r) { return r && r.id; }).map(function (r) {
      const num = function (v) { return Number.isFinite(v) ? v : 0; };
      return Object.assign({}, r, {
        id: String(r.id), nombre: String(r.nombre || '(sin nombre)'), codigo: String(r.codigo || ''),
        fecha: String(r.fecha || ''), respuestas: Array.isArray(r.respuestas) ? r.respuestas.map(String) : [],
        numPreguntas: num(r.numPreguntas), puntaje: num(r.puntaje), maximo: num(r.maximo), porcentaje: num(r.porcentaje),
        correctas: num(r.correctas), incorrectas: num(r.incorrectas), blancos: num(r.blancos),
        anuladas: num(r.anuladas), dudosas: num(r.dudosas), corregidas: num(r.corregidas)
      });
    });
  }

  /* ===================================================================
     EXÁMENES
     =================================================================== */

  /** Pone en `estado` los datos guardados de un examen. */
  function cargarExamen(id) {
    const d = leerJSON(PREFIJO_EXAMEN + id) || {};
    estado.examen = {
      id: id, nombre: String(d.nombre || 'Mi examen'), institucion: String(d.institucion || ''), fecha: String(d.fecha || '')
    };
    estado.config = sanearConfig(d.config);
    estado.resultados = sanearResultados(d.resultados);
    estado.calificadoCon = estado.resultados.length
      ? (d.calificadoCon ? sanearConfig(d.calificadoCon) : copia(estado.config)) : null;
    estado.avisoEscala = d.avisoEscala || null;
    estado.escaneoActual = null;
    estado.ultimosIds = [];
    estado.buscar = '';
  }

  /** Primera vez con esta versión: el examen único de antes pasa a la lista. */
  function cargarTodo() {
    const guardado = leerJSON(CLAVE_LISTA);
    if (guardado && Array.isArray(guardado.lista) && guardado.lista.length) {
      estado.examenes = guardado.lista.map(function (e) { return { id: String(e.id), nombre: String(e.nombre) }; });
      const activo = estado.examenes.find(function (e) { return e.id === guardado.activo; }) || estado.examenes[0];
      cargarExamen(activo.id);
      return;
    }

    const vieja = leerJSON(CLAVE_CONFIG_VIEJA);
    estado.examen = { id: nuevoId(), nombre: 'Mi examen', institucion: '', fecha: '' };
    estado.config = sanearConfig(vieja);
    estado.resultados = sanearResultados(leerJSON(CLAVE_RESULTADOS_VIEJA));
    estado.calificadoCon = estado.resultados.length ? copia(estado.config) : null;
    if (vieja && typeof vieja.umbral === 'number') estado.avisoEscala = vieja.umbral;
    estado.examenes = [{ id: estado.examen.id, nombre: estado.examen.nombre }];
    guardarExamen();
    guardarLista();
  }

  function abrirExamen(id) {
    if (id === estado.examen.id) return;
    // A mitad de un lote, las hojas que faltan irían a parar al otro examen.
    if (estado.procesando) { renderSelector(); return; }
    cargarExamen(id);
    guardarLista();
    $('tarjetaResultado').classList.add('oculto');
    $('progreso').classList.add('oculto');
    mensajeEscaneo('');
    pintarTodo();
  }

  /** Crea un examen y lo abre. */
  function crearExamen(nombre, config) {
    const base = { id: nuevoId(), nombre: nombre, institucion: estado.examen.institucion, fecha: '' };
    escribir(PREFIJO_EXAMEN + base.id, {
      nombre: base.nombre, institucion: base.institucion, fecha: base.fecha, config: config, resultados: []
    });
    estado.examenes.push({ id: base.id, nombre: base.nombre });
    abrirExamen(base.id);
  }

  function pedirExamenNuevo() {
    $('nuevoNombre').value = '';
    $('nuevoDesde').textContent = estado.examen.nombre;
    $('dlgNuevo').showModal();
  }

  function crearDelFormulario() {
    const nombre = $('nuevoNombre').value.trim() || 'Examen ' + (estado.examenes.length + 1);
    let c = configPorDefecto();
    if ($('nuevoCopiar').checked) {
      c = copia(estado.config);
      c.clave = new Array(c.numPreguntas).fill(null);
      c.alumnos = [];
    }
    crearExamen(nombre, c);
    irAVista('config');
    avisar('Examen «' + nombre + '» creado. Falta su clave de respuestas.');
  }

  function eliminarExamen() {
    const n = estado.resultados.length;
    preguntar('¿Eliminar «' + estado.examen.nombre + '»?',
      (n ? 'Se borran también ' + plural(n, 'resultado', 'resultados') + ' y sus fotos. ' : '') + 'No se puede deshacer.',
      [['Cancelar', false], ['Eliminar', true, 'btn-peligro']]
    ).then(function (si) {
      if (!si) return;
      const id = estado.examen.id;
      ALMACEN.borrar(estado.resultados.map(function (r) { return r.id; })).catch(function () { /* quedan huérfanas */ });
      localStorage.removeItem(PREFIJO_EXAMEN + id);
      estado.examenes = estado.examenes.filter(function (e) { return e.id !== id; });
      if (estado.examenes.length) {
        cargarExamen(estado.examenes[0].id);
        guardarLista();
        $('tarjetaResultado').classList.add('oculto');
        pintarTodo();
      } else {
        crearExamen('Mi examen', configPorDefecto());
      }
      avisar('Examen eliminado.');
    });
  }

  function renderSelector() {
    const s = $('selExamen');
    s.innerHTML = '';
    estado.examenes.forEach(function (e) {
      const o = el('option', '', e.nombre);
      o.value = e.id;
      s.appendChild(o);
    });
    s.value = estado.examen.id;
  }

  /* ===================================================================
     RECALIFICAR (cambió la clave, los puntajes o la exigencia)
     =================================================================== */

  /** Lo que influye en las notas, en un texto comparable. */
  function huella(c) {
    return JSON.stringify([c.numPreguntas, c.clave, c.umbral, c.margen, c.minima,
      c.rangos.map(function (r) { return [r.desde, r.hasta, r.puntos]; })]);
  }

  function hayPendiente() {
    return estado.resultados.length > 0 && !!estado.calificadoCon &&
           huella(estado.calificadoCon) !== huella(estado.config);
  }

  function renderPendiente() {
    const pend = hayPendiente();
    $('avisoPendiente').classList.toggle('oculto', !pend);
    if (!pend) return;
    const n = estado.resultados.length, a = estado.calificadoCon, b = estado.config;
    const soloExigencia = huella(Object.assign({}, a, { umbral: b.umbral, margen: b.margen, minima: b.minima })) === huella(b);
    $('textoPendiente').textContent = soloExigencia
      ? 'Cambiaste la exigencia y ya hay ' + plural(n, 'examen calificado', 'exámenes calificados') + ' con la anterior.'
      : 'Cambiaste la clave o los puntajes y ya hay ' + plural(n, 'examen calificado', 'exámenes calificados') +
        ' con los anteriores. ¿Los recalifico, o esto es para otro examen?';
    $('btnRecalificar').textContent = n === 1 ? 'Recalificar' : 'Recalificar los ' + n;
    $('btnRecalificar').disabled = !configCompleta().ok;
    $('btnEsOtro').classList.toggle('oculto', soloExigencia);
  }

  /** Respuestas a partir de lo guardado en la tabla, cuando ya no hay foto. */
  function respuestasDeLetras(letras) {
    return letras.map(function (x, i) {
      const e = { '-': 'blanco', 'X': 'anulada', '?': 'dudosa' }[x] || 'ok';
      return { numero: i + 1, indice: e === 'ok' ? LETRAS.indexOf(x) : -1, estado: e, ratios: [], candidatos: [], confianza: 'alta' };
    });
  }

  function limites() {
    return { umbral: estado.config.umbral / 100, margen: estado.config.margen / 100, minima: estado.config.minima / 100 };
  }

  /**
   * recalificar — Vuelve a calificar todos los resultados con la
   * configuración actual. Con la foto guardada también se aplica la nueva
   * exigencia; sin ella, solo la clave y los puntajes.
   */
  async function recalificar() {
    let sinFoto = 0, otros = 0;
    ocupar(true);
    try {
      for (const reg of estado.resultados) {
        if (reg.numPreguntas !== estado.config.numPreguntas) { otros++; continue; }
        const hoja = ALMACEN.tiene(reg.id) ? await ALMACEN.leer(reg.id) : null;
        if (hoja) {
          hoja.respuestas = OMR.redecidir(hoja.respuestas, limites());
          await ALMACEN.guardar(hoja);
          volcarEnRegistro(reg, reg.nombre, reg.codigo, calificar(hoja.respuestas, hoja.correcciones));
        } else {
          const corregidas = reg.corregidas;
          volcarEnRegistro(reg, reg.nombre, reg.codigo, calificar(respuestasDeLetras(reg.respuestas), {}));
          reg.corregidas = corregidas;
          sinFoto++;
        }
      }
    } finally { ocupar(false); }
    estado.calificadoCon = copia(estado.config);
    guardarExamen();
    renderPendiente();
    renderResultados();
    revisarListoParaEscanear();
    let t = plural(estado.resultados.length - otros, 'examen recalificado', 'exámenes recalificados') + '.';
    if (sinFoto) t += ' ' + sinFoto + ' sin foto guardada: se usaron las respuestas ya leídas.';
    if (otros) t += ' ' + otros + ' con otro número de preguntas quedaron como estaban.';
    avisar(t, { ms: 7000 });
  }

  /** Los cambios eran para otro examen: se separan y el actual queda como estaba. */
  function separarExamen() {
    const nueva = copia(estado.config);
    estado.config = copia(estado.calificadoCon);
    guardarExamen();
    const nombre = estado.examen.nombre + ' (2)';
    crearExamen(nombre, nueva);
    irAVista('config');
    $('inExamen').focus();
    $('inExamen').select();
    avisar('Los cambios están en un examen nuevo. El anterior quedó intacto.');
  }

  function deshacerCambios() {
    estado.config = copia(estado.calificadoCon);
    guardarConfig();
    aplicarConfigAlDOM();
    avisar('Configuración restaurada.');
  }

  /** Bloquea la configuración mientras se califica: evita mezclar criterios. */
  function ocupar(si) {
    estado.procesando = si;
    $('vista-config').inert = si;
    $('avisoPendiente').inert = si;
    $('selExamen').disabled = si;
    $('btnNuevoExamen').disabled = si;
  }

  /* ===================================================================
     PUNTAJES POR RANGO
     =================================================================== */

  /**
   * puntosDePregunta — ¿Cuánto vale la pregunta n si se responde bien?
   * Busca el primer rango que la contenga. Si ninguna la cubre, vale 0.
   */
  function puntosDePregunta(n) {
    for (let i = 0; i < estado.config.rangos.length; i++) {
      const r = estado.config.rangos[i];
      if (n >= r.desde && n <= r.hasta) return r.puntos;
    }
    return 0;
  }

  /**
   * validarRangos — Comprueba las tres cosas que pueden salir mal:
   *   1. Rangos mal formados (desde > hasta, fuera de 1..N).
   *   2. Rangos superpuestos (una pregunta en dos rangos).
   *   3. Preguntas sin ningún rango asignado.
   *
   * @returns {{ok:boolean, errores:string[], sinAsignar:number[], maximo:number}}
   */
  function validarRangos() {
    const n = estado.config.numPreguntas;
    const rangos = estado.config.rangos;
    const errores = [];

    // 1. Forma de cada rango
    rangos.forEach(function (r, i) {
      const etq = 'Rango ' + (i + 1);
      if (!Number.isFinite(r.desde) || !Number.isFinite(r.hasta)) {
        errores.push(etq + ': "Desde" y "Hasta" deben ser números.');
      } else if (r.desde < 1 || r.hasta > n) {
        errores.push(etq + ': debe estar dentro de 1 a ' + n + ' (tiene ' + r.desde + '–' + r.hasta + ').');
      } else if (r.desde > r.hasta) {
        errores.push(etq + ': "Desde" (' + r.desde + ') no puede ser mayor que "Hasta" (' + r.hasta + ').');
      }
      if (!Number.isFinite(r.puntos) || r.puntos < 0) {
        errores.push(etq + ': los puntos deben ser un número mayor o igual a 0.');
      }
    });

    // 2 y 3. Cobertura pregunta por pregunta
    const cobertura = new Array(n + 1).fill(0);
    rangos.forEach(function (r) {
      const d = Math.max(1, r.desde || 1);
      const h = Math.min(n, r.hasta || 0);
      for (let q = d; q <= h; q++) cobertura[q]++;
    });

    const superpuestas = [];
    const sinAsignar = [];
    for (let q = 1; q <= n; q++) {
      if (cobertura[q] > 1) superpuestas.push(q);
      if (cobertura[q] === 0) sinAsignar.push(q);
    }
    if (superpuestas.length) {
      errores.push('Preguntas en más de un rango (superpuestas): ' + resumirLista(superpuestas) + '.');
    }

    // Puntaje máximo: suma de lo que vale cada pregunta cubierta.
    let maximo = 0;
    for (let q = 1; q <= n; q++) maximo += puntosDePregunta(q);

    return {
      ok: errores.length === 0 && sinAsignar.length === 0,
      errores: errores,
      sinAsignar: sinAsignar,
      maximo: redondear(maximo)
    };
  }

  /** Convierte [1,2,3,7,8] en "1–3, 7–8" para no llenar la pantalla. */
  function resumirLista(nums) {
    if (!nums.length) return '';
    const partes = [];
    let ini = nums[0], prev = nums[0];
    for (let i = 1; i <= nums.length; i++) {
      const actual = nums[i];
      if (actual !== prev + 1) {
        partes.push(ini === prev ? String(ini) : ini + '–' + prev);
        ini = actual;
      }
      prev = actual;
    }
    return partes.join(', ');
  }

  /** Redondeo a 2 decimales evitando ruido de punto flotante (0.1+0.2). */
  function redondear(x) {
    return Math.round((x + Number.EPSILON) * 100) / 100;
  }

  /* ===================================================================
     RENDER: CONFIGURACIÓN
     =================================================================== */

  /** Dibuja la grilla de botones A–E, una fila por pregunta. */
  function renderClave() {
    const cont = $('gridClave');
    const n = estado.config.numPreguntas;
    cont.innerHTML = '';

    for (let q = 1; q <= n; q++) {
      const sel = estado.config.clave[q - 1];

      const item = document.createElement('div');
      item.className = 'clave-item' + (sel === null ? ' vacia' : '');

      const num = document.createElement('span');
      num.className = 'clave-num';
      num.textContent = q;
      item.appendChild(num);

      const ops = document.createElement('div');
      ops.className = 'clave-ops';
      LETRAS.forEach(function (letra, i) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = letra;
        b.className = (sel === i ? 'sel' : '');
        b.setAttribute('aria-label', 'Pregunta ' + q + ', opción ' + letra);
        b.addEventListener('click', function () {
          // Volver a pulsar la opción ya elegida la deselecciona.
          estado.config.clave[q - 1] = (estado.config.clave[q - 1] === i) ? null : i;
          renderClave();
          actualizarEstadoClave();
          guardarConfig();
          revisarListoParaEscanear();
        });
        ops.appendChild(b);
      });
      item.appendChild(ops);
      cont.appendChild(item);
    }
    actualizarEstadoClave();
  }

  function actualizarEstadoClave() {
    const faltan = [];
    estado.config.clave.forEach(function (v, i) { if (v === null) faltan.push(i + 1); });
    const chip = $('estadoClave');
    if (faltan.length === 0) {
      chip.textContent = '✓ Clave completa (' + estado.config.numPreguntas + ' preguntas).';
      chip.style.color = 'var(--verde-osc)';
    } else {
      chip.textContent = 'Faltan ' + faltan.length + ' pregunta(s): ' + resumirLista(faltan);
      chip.style.color = 'var(--amarillo)';
    }
  }

  /**
   * parsearClave — Acepta los dos formatos que un profesor usaría:
   *   "1:A, 2:C, 3:B"  (numerado, admite . = ) - y saltos de línea)
   *   "ACBED..."       (letras seguidas, en orden desde la pregunta 1)
   */
  function parsearClave(texto) {
    const n = estado.config.numPreguntas;
    const nueva = new Array(n).fill(null);
    const limpio = texto.trim();
    if (!limpio) return { nueva: nueva, aplicadas: 0, errores: ['El texto está vacío.'] };

    const errores = [];
    let aplicadas = 0;

    // ¿Trae números de pregunta? Entonces formato "n:LETRA".
    if (/\d/.test(limpio)) {
      const pares = limpio.split(/[,;\n\r]+/);
      pares.forEach(function (par) {
        const t = par.trim();
        if (!t) return;
        const m = t.match(/^(\d+)\s*[:.\-=\s]\s*([A-Ea-e])$/);
        if (!m) {
          errores.push('No se entendió "' + t + '".');
          return;
        }
        const q = parseInt(m[1], 10);
        if (q < 1 || q > n) {
          errores.push('La pregunta ' + q + ' está fuera del rango 1–' + n + '.');
          return;
        }
        nueva[q - 1] = LETRAS.indexOf(m[2].toUpperCase());
        aplicadas++;
      });
    } else {
      // Formato letras seguidas: se ignoran espacios y separadores.
      const letras = limpio.toUpperCase().replace(/[^A-E]/g, '').split('');
      if (letras.length > n) {
        errores.push('Pegaste ' + letras.length + ' letras pero hay ' + n + ' preguntas. Se usaron las primeras ' + n + '.');
      }
      letras.slice(0, n).forEach(function (l, i) {
        nueva[i] = LETRAS.indexOf(l);
        aplicadas++;
      });
    }
    return { nueva: nueva, aplicadas: aplicadas, errores: errores };
  }

  /**
   * leerClaveDeFoto — El docente marca una hoja con las respuestas correctas
   * y la app la lee como clave. Lo que no se lee claro queda sin definir.
   */
  function leerClaveDeFoto(file) {
    avisar('Leyendo la hoja…');
    ocupar(true);
    canvasDeArchivo(file)
      .then(function (canvas) { return OMR.procesar(canvas, opcionesOMR()); })
      .then(function (s) {
        ocupar(false);
        if (!s.ok) { preguntar('No se pudo leer la hoja', s.error, [['Entendido', true, 'btn-primario']]); return; }
        estado.config.clave = s.respuestas.map(function (r) {
          return r.estado === 'ok' && r.confianza === 'alta' ? r.indice : null;
        });
        const faltan = estado.config.clave.filter(function (v) { return v === null; }).length;
        renderClave();
        $('detalleClave').open = true;
        guardarConfig();
        revisarListoParaEscanear();
        avisar(faltan ? 'Clave leída, pero ' + plural(faltan, 'pregunta quedó', 'preguntas quedaron') + ' sin definir: complétalas.'
          : 'Clave leída. Compruébala antes de calificar.', { ms: 7000 });
      })
      .catch(function (e) { ocupar(false); avisar(e.message || String(e), { tipo: 'error' }); });
  }

  /** Dibuja la tabla editable de cursos y puntajes. */
  function renderRangos() {
    const tbody = $('tablaRangos').querySelector('tbody');
    tbody.innerHTML = '';

    estado.config.rangos.forEach(function (r, i) {
      const tr = document.createElement('tr');

      const tdCurso = document.createElement('td');
      const inp = el('input', 'in-curso');
      inp.type = 'text';
      inp.value = r.curso || '';
      inp.placeholder = 'Curso';
      inp.setAttribute('aria-label', 'Curso del rango ' + (i + 1));
      inp.addEventListener('input', function () {
        estado.config.rangos[i].curso = inp.value;
        clearTimeout(renderRangos._t);
        renderRangos._t = setTimeout(guardarConfig, 400);
      });
      tdCurso.appendChild(inp);
      tr.appendChild(tdCurso);

      [['desde', 1, 1], ['hasta', 1, 1], ['puntos', 0, 0.1]].forEach(function (k) {
        const max = k[0] === 'puntos' ? 1000 : estado.config.numPreguntas;
        tr.appendChild(celdaNumero(r[k[0]], k[1], max, k[2], function (v) {
          estado.config.rangos[i][k[0]] = v;
          onRangosCambian();
        }));
      });

      const td = el('td', 'celda-acciones');
      const estrella = boton('★', 'btn-estrella', function () {
        estado.config.rangos[i].destacado = !estado.config.rangos[i].destacado;
        estrella.setAttribute('aria-pressed', String(estado.config.rangos[i].destacado));
        guardarConfig();
      }, 'Destacar este curso en el informe');
      estrella.setAttribute('aria-pressed', String(!!r.destacado));
      td.appendChild(estrella);
      td.appendChild(boton('Quitar', 'btn-peligro', function () {
        estado.config.rangos.splice(i, 1);
        renderRangos();
        onRangosCambian();
      }));
      tr.appendChild(td);
      tbody.appendChild(tr);
    });
  }

  /** Celda <td> con un input numérico ya cableado. */
  function celdaNumero(valor, min, max, paso, alCambiar) {
    const td = document.createElement('td');
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.value = valor;
    inp.min = min;
    inp.max = max;
    inp.step = paso;
    inp.addEventListener('input', function () {
      const v = paso < 1 ? parseFloat(inp.value) : parseInt(inp.value, 10);
      alCambiar(Number.isFinite(v) ? v : NaN);
    });
    td.appendChild(inp);
    return td;
  }

  /** Se llama tras cualquier edición de rangos: valida, recalcula y guarda. */
  function onRangosCambian() {
    renderValidacion();
    guardarConfig();
    revisarListoParaEscanear();
  }

  /** Pinta los avisos de validación y el puntaje máximo en tiempo real. */
  function renderValidacion() {
    const v = validarRangos();
    const caja = $('validacionRangos');
    caja.innerHTML = '';

    const problemas = v.errores.slice();
    if (v.sinAsignar.length) {
      problemas.push('Preguntas SIN puntaje asignado: ' + resumirLista(v.sinAsignar) +
        ' (valdrían 0 puntos aunque se respondan bien).');
    }

    if (problemas.length === 0) {
      caja.className = 'validacion ok';
      caja.textContent = 'Los rangos cubren las ' + estado.config.numPreguntas + ' preguntas sin superponerse.';
    } else {
      caja.className = 'validacion error';
      const titulo = document.createElement('div');
      titulo.innerHTML = '<b>Revisa los rangos:</b>';
      caja.appendChild(titulo);
      const ul = document.createElement('ul');
      problemas.forEach(function (p) {
        const li = document.createElement('li');
        li.textContent = p;
        ul.appendChild(li);
      });
      caja.appendChild(ul);
    }

    $('puntajeMaximo').textContent = v.maximo;
  }

  /** Nivel de exigencia que corresponde a los valores actuales, o null. */
  function nivelActual() {
    const c = estado.config;
    return Object.keys(NIVELES).find(function (k) {
      const n = NIVELES[k];
      return n.umbral === c.umbral && n.margen === c.margen && n.minima === c.minima;
    }) || null;
  }

  /**
   * renderSensibilidad — Marca el nivel elegido y dibuja la barra de tramos.
   * Tres porcentajes sueltos no dicen nada; ver la franja "NULA" crecer al
   * mover un control lo explica solo.
   */
  function renderSensibilidad() {
    const c = estado.config, nivel = nivelActual();
    document.querySelectorAll('input[name="exigencia"]').forEach(function (r) { r.checked = r.value === nivel; });
    if (!nivel) $('detalleAjustes').open = true;

    ['minima', 'umbral', 'margen'].forEach(function (k) { $(k).value = c[k]; });
    $('lblMinima').textContent = c.minima + '%';
    $('lblUmbral').textContent = c.umbral + '%';
    $('lblMargen').textContent = c.margen + '%';
    $('tramoBlanco').style.width = c.minima + '%';
    $('tramoNulo').style.width = (c.umbral - c.minima) + '%';
    $('tramoValida').style.width = (100 - c.umbral) + '%';

    const caja = $('avisoSensibilidad');
    if (c.umbral > 48) {
      caja.className = 'validacion error';
      caja.textContent = 'Con la marca válida al ' + c.umbral + '% se anularán respuestas que a simple vista ' +
        'se entienden. En 44 hojas reales, al 60 % se anulaban 7 de cada 100 respuestas claras; al 35 %, menos de 1.';
    } else if (c.umbral - c.minima < 8) {
      caja.className = 'validacion error';
      caja.textContent = 'Casi no queda franja NULA: la app dará por buenas marcas poco claras.';
    } else {
      caja.className = 'validacion ok';
      caja.textContent = nivel ? 'Valores del nivel «' + nivel + '».' : 'Valores personalizados.';
    }
  }

  function renderAvisoColumnas() {
    const externa = estado.config.formato === 'externa';
    const n = estado.config.numPreguntas;

    if (externa) {
      const b = estado.config.bloques;
      const porBloque = Math.ceil(n / b);
      $('ayudaNumPreguntas').textContent =
        'Debe coincidir exactamente con las preguntas impresas en tu hoja. Si no coincide, la app lo detecta y avisa.';
      $('avisoColumnas').textContent =
        'Se leerán ' + b + ' columna(s) de ' + porBloque + ' preguntas' +
        (b > 1 ? ' (la 1ª columna: 1–' + porBloque + ').' : '.');
    } else {
      const layout = GEO.calcularLayout(n);
      $('ayudaNumPreguntas').innerHTML =
        'Debe coincidir con la constante <code>NUM_PREGUNTAS</code> de ' +
        '<a href="plantilla.html" target="_blank">plantilla.html</a>.';
      $('avisoColumnas').textContent =
        'La plantilla usará ' + layout.columnas + ' columna(s) de hasta ' + layout.filas + ' preguntas.';
    }
  }

  /** Consejos de foto: cambian según el formato de hoja elegido. */
  function renderConsejos() {
    const externa = estado.config.formato === 'externa';
    const items = externa
      ? ['Que se vea <b>completo el marco de color</b> que rodea las preguntas.',
         'Buena luz, sin sombras encima ni reflejos del flash.',
         'Lo más plana posible: si el papel se comba, la grilla se desalinea.',
         'No importa si sale torcida: la perspectiva se corrige sola.']
      : ['Que se vean los <b>4 cuadrados negros</b> de las esquinas.',
         'Buena luz, sin sombras encima ni reflejos del flash.',
         'Fondo de color distinto al papel (una mesa oscura funciona bien).',
         'No importa si la hoja sale torcida: la perspectiva se corrige sola.'];
    const ul = $('consejos');
    ul.innerHTML = '';
    items.forEach(function (t) {
      const li = document.createElement('li');
      li.innerHTML = t;
      ul.appendChild(li);
    });
  }

  /**
   * cambiarNumPreguntas — Redimensiona la clave conservando lo ya elegido
   * y recorta los rangos que se salgan del nuevo total.
   */
  function cambiarNumPreguntas(n) {
    n = Math.max(1, Math.min(200, parseInt(n, 10) || 1));
    const anterior = estado.config.clave;
    estado.config.numPreguntas = n;
    estado.config.clave = new Array(n).fill(null).map(function (_, i) {
      return i < anterior.length ? anterior[i] : null;
    });
    estado.config.rangos.forEach(function (r) {
      r.desde = Math.min(Math.max(1, r.desde), n);
      r.hasta = Math.min(Math.max(1, r.hasta), n);
    });

    renderAvisoColumnas();
    renderClave();
    renderRangos();
    renderValidacion();
    guardarConfig();
    revisarListoParaEscanear();
  }

  /* ---- Lista de estudiantes ---- */

  /** "José  ÁLVAREZ_" y "jose alvarez" son la misma persona. */
  function normalizarNombre(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function leerAlumnos(texto) {
    return texto.split(/\r?\n/).map(function (l) {
      const p = l.split(/[;\t]/);
      return { nombre: (p[0] || '').trim(), codigo: (p[1] || '').trim() };
    }).filter(function (a) { return a.nombre; });
  }

  /** Estudiantes de la lista que todavía no tienen resultado. */
  function alumnosFaltan() {
    const ya = {};
    estado.resultados.forEach(function (r) { ya[normalizarNombre(r.nombre)] = true; });
    return estado.config.alumnos.filter(function (a) { return !ya[normalizarNombre(a.nombre)]; });
  }

  /**
   * alumnoPara — Busca en la lista a quién corresponde un nombre escrito a
   * medias ("Ana Perez" -> "Ana Pérez Rojas"). Solo si hay UN candidato.
   */
  function alumnoPara(texto) {
    const t = normalizarNombre(texto);
    if (!t) return null;
    const exacto = estado.config.alumnos.find(function (a) { return normalizarNombre(a.nombre) === t; });
    if (exacto) return exacto;
    const palabras = t.split(' ');
    if (palabras.length < 2) return null;
    const posibles = estado.config.alumnos.filter(function (a) {
      const suyas = normalizarNombre(a.nombre).split(' ');
      return palabras.every(function (p) { return suyas.indexOf(p) >= 0; });
    });
    return posibles.length === 1 ? posibles[0] : null;
  }

  function renderAlumnos() {
    const n = estado.config.alumnos.length;
    $('estadoAlumnos').textContent = n ? plural(n, 'estudiante en la lista.', 'estudiantes en la lista.') : '';
    const dl = $('listaAlumnos');
    dl.innerHTML = '';
    alumnosFaltan().forEach(function (a) {
      const o = document.createElement('option');
      o.value = a.nombre;
      if (a.codigo) o.label = a.codigo;
      dl.appendChild(o);
    });
  }

  /* ===================================================================
     ¿SE PUEDE ESCANEAR YA?
     =================================================================== */

  function configCompleta() {
    const faltan = estado.config.clave.filter(function (v) { return v === null; }).length;
    const problemas = [];
    if (faltan > 0) problemas.push('la clave de respuestas está incompleta (' + faltan + ' sin definir)');
    if (!validarRangos().ok) problemas.push('los rangos de puntaje tienen errores');
    return { ok: problemas.length === 0, problemas: problemas };
  }

  /** La app solo califica si hay clave completa, rangos válidos y nada a medias. */
  function revisarListoParaEscanear() {
    const c = configCompleta();
    let texto = '';
    if (!c.ok) texto = 'Antes de calificar, completa la configuración: ' + c.problemas.join(' y ') + '.';
    else if (hayPendiente()) texto = 'Antes de calificar más hojas, decide arriba qué hacer con el cambio de clave, puntajes o exigencia.';
    $('bloqueoConfig').textContent = texto;
    $('bloqueoConfig').classList.toggle('oculto', !texto);
    renderPendiente();
    return !texto;
  }

  /** Igual que la anterior, pero lleva al usuario a donde se arregla. */
  function listoODetener() {
    if (estado.procesando) { avisar('Espera a que termine de calificar.'); return false; }
    if (revisarListoParaEscanear()) return true;
    if (!configCompleta().ok) irAVista('config');
    else window.scrollTo({ top: 0, behavior: 'smooth' });
    avisar($('bloqueoConfig').textContent, { ms: 6000 });
    return false;
  }

  /* ===================================================================
     CARGA DE FOTOS (una a una, o en lote)
     =================================================================== */

  function mensajeEscaneo(texto, tipo) {
    const caja = $('mensajeEscaneo');
    caja.className = 'alerta alerta-' + (tipo || 'info') + (texto ? '' : ' oculto');
    caja.textContent = texto || '';
  }

  // Los iPhone no admiten lienzos de más de 16,7 millones de píxeles (los
  // dejan en blanco sin avisar) y un celular modesto se queda sin memoria.
  // Una foto normal de 12 MP pasa intacta; solo se reducen las de 48 MP o más.
  const MAX_PIXELES = 13e6;

  /** Vuelca un archivo de imagen en un canvas. */
  function canvasDeArchivo(file) {
    return new Promise(function (resolver, rechazar) {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = function () {
        const canvas = document.createElement('canvas');
        const pixeles = img.naturalWidth * img.naturalHeight;
        const escala = Math.min(1, Math.sqrt(MAX_PIXELES / pixeles));
        canvas.width = Math.round(img.naturalWidth * escala);
        canvas.height = Math.round(img.naturalHeight * escala);
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolver(canvas);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        rechazar(new Error('No se pudo leer la imagen (¿es un JPG o PNG?)'));
      };
      img.src = url;
    });
  }

  /** "ana_perez.jpg" -> "ana perez" */
  function nombreSinExtension(nombreArchivo) {
    return nombreArchivo.replace(/\.[^.]+$/, '').replace(/_+/g, ' ').trim();
  }

  /** Nombre y código propuestos para una foto, según su archivo y la lista. */
  function personaDeArchivo(nombreArchivo) {
    const n = nombreSinExtension(nombreArchivo);
    return alumnoPara(n) || { nombre: n, codigo: '' };
  }

  function registroConNombre(nombre) {
    const t = normalizarNombre(nombre);
    if (!t || t === 'sin nombre') return null;
    return estado.resultados.find(function (r) { return normalizarNombre(r.nombre) === t; }) || null;
  }

  /**
   * recibirArchivos — Punto de entrada de la subida.
   *
   * Una sola foto  -> flujo detallado: la muestras, revisas y guardas a mano.
   * Varias fotos   -> lote: se califican y guardan solas, usando el nombre
   *                   del archivo como nombre del estudiante (editable luego
   *                   en la tabla de Resultados).
   *
   * @param {boolean} deCamara - foto recién tomada con el celular. Su nombre
   *        de archivo ("image.jpg", "1766612.jpg") no dice quién es el
   *        alumno, así que el campo Nombre se deja vacío.
   */
  function recibirArchivos(fileList, deCamara) {
    const archivos = Array.from(fileList).filter(function (f) { return f.type.indexOf('image/') === 0; });
    if (!archivos.length) {
      mensajeEscaneo('No reconocí ninguna imagen ahí. Usa fotos en JPG o PNG.', 'aviso');
      return;
    }
    if (!listoODetener()) return;
    if (archivos.length === 1) procesarUnaFoto(archivos[0], deCamara);
    else procesarLote(archivos);
  }

  /** Prepara `escaneoActual` con lo que devolvió el lector. */
  function tomarEscaneo(salida, archivo) {
    estado.escaneoActual = {
      respuestas: salida.respuestas, posiciones: salida.posiciones, warpedCanvas: salida.warpedCanvas,
      calificacion: calificar(salida.respuestas), archivo: archivo, correcciones: {}, registroId: null,
      calidad: salida.calidad, formato: estado.config.formato
    };
  }

  /** Flujo de UNA foto: procesar y mostrar la tarjeta de revisión. */
  function procesarUnaFoto(file, deCamara) {
    ocupar(true);
    $('progreso').classList.add('oculto');
    $('bloqueRevision').classList.add('oculto');
    $('zonaSoltar').classList.add('leyendo');
    // Si OpenCV aún no cargó, OMR.procesar espera: la foto no se pierde.
    mensajeEscaneo(estado.cvListo
      ? 'Leyendo la hoja…'
      : 'Foto recibida. Se calificará sola en cuanto termine de cargar OpenCV…', 'info');

    canvasDeArchivo(file)
      .then(function (canvas) { return OMR.procesar(canvas, opcionesOMR()); })
      .then(function (salida) {
        if (!salida.ok) {
          mensajeEscaneo(salida.error, 'error');
          $('tarjetaResultado').classList.add('oculto');
          return;
        }
        tomarEscaneo(salida, file.name);
        mensajeEscaneo('');
        const sinNombre = deCamara || nombreDeTelefono(file.name);
        const p = sinNombre ? { nombre: '', codigo: '' } : personaDeArchivo(file.name);
        estado.escaneoActual.sinNombre = sinNombre;
        mostrarResultado(p.nombre, p.codigo);
        if (sinNombre) { persona.dialogo.preparar(); preguntarDeQuien(); }
      })
      .catch(function (e) { mensajeEscaneo('Error al procesar: ' + (e.message || e), 'error'); })
      .finally(function () {
        ocupar(false);
        $('zonaSoltar').classList.remove('leyendo');
      });
  }

  /** Si alguna foto es de alguien que ya está en Resultados, pregunta qué hacer. */
  function preguntarRepetidos(personas) {
    const n = personas.filter(function (p) { return registroConNombre(p.nombre); }).length;
    if (!n) return Promise.resolve('nuevas');
    return preguntar(n === 1 ? 'Un estudiante ya tiene resultado' : n + ' estudiantes ya tienen resultado',
      'Si vuelves a calificar la misma hoja, reemplaza el resultado anterior para que no salga dos veces en el ranking.',
      [['Cancelar', null], ['Guardar aparte', 'nuevas'], ['Reemplazar', 'reemplazar', 'btn-primario']]);
  }

  /**
   * procesarLote — Califica N fotos una tras otra y las guarda solas.
   *
   * El lector (worker) es uno solo; para no perder tiempo, mientras lee una
   * hoja ya se va abriendo la foto siguiente.
   */
  async function procesarLote(archivos) {
    const personas = archivos.map(function (f) { return personaDeArchivo(f.name); });
    const modo = await preguntarRepetidos(personas);
    if (!modo) return;

    ocupar(true);
    estado.escaneoActual = null;
    estado.ultimosIds = [];
    $('bloqueRevision').classList.add('oculto');
    $('tarjetaResultado').classList.add('oculto');
    mensajeEscaneo('');
    prepararProgreso(archivos);

    const fallos = [], malas = [];
    const abrir = function (i) {
      if (i >= archivos.length) return null;
      const p = canvasDeArchivo(archivos[i]);
      p.catch(function () { /* se informa al llegar su turno */ });
      return p;
    };
    let siguiente = abrir(0);

    try {
      for (let i = 0; i < archivos.length; i++) {
        const f = archivos[i];
        actualizarProgreso(i, archivos.length, f.name);
        const foto = siguiente;
        siguiente = abrir(i + 1);
        try {
          const canvas = await foto;
          const salida = await OMR.procesar(canvas, opcionesOMR());
          if (!salida.ok) {
            fallos.push(f.name);
            marcarFilaLote(i, 'error', 'No se pudo leer', salida.error);
            continue;
          }

          const cal = calificar(salida.respuestas);
          const previo = modo === 'reemplazar' ? registroConNombre(personas[i].nombre) : null;
          const reg = guardarRegistro(personas[i].nombre, personas[i].codigo, cal, previo, f.name, salida.calidad);
          await conservarHoja(reg.id, salida, f.name, {});
          estado.ultimosIds.push(reg.id);
          if (salida.calidad.nivel === 'mala') malas.push(f.name);
          marcarFilaLote(i, cal.nulas || salida.calidad.nivel === 'mala' ? 'aviso' : 'ok',
            cal.obtenido + ' / ' + cal.maximo +
            (cal.nulas ? ' · ' + plural(cal.nulas, 'nula', 'nulas') : '') +
            (salida.calidad.nivel === 'mala' ? ' · foto mala' : ''),
            salida.calidad.nivel === 'buena' ? '' : salida.calidad.consejos[0], reg.id);
        } catch (e) {
          fallos.push(f.name);
          marcarFilaLote(i, 'error', e.message || 'Error');
        }
      }
    } finally { ocupar(false); }

    actualizarProgreso(archivos.length, archivos.length, null);
    let t = plural(estado.ultimosIds.length, 'hoja calificada y guardada', 'hojas calificadas y guardadas') + ' de ' + archivos.length + '.';
    if (fallos.length) t += ' No se pudieron leer: ' + fallos.join(', ') + '. Repite esas fotos.';
    if (malas.length) t += ' Conviene repetir la foto de: ' + malas.join(', ') + '.';
    mensajeEscaneo(t, fallos.length || malas.length ? 'aviso' : 'exito');
    renderResultados();
    renderBloqueRevision();
  }

  /**
   * conservarHoja — Guarda la foto enderezada para poder reabrirla después.
   * Se comprime a JPEG: un lienzo crudo pesa ~5 MB, el JPEG ~150 KB.
   */
  function conservarHoja(id, salida, archivo, correcciones) {
    return new Promise(function (resolver) {
      salida.warpedCanvas.toBlob(function (blob) {
        if (!blob) { resolver(); return; }
        ALMACEN.guardar({
          id: id, examen: estado.examen.id, imagen: blob, respuestas: salida.respuestas, posiciones: salida.posiciones,
          archivo: archivo, correcciones: Object.assign({}, correcciones), calidad: salida.calidad,
          formato: salida.formato || estado.config.formato
        }).catch(function (e) {
          console.warn('No se pudo guardar la foto:', e);
          avisar('La nota se guardó, pero no la foto de ' + archivo + ' (¿falta espacio?).', { tipo: 'error' });
        }).then(resolver);
      }, 'image/jpeg', 0.85);
    });
  }

  function buscarRegistro(id) {
    return estado.resultados.find(function (r) { return r.id === id; }) || null;
  }

  /** Convierte el JPEG guardado de nuevo en un lienzo para dibujar encima. */
  function canvasDeBlob(blob) {
    return createImageBitmap(blob).then(function (bmp) {
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      c.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close();
      return c;
    });
  }

  /**
   * abrirHojaGuardada — Reabre una hoja ya guardada en la tarjeta de
   * revisión. Al guardar, se actualiza ese mismo registro (no se duplica).
   */
  function abrirHojaGuardada(id) {
    if (estado.procesando) { avisar('Espera a que termine de calificar.'); return Promise.resolve(); }
    const reg = buscarRegistro(id);
    return ALMACEN.leer(id).then(function (hoja) {
      if (!hoja || !reg) { avisar('La foto de esta hoja ya no está guardada.'); return undefined; }
      return canvasDeBlob(hoja.imagen).then(function (canvas) {
        const correcciones = Object.assign({}, hoja.correcciones);
        estado.escaneoActual = {
          respuestas: hoja.respuestas, posiciones: hoja.posiciones, warpedCanvas: canvas,
          calificacion: calificar(hoja.respuestas, correcciones), archivo: hoja.archivo,
          correcciones: correcciones, registroId: id, calidad: hoja.calidad, formato: hoja.formato
        };
        irAVista('escanear');
        mensajeEscaneo('');
        mostrarResultado(reg.nombre === '(sin nombre)' ? '' : reg.nombre, reg.codigo);
      });
    });
  }

  /** Opciones de detección según la configuración actual. */
  function opcionesOMR() {
    return Object.assign({
      numPreguntas: estado.config.numPreguntas, formato: estado.config.formato, bloques: estado.config.bloques
    }, limites());
  }

  /* ---- Barra de progreso del lote ---- */

  function prepararProgreso(archivos) {
    const lista = $('listaLote');
    lista.innerHTML = '';
    archivos.forEach(function (f, i) {
      const li = el('li', 'lote-item');
      li.id = 'lote-' + i;
      li.appendChild(el('span', 'lote-archivo', f.name));
      li.appendChild(el('span', 'lote-estado', 'en cola'));
      lista.appendChild(li);
    });
    $('progreso').classList.remove('oculto');
  }

  function actualizarProgreso(hechas, total, archivoActual) {
    $('barraRelleno').style.width = Math.round(hechas / total * 100) + '%';
    $('progresoTexto').textContent = hechas >= total
      ? 'Listo: ' + total + ' de ' + total + '.'
      : 'Calificando ' + (hechas + 1) + ' de ' + total + '…';
    if (archivoActual) marcarFilaLote(hechas, 'trabajando', 'leyendo…');
  }

  function marcarFilaLote(i, tipo, texto, detalle, id) {
    const li = $('lote-' + i);
    if (!li) return;
    li.className = 'lote-item lote-' + tipo;
    li.querySelector('.lote-estado').textContent = texto;
    if (detalle) li.appendChild(el('small', 'lote-detalle', detalle));
    if (id) {
      const b = boton('Ver', 'btn-suave btn-mini', function () { abrirHojaGuardada(id); });
      li.insertBefore(b, li.children[2] || null);
    }
    // La lista sigue sola a la hoja que se está leyendo.
    if (tipo === 'trabajando') $('listaLote').scrollTop = li.offsetTop - $('listaLote').offsetTop - 80;
  }

  /* ---- Revisión rápida (rapida.js) ---- */

  /** Preguntas pendientes de los registros dados: 'n' = nulas, 'v' = por verificar. */
  function pendientesDe(regs, tipo) {
    const lista = [];
    regs.forEach(function (r) {
      if (!r.pendientes || !ALMACEN.tiene(r.id)) return;
      r.pendientes[tipo].forEach(function (q) { lista.push({ id: r.id, numero: q }); });
    });
    return lista;
  }

  function registrosDelLote() { return estado.ultimosIds.map(buscarRegistro).filter(Boolean); }

  /** Botones que aparecen al terminar un lote. */
  function renderBloqueRevision() {
    const regs = registrosDelLote();
    $('bloqueRevision').classList.toggle('oculto', !regs.length);
    pintarBotonesRapida($('btnRapidaNulas'), $('btnRapidaVerificar'), regs);
  }

  function pintarBotonesRapida(bNulas, bVerificar, regs) {
    const n = pendientesDe(regs, 'n').length, v = pendientesDe(regs, 'v').length;
    bNulas.classList.toggle('oculto', !n);
    bVerificar.classList.toggle('oculto', !v);
    bNulas.textContent = 'Revisar ' + plural(n, 'nula', 'nulas');
    bVerificar.textContent = 'Comprobar ' + plural(v, 'lectura dudosa', 'lecturas dudosas');
  }

  function revisionRapida(regs, tipo) {
    const items = pendientesDe(regs, tipo);
    if (!items.length) return;
    let abierta = null;    // hoja que se está mostrando
    RAPIDA.abrir({
      items: items,
      umbral: estado.config.umbral,
      cargar: function (id) {
        return ALMACEN.leer(id).then(function (hoja) {
          return canvasDeBlob(hoja.imagen).then(function (canvas) {
            abierta = hoja;
            return { nombre: buscarRegistro(id).nombre, canvas: canvas, respuestas: hoja.respuestas, posiciones: hoja.posiciones };
          });
        });
      },
      decidir: function (id, numero, valor) {
        abierta.correcciones[numero] = valor;
        const reg = buscarRegistro(id);
        volcarEnRegistro(reg, reg.nombre, reg.codigo, calificar(abierta.respuestas, abierta.correcciones));
        guardarExamen();
        return ALMACEN.guardar(abierta);
      },
      alCerrar: function (n) {
        renderResultados();
        renderBloqueRevision();
        if (n) avisar(plural(n, 'pregunta revisada', 'preguntas revisadas') + '. Los puntajes ya están al día.');
      }
    });
  }

  /* ---- Cámara guiada (camara.js) ---- */

  function abrirCamaraGuiada() {
    if (!listoODetener()) return;
    if (!estado.cvListo) { avisar('OpenCV todavía está cargando. Espera al aviso verde.'); return; }
    let guardadas = 0;
    CAMARA.abrir({
      pista: estado.config.formato === 'externa' ? 'Que se vea todo el marco de color' : 'Que se vean los 4 cuadrados negros',
      buscar: function (canvas) { return OMR.buscar(canvas, estado.config.formato); },
      leer: function (canvas) {
        return OMR.procesar(canvas, opcionesOMR()).then(function (s) {
          if (s.ok) tomarEscaneo(s, 'cámara ' + new Date().toLocaleTimeString());
          return s;
        });
      },
      mostrar: function () {
        const c = estado.escaneoActual.calificacion;
        $('camPuntaje').textContent = c.obtenido + ' / ' + c.maximo;
        $('camResumen').textContent = plural(c.correctas, 'correcta', 'correctas') + ' · ' + plural(c.nulas, 'nula', 'nulas') +
          ' · ' + c.blancos + ' en blanco';
        pintarCalidad($('camCalidad'), estado.escaneoActual.calidad);
        persona.camara.preparar();
      },
      guardar: function () {
        const nombre = persona.camara.leer();
        if (!nombre) return false;
        return guardarNueva(nombre, '').then(function (guardado) {
          if (guardado) { guardadas++; avisar('Resultado de ' + guardado + ' guardado. Pon la hoja siguiente.', { ms: 2500 }); }
          return !!guardado;
        });
      },
      detalle: function () {
        irAVista('escanear');
        mensajeEscaneo('');
        estado.escaneoActual.sinNombre = true;
        persona.dialogo.preparar();
        persona.dialogo.copiarDe(persona.camara);   // lo que ya se hubiera escrito
        mostrarResultado('', '');
      },
      alCerrar: function () {
        if (guardadas) { renderResultados(); renderBloqueRevision(); }
      }
    }).catch(function (e) {
      const negado = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      preguntar(negado ? 'Falta el permiso de la cámara' : 'No se pudo abrir la cámara',
        negado ? 'Permite el uso de la cámara en los ajustes del navegador para este sitio. Mientras tanto puedes usar «Tomar una foto».'
          : 'Usa «Tomar una foto» o «Elegir fotos». (' + (e && e.message || e) + ')',
        [['Entendido', true, 'btn-primario']]);
    });
  }

  /* ===================================================================
     CALIFICACIÓN
     =================================================================== */

  /**
   * calificar — Aplica la clave y los rangos de puntaje a lo detectado.
   *
   *   - Solo suma puntos si la respuesta detectada coincide con la clave.
   *   - En blanco y nula valen 0, pero se distinguen entre sí y de un error.
   *   - `pendiente` dice qué falta que mire el docente:
   *       'nula'      la app la anuló; mientras no decida, vale 0.
   *       'verificar' la app la leyó, pero por poco. Cuenta como se leyó.
   */
  function calificar(respuestas, correcciones) {
    correcciones = correcciones || {};

    const detalle = respuestas.map(function (auto) {
      const corr = correcciones[auto.numero] || null;
      const r = aplicarCorreccion(auto, corr);
      const correcta = estado.config.clave[r.numero - 1];
      const vale = puntosDePregunta(r.numero);
      const acerto = r.estado === 'ok' && r.indice === correcta;
      const autoNula = auto.estado === 'dudosa' || auto.estado === 'anulada';

      return {
        numero: r.numero,
        detectada: r.indice >= 0 ? LETRAS[r.indice] : null,
        correcta: correcta !== null && correcta !== undefined ? LETRAS[correcta] : null,
        indiceDetectada: r.indice,
        indiceCorrecta: correcta,
        estado: r.estado,          // 'ok' | 'blanco' | 'dudosa' | 'anulada'
        manual: !!corr,
        correccion: corr,
        cambiada: !!corr && corr !== RAPIDA.valorDe(auto),   // el docente contradijo a la app
        pendiente: corr ? null : (autoNula ? 'nula' : (auto.confianza === 'baja' ? 'verificar' : null)),
        acerto: acerto,
        puntos: acerto ? vale : 0,
        vale: vale,
        candidatos: r.candidatos || [],
        ratios: r.ratios
      };
    });

    const cuantas = function (f) { return detalle.filter(f).length; };
    const numeros = function (t) {
      return detalle.filter(function (d) { return d.pendiente === t; }).map(function (d) { return d.numero; });
    };
    const obtenido = redondear(detalle.reduce(function (s, d) { return s + d.puntos; }, 0));
    const maximo = validarRangos().maximo;
    const dobles = cuantas(function (d) { return d.estado === 'anulada'; });
    const dudosas = cuantas(function (d) { return d.estado === 'dudosa'; });

    return {
      detalle: detalle,
      obtenido: obtenido,
      maximo: maximo,
      porcentaje: maximo > 0 ? redondear(obtenido / maximo * 100) : 0,
      correctas: cuantas(function (d) { return d.acerto; }),
      incorrectas: cuantas(function (d) { return d.estado === 'ok' && !d.acerto; }),
      blancos: cuantas(function (d) { return d.estado === 'blanco'; }),
      anuladas: dobles,      // por doble marca
      dudosas: dudosas,      // por marca poco clara
      nulas: dobles + dudosas,
      corregidas: cuantas(function (d) { return d.cambiada; }),
      pendientes: { n: numeros('nula'), v: numeros('verificar') }
    };
  }

  /**
   * aplicarCorreccion — La decisión del docente manda sobre la de la app.
   *   'A'..'E' -> esa letra cuenta como respuesta clara.
   *   'blanco' -> como si no hubiera marcado nada.
   *   'nula'   -> anulada (vale 0). Si la app ya la tenía como nula, se
   *               conserva su motivo; si no, queda como doble marca.
   */
  function aplicarCorreccion(r, c) {
    if (!c) return r;
    const out = Object.assign({}, r);
    if (c === 'blanco') {
      out.indice = -1;
      out.estado = 'blanco';
    } else if (c === 'nula') {
      if (r.estado !== 'anulada' && r.estado !== 'dudosa') {
        out.estado = 'anulada';
        out.candidatos = r.indice >= 0 ? [r.indice] : [];
      }
      out.indice = -1;
    } else {
      out.indice = LETRAS.indexOf(c);
      out.estado = 'ok';
    }
    return out;
  }

  /* ===================================================================
     RENDER: RESULTADO DE UNA HOJA
     =================================================================== */

  function mostrarResultado(nombreSugerido, codigo) {
    // Proponemos el nombre del archivo; el docente lo corrige leyendo el recorte.
    $('inNombre').value = nombreSugerido || '';
    $('inCodigo').value = codigo || '';
    $('inNombre').readOnly = !!estado.escaneoActual.sinNombre;
    $('inNombre').placeholder = $('inNombre').readOnly ? 'Toca aquí para escribir el nombre' : 'Nombre del estudiante';
    $('inNombre').setCustomValidity('');

    dibujarRecorteCabecera();
    renderBotonesRevision();
    pintarCalidad($('calidadFoto'), estado.escaneoActual.calidad, true);
    refrescarResultado(true);

    $('tarjetaResultado').classList.remove('oculto');
    $('tarjetaResultado').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /** Sube el número poco a poco hasta su valor (respeta "reducir movimiento"). */
  function animarNumero(nodo, hasta) {
    cancelAnimationFrame(nodo._anim);
    const desde = parseFloat(nodo.textContent) || 0;
    if (desde === hasta || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      nodo.textContent = hasta;
      return;
    }
    const t0 = performance.now();
    const paso = function (t) {
      const k = Math.min(1, (t - t0) / 450), e = 1 - Math.pow(1 - k, 3);
      nodo.textContent = k < 1 ? redondear(desde + (hasta - desde) * e) : hasta;
      if (k < 1) nodo._anim = requestAnimationFrame(paso);
    };
    nodo._anim = requestAnimationFrame(paso);
  }

  /** Repinta todo lo que depende de la calificación (tras una corrección). */
  function refrescarResultado(nueva) {
    const c = estado.escaneoActual.calificacion;
    if (nueva) $('resPuntaje').textContent = '0';
    animarNumero($('resPuntaje'), c.obtenido);
    $('resMaximo').textContent = c.maximo;
    $('resPorcentaje').textContent = c.porcentaje + '%';
    $('resCorrectas').textContent = c.correctas + '/' + c.detalle.length;
    $('resNulas').textContent = c.nulas;
    $('resBlancos').textContent = c.blancos;

    dibujarOverlay();
    renderPanelRevision();
    renderDetalle();
  }

  const TEXTO_CALIDAD = { buena: 'Foto buena', regular: 'Foto regular', mala: 'Foto mala' };

  /** Semáforo de la foto, con lo que conviene corregir. */
  function pintarCalidad(caja, q, conBoton) {
    caja.innerHTML = '';
    caja.classList.toggle('oculto', !q);
    if (!q) return;
    caja.className = 'calidad calidad-' + q.nivel;
    caja.appendChild(el('b', '', TEXTO_CALIDAD[q.nivel]));
    caja.appendChild(el('span', '', q.nivel === 'buena'
      ? 'Se lee con claridad.'
      : (q.nivel === 'mala' ? 'Repítela antes de confiar en la nota. ' : '') + q.consejos.join(' ')));
    if (conBoton && q.nivel === 'mala' && !estado.escaneoActual.registroId) {
      caja.appendChild(boton('Repetir foto', 'btn-suave', function () {
        descartarHoja();
        $(matchMedia('(pointer: coarse)').matches ? 'btnCamara' : 'btnElegir').click();
      }));
    }
  }

  /**
   * corregir — El docente fija (o quita, con valor null) la respuesta de
   * una pregunta. Se recalcula el puntaje al momento.
   */
  function corregir(numero, valor) {
    const e = estado.escaneoActual;
    if (!e) return;
    if (valor) e.correcciones[numero] = valor;
    else delete e.correcciones[numero];
    e.calificacion = calificar(e.respuestas, e.correcciones);
    refrescarResultado();
  }

  /** Los botones cambian de sentido al re-revisar una hoja ya guardada. */
  function renderBotonesRevision() {
    const e = estado.escaneoActual;
    const guardada = !!e.registroId;
    $('btnGuardarResultado').textContent = guardada ? 'Guardar cambios' : 'Guardar resultado';
    $('btnDescartar').textContent = guardada ? 'Cerrar sin cambios' : 'Descartar esta hoja';
    $('avisoModoRevision').classList.toggle('oculto', !guardada);
    $('avisoModoRevision').textContent = guardada
      ? 'Estás revisando una hoja ya guardada: los cambios actualizan su fila en Resultados (foto: ' + e.archivo + ').' : '';
  }

  /**
   * renderPanelRevision — Una ficha por cada pregunta que el docente debería
   * mirar (y por las que ya tocó), con la fila AMPLIADA de la foto y botones
   * para decidir. Es mucho más rápido que buscar la fila en la hoja completa.
   */
  function renderPanelRevision() {
    const panel = $('panelRevision');
    const e = estado.escaneoActual;
    panel.innerHTML = '';

    const auto = function (d) { return e.respuestas[d.numero - 1]; };
    const esNula = function (d) { return auto(d).estado === 'dudosa' || auto(d).estado === 'anulada'; };
    const nulas = e.calificacion.detalle.filter(esNula);
    const otras = e.calificacion.detalle.filter(function (d) {
      return !esNula(d) && (auto(d).confianza === 'baja' || d.manual);
    });

    if (!nulas.length && !otras.length) {
      panel.appendChild(el('p', 'panel-vacio', '✓ La app leyó todas las preguntas con claridad. No hay nada pendiente.'));
      return;
    }

    const grupo = function (lista, titulo, listo, extra) {
      if (!lista.length) return;
      const faltan = lista.filter(function (d) { return d.pendiente; }).length;
      const cab = el('div', 'panel-resumen' + (faltan ? '' : ' panel-listo'));
      cab.appendChild(el('span', '', faltan ? titulo(faltan) : '✓ ' + listo));
      if (faltan && extra) cab.appendChild(extra);
      panel.appendChild(cab);
      const grid = el('div', 'revision-grid');
      lista.forEach(function (d) { grid.appendChild(fichaRevision(d)); });
      panel.appendChild(grid);
    };

    grupo(nulas, function (n) {
      return plural(n, 'pregunta anulada. Mientras no decidas, vale', 'preguntas anuladas. Mientras no decidas, valen') + ' 0 puntos.';
    }, 'Nulas revisadas.');
    grupo(otras, function (n) {
      return plural(n, 'lectura dudosa', 'lecturas dudosas') + '. La app las leyó, pero conviene comprobarlas.';
    }, 'Lecturas comprobadas.', boton('Todas están bien', 'btn-suave btn-mini', function () {
      otras.forEach(function (d) { if (d.pendiente) e.correcciones[d.numero] = RAPIDA.valorDe(auto(d)); });
      e.calificacion = calificar(e.respuestas, e.correcciones);
      refrescarResultado();
    }));
  }

  function fichaRevision(d) {
    const e = estado.escaneoActual;
    const pos = e.posiciones[d.numero - 1];
    const auto = e.respuestas[d.numero - 1];
    const propia = RAPIDA.valorDe(auto);

    const ficha = el('div', 'rev-item' + (d.manual ? ' rev-decidida' : (d.pendiente === 'verificar' ? ' rev-verificar' : '')));
    const titulo = el('div', 'rev-titulo');
    titulo.appendChild(el('b', '', 'Pregunta ' + d.numero));
    // Siempre lo que leyó la app, aunque el docente ya lo haya corregido.
    titulo.appendChild(el('span', '', ' · leyó: ' + RAPIDA.lectura(auto)));
    ficha.appendChild(titulo);

    if (pos && pos.burbujas && pos.burbujas.length) {
      ficha.appendChild(RAPIDA.recorte(e.warpedCanvas, pos.burbujas, auto.ratios, estado.config.umbral));
    }

    const botones = el('div', 'rev-botones');
    LETRAS.concat(['blanco', 'nula']).forEach(function (op) {
      const nombre = op === 'blanco' ? 'En blanco' : (op === 'nula' ? 'Nula' : op);
      const b = el('button', 'rev-btn' + (op.length > 1 ? ' rev-btn-texto' : '') +
        (d.correccion === op ? ' activa' : '') + (!d.manual && op === propia ? ' sugerida' : ''), nombre);
      b.type = 'button';
      b.title = d.correccion === op ? 'Quitar mi decisión' : 'Contar como ' + nombre;
      b.addEventListener('click', function () { corregir(d.numero, d.correccion === op ? null : op); });
      botones.appendChild(b);
    });
    ficha.appendChild(botones);

    let pie;
    if (!d.manual) {
      pie = d.pendiente === 'nula' ? 'Sin decidir: cuenta como nula.' : 'Cuenta como se leyó. Tócala para confirmarla.';
    } else {
      pie = 'Tu decisión: ' + (d.estado === 'ok'
        ? d.detectada + (d.acerto ? ' — correcta, +' + d.vale : ' — incorrecta')
        : (d.estado === 'blanco' ? 'en blanco' : 'nula'));
      if (d.correcta) pie += '  (clave: ' + d.correcta + ')';
    }
    ficha.appendChild(el('div', 'rev-pie', pie));
    return ficha;
  }

  /**
   * dibujarRecorteCabecera — Recorta la franja "Nombre / Código" de la
   * hoja enderezada. No hacemos OCR: mostramos la letra del estudiante
   * junto a los campos para que el docente la transcriba de un vistazo.
   */
  function dibujarRecorteCabecera() {
    const wrap = $('recorteWrap');

    // En una hoja externa el nombre suele ir FUERA del marco, así que no hay
    // una franja fiable que recortar: ocultamos el recorte en vez de mostrar
    // un trozo de grilla que no ayuda a nadie.
    if (estado.escaneoActual.formato !== 'plantilla') {
      wrap.classList.add('oculto');
      return;
    }
    wrap.classList.remove('oculto');

    const C = GEO.CABECERA;
    const ancho = C.x1 - C.x0;
    const alto = C.y1 - C.y0;

    const canvas = $('canvasCabecera');
    canvas.width = ancho;
    canvas.height = alto;
    canvas.getContext('2d').drawImage(
      estado.escaneoActual.warpedCanvas,
      C.x0, C.y0, ancho, alto,
      0, 0, ancho, alto
    );
  }

  /**
   * dibujarOverlay — Pinta la hoja enderezada y encima el diagnóstico:
   *   verde        -> marcada y correcta
   *   rojo         -> marcada pero incorrecta
   *   amarillo     -> en blanco o anulada (fila resaltada)
   *   verde punteado -> dónde estaba la respuesta correcta
   */
  function dibujarOverlay() {
    // El tamaño lo manda la hoja enderezada, que cambia según el formato.
    const canvas = $('canvasOverlay');
    canvas.width = estado.escaneoActual.warpedCanvas.width;
    canvas.height = estado.escaneoActual.warpedCanvas.height;

    const ctx = canvas.getContext('2d');
    ctx.drawImage(estado.escaneoActual.warpedCanvas, 0, 0);

    // Las posiciones vienen del detector: en la plantilla propia salen de la
    // geometría conocida, y en una hoja externa de lo que se detectó en la
    // foto. Así este dibujo sirve igual para los dos formatos.
    const posiciones = estado.escaneoActual.posiciones;
    const detalle = estado.escaneoActual.calificacion.detalle;

    posiciones.forEach(function (p, i) {
      const d = detalle[i];
      if (!d || !p.burbujas || !p.burbujas.length) return;

      const ultima = p.burbujas[p.burbujas.length - 1];
      const radio = p.burbujas[0].r;
      const alto = radio * 2.6;

      // Franja amarilla sobre toda la fila cuando hay que revisarla.
      if (d.estado !== 'ok') {
        const x0 = p.burbujas[0].x - radio - 30;
        const x1 = ultima.x + radio + 6;
        ctx.fillStyle = 'rgba(234, 179, 8, 0.22)';
        ctx.fillRect(x0, p.burbujas[0].y - alto / 2, x1 - x0, alto);
      }

      // ORDEN DE DIBUJO (importante): primero el anillo EXTERIOR verde de
      // "aquí estaba la respuesta correcta", y encima el círculo del estado.
      // Si se hiciera al revés, el verde taparía al amarillo cuando ambos
      // caen en la misma burbuja (marca dudosa sobre la opción correcta) y
      // la pregunta parecería acertada.
      if (!d.acerto && d.indiceCorrecta !== null && d.indiceCorrecta >= 0) {
        circulo(ctx, p.burbujas[d.indiceCorrecta], '#16a34a', 2.5, true, 8);
      }

      // Burbuja marcada por el estudiante.
      if (d.indiceDetectada >= 0) {
        circulo(ctx, p.burbujas[d.indiceDetectada], d.acerto ? '#16a34a' : '#dc2626', 3.5, false, 3);
      }

      // Las burbujas en conflicto de una pregunta anulada por doble marca.
      if (d.estado === 'anulada') {
        d.candidatos.forEach(function (idx) {
          circulo(ctx, p.burbujas[idx], '#eab308', 3.5, false, 3);
        });
      }

      // La marca floja que no llegó al umbral: punteada, para distinguirla
      // de una doble marca de un vistazo.
      if (d.estado === 'dudosa') {
        circulo(ctx, p.burbujas[d.candidatos[0]], '#eab308', 3, true, 3);
      }

      // Punto azul a la derecha de la fila: "esto lo cambiaste tú".
      if (d.cambiada) {
        ctx.beginPath();
        ctx.fillStyle = '#2563eb';
        ctx.arc(ultima.x + radio + 12, ultima.y, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }

  /**
   * burbujaEn — ¿Qué burbuja hay bajo el clic? Traduce las coordenadas
   * de pantalla a las del lienzo (que se muestra escalado).
   */
  function burbujaEn(ev) {
    const canvas = $('canvasOverlay');
    const rect = canvas.getBoundingClientRect();
    const x = (ev.clientX - rect.left) * canvas.width / rect.width;
    const y = (ev.clientY - rect.top) * canvas.height / rect.height;

    let mejor = null;
    let mejorD = Infinity;
    estado.escaneoActual.posiciones.forEach(function (p, i) {
      (p.burbujas || []).forEach(function (b, j) {
        const dist = Math.hypot(b.x - x, b.y - y);
        if (dist < b.r * 1.5 && dist < mejorD) {
          mejorD = dist;
          mejor = { numero: i + 1, indice: j };
        }
      });
    });
    return mejor;
  }

  /** Clic en una burbuja: fija esa letra; otro clic devuelve el control a la app. */
  function onClicOverlay(ev) {
    if (!estado.escaneoActual) return;
    const hit = burbujaEn(ev);
    if (!hit) return;
    const letra = LETRAS[hit.indice];
    const actual = estado.escaneoActual.correcciones[hit.numero];
    corregir(hit.numero, actual === letra ? null : letra);
  }

  /**
   * circulo — Dibuja un aro sobre una burbuja.
   * @param {number} separacion - cuánto se aleja del borde de la burbuja.
   *        Permite anillos concéntricos que no se tapan entre sí.
   */
  function circulo(ctx, burbuja, color, grosor, punteado, separacion) {
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash(punteado ? [4, 3] : []);
    ctx.strokeStyle = color;
    ctx.lineWidth = grosor;
    ctx.arc(burbuja.x, burbuja.y, burbuja.r + (separacion || 3), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  const TEXTO_ESTADO = {
    ok: 'Marcada',
    blanco: 'En blanco',
    dudosa: 'NULA · marca poco clara',
    anulada: 'NULA · doble marca'
  };

  /** Tabla pregunta por pregunta del escaneo actual. */
  function renderDetalle() {
    const tbody = $('tbodyDetalle');
    tbody.innerHTML = '';

    estado.escaneoActual.calificacion.detalle.forEach(function (d) {
      const tr = document.createElement('tr');
      tr.className = d.estado !== 'ok' || d.pendiente ? 'fila-revisar' : (d.acerto ? 'fila-ok' : 'fila-mal');

      let detectada = d.detectada || '—';
      if (d.estado === 'anulada') {
        detectada = d.candidatos.map(function (i) { return LETRAS[i]; }).join(' + ');
      } else if (d.estado === 'dudosa') {
        // Mostramos qué burbuja tenía tinta y cuánta, para poder juzgarla.
        const i = d.candidatos[0];
        detectada = '(' + LETRAS[i] + ' al ' + Math.round(d.ratios[i] * 100) + '%)';
      }

      let etiquetaEstado;
      if (d.estado === 'ok') etiquetaEstado = d.acerto ? 'Correcta' : 'Incorrecta';
      else if (d.manual && d.estado === 'anulada') etiquetaEstado = 'NULA';
      else etiquetaEstado = TEXTO_ESTADO[d.estado];
      if (d.pendiente === 'verificar') etiquetaEstado += ' · por comprobar';
      if (d.manual) {
        if (d.cambiada) etiquetaEstado += ' ✎';
        if (d.estado === 'anulada' && !d.candidatos.length) detectada = '—';
      }

      [
        String(d.numero),
        detectada,
        d.correcta || '—',
        etiquetaEstado,
        d.puntos + ' / ' + d.vale
      ].forEach(function (txt, i) {
        const td = document.createElement('td');
        td.textContent = txt;
        if (i === 3) td.className = 'est';
        tr.appendChild(td);
      });

      tr.appendChild(celdaCorregir(d));
      tbody.appendChild(tr);
    });
  }

  /** Desplegable para forzar la respuesta de una pregunta. */
  function celdaCorregir(d) {
    const td = document.createElement('td');
    const sel = document.createElement('select');
    sel.className = 'sel-corregir' + (d.manual ? ' sel-manual' : '');
    [['', 'Automático'], ['A', 'A'], ['B', 'B'], ['C', 'C'], ['D', 'D'], ['E', 'E'],
     ['blanco', 'En blanco'], ['nula', 'Nula']].forEach(function (o) {
      const op = document.createElement('option');
      op.value = o[0];
      op.textContent = o[1];
      sel.appendChild(op);
    });
    sel.value = d.correccion || '';
    sel.addEventListener('change', function () { corregir(d.numero, sel.value || null); });
    td.appendChild(sel);
    return td;
  }

  /* ===================================================================
     GUARDAR
     =================================================================== */

  /**
   * guardarRegistro — Añade una fila a los resultados, o reemplaza `previo`.
   * Lo usan los tres caminos: una foto, el lote y la cámara guiada.
   */
  function guardarRegistro(nombre, codigo, c, previo, archivo, calidad) {
    const reg = previo || { id: nuevoId() };
    reg.fecha = new Date().toISOString();
    reg.archivo = archivo;
    reg.calidad = calidad ? { nivel: calidad.nivel, consejos: calidad.consejos } : null;
    volcarEnRegistro(reg, nombre, codigo || (previo && previo.codigo), c);
    if (!previo) estado.resultados.push(reg);
    if (!estado.calificadoCon) estado.calificadoCon = copia(estado.config);
    guardarExamen();
    $('contResultados').textContent = estado.resultados.length;
    return reg;
  }

  /** Copia nombre, código y calificación a un registro (nuevo o existente). */
  function volcarEnRegistro(reg, nombre, codigo, c) {
    reg.nombre = (nombre || '').trim() || '(sin nombre)';
    reg.codigo = (codigo || '').trim();
    reg.numPreguntas = c.detalle.length;
    // Una letra por pregunta:
    //   '-' = en blanco   'X' = nula por doble marca   '?' = nula por marca poco clara
    reg.respuestas = c.detalle.map(function (d) {
      return d.estado === 'ok' ? d.detectada : { blanco: '-', anulada: 'X', dudosa: '?' }[d.estado];
    });
    reg.puntaje = c.obtenido;
    ['maximo', 'porcentaje', 'correctas', 'incorrectas', 'blancos', 'anuladas', 'dudosas', 'corregidas', 'pendientes']
      .forEach(function (k) { reg[k] = c[k]; });
  }

  const persona = { camara: null, dialogo: null };   // casillas de la cámara guiada y de la ventana

  /**
   * camposPersona — Las casillas de "¿De quién es este resultado?".
   * Obligatorios: primer nombre y los dos apellidos. Si el examen tiene lista
   * de estudiantes, también se puede elegir de ahí en vez de escribir.
   */
  function camposPersona(caja) {
    const elegir = document.createElement('select');
    const etqLista = el('label', 'persona-lista');
    etqLista.appendChild(el('span', '', 'Elegir de la lista'));
    etqLista.appendChild(elegir);
    caja.appendChild(etqLista);

    const campos = [['Primer nombre', true], ['Segundo nombre', false], ['Primer apellido', true], ['Segundo apellido', true]].map(function (c) {
      const etq = el('label'), inp = document.createElement('input');
      if (!c[1]) inp.placeholder = 'Opcional';
      inp.type = 'text';
      inp.autocomplete = 'off';
      inp.setAttribute('autocapitalize', 'words');
      inp.addEventListener('input', function () { inp.setCustomValidity(''); });
      etq.appendChild(el('span', '', c[0]));
      etq.appendChild(inp);
      caja.appendChild(etq);
      return { inp: inp, falta: c[1] ? 'Falta el ' + c[0].toLowerCase() + '.' : null };
    });
    const alElegir = function () { caja.classList.toggle('de-lista', elegir.value !== ''); };
    elegir.addEventListener('change', alElegir);

    return {
      /** Deja las casillas vacías y pone en la lista a quienes aún no tienen resultado. */
      preparar: function () {
        campos.forEach(function (c) { c.inp.value = ''; c.inp.setCustomValidity(''); });
        const faltan = alumnosFaltan();
        elegir.innerHTML = '';
        elegir.appendChild(new Option('Escribir el nombre', ''));
        faltan.forEach(function (a) { elegir.appendChild(new Option(a.nombre, a.nombre)); });
        etqLista.classList.toggle('oculto', !faltan.length);
        alElegir();
      },
      /** Nombre completo, o null (y señala la casilla) si falta algo obligatorio. */
      leer: function () {
        if (elegir.value) return elegir.value;
        const mal = campos.find(function (c) { return c.falta && !c.inp.value.trim(); });
        if (mal) {
          mal.inp.setCustomValidity(mal.falta);
          mal.inp.reportValidity();
          return null;
        }
        return campos.map(function (c) { return c.inp.value.trim().replace(/\s+/g, ' '); }).filter(Boolean).join(' ');
      },
      copiarDe: function (otro) {
        elegir.value = otro.elegido();
        alElegir();
        otro.textos().forEach(function (t, k) { campos[k].inp.value = t; });
      },
      elegido: function () { return elegir.value; },
      textos: function () { return campos.map(function (c) { return c.inp.value; }); }
    };
  }

  /** "27 / 100 · 22 correctas · 1 nula · 0 en blanco" */
  function resumenNota(c) {
    return c.obtenido + ' / ' + c.maximo + ' · ' + plural(c.correctas, 'correcta', 'correctas') + ' · ' +
      plural(c.nulas, 'nula', 'nulas') + ' · ' + c.blancos + ' en blanco';
  }

  /** Tras tomar una foto: pregunta de quién es y guarda con ese nombre. */
  function preguntarDeQuien() {
    $('nombreNota').textContent = resumenNota(estado.escaneoActual.calificacion);
    $('dlgNombre').showModal();
  }

  /**
   * ¿El archivo se llama como lo nombra un teléfono (IMG_2041, WhatsApp
   * Image…, 20261103_101500)? Entonces no dice de quién es la hoja.
   */
  function nombreDeTelefono(archivo) {
    const n = nombreSinExtension(archivo);
    return !/[a-záéíóúñü]{3}/i.test(n.replace(/\b(img|dsc|dcim|pxl|mvimg|image|imagen|photo|foto|whatsapp|screenshot|captura|scan|escaneo|camera|wa)\d*\b/gi, ' ')
      .replace(/\b(at|de|del|am|pm|jpe?g)\b/gi, ' '));
  }

  /** Guarda la hoja recién leída. Promesa: el nombre, o false si el docente canceló. */
  function guardarNueva(nombre, codigo) {
    const e = estado.escaneoActual;
    if (!e) return Promise.resolve(false);
    const persona = alumnoPara(nombre) || { nombre: nombre, codigo: '' };
    return preguntarRepetidos([persona]).then(function (modo) {
      if (!modo) return false;
      const previo = modo === 'reemplazar' ? registroConNombre(persona.nombre) : null;
      const reg = guardarRegistro(persona.nombre, codigo || persona.codigo, e.calificacion, previo, e.archivo, e.calidad);
      if (estado.ultimosIds.indexOf(reg.id) < 0) estado.ultimosIds.push(reg.id);
      estado.escaneoActual = null;
      $('tarjetaResultado').classList.add('oculto');
      renderAlumnos();
      return conservarHoja(reg.id, e, e.archivo, e.correcciones).then(function () {
        renderResultados();
        return reg.nombre;
      });
    });
  }

  /** Botón "Guardar" de la tarjeta: hoja nueva, o cambios en una ya guardada. */
  function guardarResultadoActual() {
    const e = estado.escaneoActual;
    if (!e) return;

    if (e.registroId) {
      const reg = buscarRegistro(e.registroId);
      if (reg) volcarEnRegistro(reg, $('inNombre').value, $('inCodigo').value, e.calificacion);
      guardarExamen();
      ALMACEN.leer(e.registroId).then(function (hoja) {
        if (!hoja) return undefined;
        hoja.correcciones = Object.assign({}, e.correcciones);
        return ALMACEN.guardar(hoja);
      }).catch(function (x) { avisar('No se guardaron las correcciones de la foto: ' + x.message, { tipo: 'error' }); });
      cerrarHoja();
      renderResultados();
      irAVista('resultados');
      avisar('Cambios guardados.');
      return;
    }

    if (!$('inNombre').value.trim()) {
      if (e.sinNombre) { preguntarDeQuien(); return; }
      $('inNombre').setCustomValidity('Escribe de quién es este resultado.');
      $('inNombre').reportValidity();
      return;
    }
    guardarNueva($('inNombre').value, $('inCodigo').value).then(function (guardado) {
      if (!guardado) return;
      if (!estado.escaneoActual) cerrarHoja();   // salvo que ya haya otra foto leída
      avisar('Resultado de ' + guardado + ' guardado. Ya puedes seguir con la siguiente foto.');
    });
  }

  function cerrarHoja() {
    estado.escaneoActual = null;
    $('tarjetaResultado').classList.add('oculto');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function descartarHoja() {
    if (!estado.escaneoActual) return;
    const guardada = estado.escaneoActual.registroId;
    cerrarHoja();
    if (guardada) irAVista('resultados');
  }

  /* ===================================================================
     RESULTADOS
     =================================================================== */

  /** El examen abierto, en el formato que espera informe.js. */
  function examenActual() {
    return {
      nombre: estado.examen.nombre, institucion: estado.examen.institucion, fecha: estado.examen.fecha,
      config: estado.config, resultados: estado.resultados
    };
  }

  function renderResultados() {
    const n = estado.resultados.length;
    $('contResultados').textContent = n;
    $('sinResultados').classList.toggle('oculto', n > 0);
    $('conResultados').classList.toggle('oculto', n === 0);
    renderAlumnos();
    if (!n) return;

    const s = INFORME.resumen(estado.resultados);
    $('resumenN').textContent = s.n;
    $('resumenProm').textContent = s.promedio;
    $('resumenAlto').textContent = s.alto;
    $('resumenBajo').textContent = s.bajo;

    renderAvisosResultados();
    renderTabla();
    if (estado.panel === 'cursos') renderCursos();
    if (estado.panel === 'preguntas') renderPreguntas();
  }

  /** Lo que conviene mirar antes de dar por buenas las notas. */
  function renderAvisosResultados() {
    const caja = $('avisosResultados');
    caja.innerHTML = '';
    const poner = function (tipo, texto, botones) {
      const d = el('div', 'alerta alerta-' + tipo + ' alerta-accion');
      d.appendChild(el('span', '', texto));
      (botones || []).forEach(function (b) { d.appendChild(b); });
      caja.appendChild(d);
    };
    const regs = estado.resultados;

    const bN = boton('', 'btn-primario', function () { revisionRapida(estado.resultados, 'n'); });
    const bV = boton('', 'btn-suave', function () { revisionRapida(estado.resultados, 'v'); });
    pintarBotonesRapida(bN, bV, regs);
    if (pendientesDe(regs, 'n').length || pendientesDe(regs, 'v').length) {
      poner('info', 'Hay preguntas que conviene mirar antes de publicar las notas.', [bN, bV]);
    }

    const preguntas = regs.reduce(function (t, r) { return t + r.respuestas.length; }, 0);
    const nulas = regs.reduce(function (t, r) { return t + INFORME.nulasDe(r); }, 0);
    if (preguntas && nulas / preguntas > 0.08) {
      poner('aviso', 'El ' + Math.round(nulas / preguntas * 100) + ' % de las respuestas están anuladas, que es mucho. ' +
        (estado.config.umbral > NIVELES.normal.umbral ? 'La exigencia está por encima de la normal: prueba a bajarla en Configuración.'
          : 'Suele deberse a lápiz muy claro o a fotos borrosas: revisa algunas hojas.'));
    }

    const raras = INFORME.porPregunta(examenActual()).filter(function (p) { return p.sospechosa; });
    if (regs.length >= 8 && raras.length) {
      poner('aviso', 'Comprueba la clave de ' + (raras.length === 1 ? 'la pregunta ' : 'las preguntas ') + raras.slice(0, 6).map(function (p) {
        return p.numero + ' (clave ' + p.clave + ', pero ' + p.trampa.veces + ' marcaron ' + p.trampa.letra + ')';
      }).join(', ') + (raras.length > 6 ? ' y ' + (raras.length - 6) + ' más' : '') + '.');
    }

    const malas = regs.filter(function (r) { return r.calidad && r.calidad.nivel === 'mala'; });
    if (malas.length) {
      poner('aviso', 'Repite la foto de: ' + malas.map(function (r) { return r.nombre; }).join(', ') + '. Salió con mala calidad.');
    }
  }

  function renderTabla() {
    const tbody = $('tbodyResultados');
    tbody.innerHTML = '';
    const buscado = normalizarNombre(estado.buscar);
    const filas = INFORME.ranking(estado.resultados)
      .filter(function (x) { return !buscado || normalizarNombre(x.r.nombre + ' ' + x.r.codigo).indexOf(buscado) >= 0; });
    ordenar(filas);

    document.querySelectorAll('#tablaResultados th[data-orden]').forEach(function (th) {
      const activo = th.dataset.orden === estado.orden.campo;
      th.setAttribute('aria-sort', activo ? (estado.orden.asc ? 'ascending' : 'descending') : 'none');
    });

    filas.forEach(function (x) {
      const r = x.r, tr = document.createElement('tr');
      const puesto = el('td', 'celda-puesto');
      puesto.appendChild(el('span', 'puesto' + (x.puesto <= 3 ? ' puesto-' + x.puesto : ''), x.puesto));
      tr.appendChild(puesto);

      // Nombre y código editables: en lote vienen del nombre del archivo,
      // así que el docente a veces tendrá que retocarlos.
      tr.appendChild(celdaEditable(r, 'nombre', 'Nombre del estudiante'));
      tr.appendChild(celdaEditable(r, 'codigo', 'Código'));

      const pts = el('td', 'celda-puntaje');
      pts.appendChild(el('b', '', r.puntaje));
      pts.appendChild(el('small', '', ' / ' + r.maximo + (r.corregidas ? ' ✎' : '')));
      if (r.corregidas) pts.title = plural(r.corregidas, 'pregunta corregida', 'preguntas corregidas') + ' a mano';
      const barra = el('span', 'mini-barra');
      barra.appendChild(document.createElement('i')).style.width = Math.max(0, Math.min(100, r.porcentaje)) + '%';
      pts.appendChild(barra);
      tr.appendChild(pts);

      tr.appendChild(el('td', '', r.correctas));
      tr.appendChild(el('td', '', r.incorrectas));
      tr.appendChild(el('td', '', r.blancos));
      tr.appendChild(el('td', INFORME.nulasDe(r) ? 'celda-alerta' : '', INFORME.nulasDe(r)));

      const pend = pendientesFila(r), foto = ALMACEN.tiene(r.id);
      const tdP = el('td');
      if (pend) tdP.appendChild(el('span', 'etiqueta', pend));
      else if (foto) tdP.appendChild(el('span', 'etiqueta etiqueta-ok', '✓'));
      if (r.calidad && r.calidad.nivel !== 'buena') {
        const q = el('span', 'etiqueta etiqueta-' + r.calidad.nivel, 'foto ' + r.calidad.nivel);
        q.title = (r.calidad.consejos || []).join(' ');
        tdP.appendChild(q);
      }
      tr.appendChild(tdP);

      const td = el('td', 'celda-acciones');
      if (foto) td.appendChild(boton('Revisar', 'btn-suave', function () { abrirHojaGuardada(r.id); }, 'Ver la foto y corregir preguntas'));
      td.appendChild(boton('Boleta', 'btn-suave', function () { mostrarBoleta(r); }, 'Resultado para entregar al estudiante'));
      td.appendChild(boton('Quitar', 'btn-peligro', function () { quitarRegistro(r); }));
      tr.appendChild(td);
      tbody.appendChild(tr);
    });

    if (!filas.length) {
      const td = el('td', 'ayuda', 'Nadie coincide con «' + estado.buscar + '».');
      td.colSpan = 10;
      tbody.appendChild(document.createElement('tr')).appendChild(td);
    }

    const faltan = alumnosFaltan();
    $('bloqueFaltan').classList.toggle('oculto', !faltan.length);
    $('tituloFaltan').textContent = 'Faltan ' + faltan.length + ' de ' + estado.config.alumnos.length + ' estudiantes de la lista';
    $('listaFaltan').textContent = faltan.map(function (a) { return a.nombre; }).join(' · ');
  }

  function pendientesFila(r) { return r.pendientes ? r.pendientes.n.length + r.pendientes.v.length : 0; }

  /** Quita un resultado, con unos segundos para arrepentirse. */
  function quitarRegistro(r) {
    const pos = estado.resultados.indexOf(r), examen = estado.examen.id;
    estado.resultados.splice(pos, 1);
    if (!estado.resultados.length) estado.calificadoCon = null;
    guardarExamen();
    renderResultados();
    renderPendiente();
    avisar('Se quitó el resultado de ' + r.nombre + '.', {
      accion: 'Deshacer',
      alAccion: function () {
        if (estado.examen.id !== examen) { avisar('Vuelve a ese examen para recuperarlo.'); return; }
        estado.resultados.splice(pos, 0, r);
        if (!estado.calificadoCon) estado.calificadoCon = copia(estado.config);
        guardarExamen();
        renderResultados();
      },
      alVencer: function () { ALMACEN.borrar([r.id]).catch(function () { /* queda huérfana */ }); }
    });
  }

  /** Celda con un campo que escribe directo en el registro. */
  function celdaEditable(registro, campo, placeholder) {
    const td = document.createElement('td');
    const inp = el('input', 'celda-edit');
    inp.type = 'text';
    inp.value = registro[campo] || '';
    inp.placeholder = placeholder;
    inp.setAttribute('aria-label', placeholder);
    if (registro.archivo) inp.title = 'Foto: ' + registro.archivo;
    if (campo === 'nombre') inp.setAttribute('list', 'listaAlumnos');
    // No se redibuja la tabla al teclear (perderías el foco); solo se guarda.
    inp.addEventListener('input', function () {
      registro[campo] = inp.value;
      clearTimeout(celdaEditable._t);
      celdaEditable._t = setTimeout(guardarExamen, 400);
    });
    inp.addEventListener('change', function () {
      const a = campo === 'nombre' && alumnoPara(inp.value);
      if (a) {
        registro.nombre = inp.value = a.nombre;
        if (!registro.codigo && a.codigo) { registro.codigo = a.codigo; renderTabla(); }
      }
      guardarExamen();
      renderAlumnos();
    });
    td.appendChild(inp);
    return td;
  }

  function ordenar(filas) {
    const campo = estado.orden.campo, signo = estado.orden.asc ? 1 : -1;
    if (campo === 'puesto') { if (signo < 0) filas.reverse(); return; }
    const valor = function (x) {
      if (campo === 'nombre' || campo === 'codigo') return x.r[campo].toLowerCase();
      if (campo === 'nulas') return INFORME.nulasDe(x.r);
      if (campo === 'pendientes') return pendientesFila(x.r);
      return x.r[campo];
    };
    filas.sort(function (a, b) {
      const va = valor(a), vb = valor(b);
      const d = typeof va === 'string' ? va.localeCompare(vb, 'es', { numeric: true }) : va - vb;
      return d * signo || a.puesto - b.puesto;
    });
  }

  /** Barras con el acierto del grupo en cada curso. */
  function renderCursos() {
    const caja = $('panel-cursos');
    caja.innerHTML = '';
    if (!estado.config.rangos.some(function (r) { return r.curso; })) {
      caja.appendChild(el('p', 'ayuda', 'Pon el nombre del curso en cada rango (Configuración → 4) para ver aquí en qué va mejor y peor el grupo.'));
    }
    const lista = el('div', 'cursos');
    INFORME.porCurso(examenActual()).forEach(function (c) {
      const pct = Math.round(c.acierto * 100);
      const f = el('div', 'curso');
      const nombre = el('span', 'curso-nombre', c.nombre);
      if (c.destacado) nombre.classList.add('curso-destacado');
      f.appendChild(nombre);
      const barra = el('span', 'curso-barra');
      barra.appendChild(document.createElement('i')).style.width = pct + '%';
      f.appendChild(barra);
      f.appendChild(el('b', '', pct + '%'));
      f.appendChild(el('small', '', 'promedio ' + c.promedio + ' de ' + c.maximo + ' pts'));
      lista.appendChild(f);
    });
    caja.appendChild(lista);
  }

  function renderPreguntas() {
    const tbody = $('tbodyPreguntas');
    tbody.innerHTML = '';
    INFORME.porPregunta(examenActual()).forEach(function (p) {
      const tr = document.createElement('tr');
      if (p.sospechosa) { tr.className = 'fila-revisar'; tr.title = 'Muchos eligieron la misma alternativa equivocada: comprueba la clave.'; }
      const pct = Math.round(p.acierto * 100);
      const barra = el('td', 'celda-puntaje');
      barra.appendChild(el('b', '', pct + '%'));
      const m = el('span', 'mini-barra');
      m.appendChild(document.createElement('i')).style.width = pct + '%';
      barra.appendChild(m);
      [el('td', '', p.numero), el('td', '', p.curso || '—'), el('td', '', p.clave), barra, el('td', '', p.correctas),
       el('td', '', p.incorrectas), el('td', '', p.blancos), el('td', '', p.nulas),
       el('td', '', p.trampa ? p.trampa.letra + ' (' + p.trampa.veces + ')' : '—')].forEach(function (td) { tr.appendChild(td); });
      tbody.appendChild(tr);
    });
  }

  function mostrarPanel(nombre) {
    estado.panel = nombre;
    document.querySelectorAll('.segmento').forEach(function (b) { b.classList.toggle('activa', b.dataset.panel === nombre); });
    ['ranking', 'cursos', 'preguntas'].forEach(function (p) { $('panel-' + p).classList.toggle('oculto', p !== nombre); });
    renderResultados();
  }

  /* ===================================================================
     EXPORTACIÓN, BOLETAS Y COPIA DE SEGURIDAD
     =================================================================== */

  /** Escapa un valor según RFC 4180 (comillas dobles duplicadas). */
  function csvCampo(v) {
    const s = String(v == null ? '' : v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /**
   * entregarArchivo — Descarga normal, salvo en iPhone/iPad: ahí una app
   * instalada no tiene carpeta de descargas a la vista, así que se abre el
   * menú Compartir (WhatsApp, correo, Guardar en Archivos…).
   */
  function entregarArchivo(blob, nombre) {
    const esIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
                  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (esIOS && navigator.canShare) {
      const archivo = new File([blob], nombre, { type: blob.type });
      if (navigator.canShare({ files: [archivo] })) {
        navigator.share({ files: [archivo] }).catch(function (e) {
          if (e.name !== 'AbortError') descargar(blob, nombre);   // AbortError = canceló
        });
        return;
      }
    }
    descargar(blob, nombre);
  }

  /** Lanza la descarga de un Blob con el nombre indicado. */
  function descargar(blob, nombre) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // Con margen: en el celular la descarga empieza un poco después del clic.
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }

  function fechaArchivo() {
    const d = new Date();
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  /** Nombre de archivo a partir del nombre del examen. */
  function nombreArchivo(sufijo) {
    const base = (estado.examen.nombre || 'examen').replace(/[\\/:*?"<>|·]+/g, ' ').replace(/\s+/g, ' ').trim();
    return base + ' - ' + sufijo;
  }

  /** ¿Se puede sacar un informe? Con cambios a medias saldría incoherente. */
  function listoParaInforme() {
    if (!estado.resultados.length) return false;
    if (!hayPendiente()) return true;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    avisar('Primero decide arriba si recalificas los resultados con la configuración nueva.', { ms: 6000 });
    return false;
  }

  function exportarExcel() {
    if (!listoParaInforme()) return;
    entregarArchivo(INFORME.excel(examenActual()), nombreArchivo('Resultados.xlsx'));
    avisar('Informe creado: ranking, respuestas, preguntas y cursos.');
  }

  /** Texto plano para otras herramientas (Google Sheets, R…). Lleva BOM para los acentos. */
  function exportarCSV() {
    if (!listoParaInforme()) return;
    const lineas = INFORME.tabla(examenActual()).map(function (f) { return f.map(csvCampo).join(','); });
    entregarArchivo(new Blob(['\ufeff' + lineas.join('\r\n')], { type: 'text/csv;charset=utf-8;' }), nombreArchivo('Resultados.csv'));
  }

  function imagenBoleta(r) {
    return new Promise(function (resolver) {
      INFORME.boleta(examenActual(), r).toBlob(resolver, 'image/png');
    });
  }

  let boletaAbierta = null;   // { registro, blob, url }

  function mostrarBoleta(r) {
    if (!listoParaInforme()) return;
    imagenBoleta(r).then(function (blob) {
      boletaAbierta = { registro: r, blob: blob, url: URL.createObjectURL(blob) };
      $('boletaImagen').src = boletaAbierta.url;
      const f = new File([blob], 'boleta.png', { type: 'image/png' });
      $('boletaCompartir').classList.toggle('oculto', !(navigator.canShare && navigator.canShare({ files: [f] })));
      $('dlgBoleta').showModal();
    });
  }

  function compartirBoleta() {
    const f = new File([boletaAbierta.blob], boletaAbierta.registro.nombre + '.png', { type: 'image/png' });
    navigator.share({ files: [f], title: estado.examen.nombre }).catch(function (e) {
      if (e.name !== 'AbortError') avisar('No se pudo compartir. Usa «Descargar imagen».');   // AbortError = canceló
    });
  }

  /** Imprime una boleta por página (en el diálogo se puede elegir "Guardar como PDF"). */
  function imprimirBoletas(regs) {
    const caja = $('impresion');
    caja.innerHTML = '';
    const urls = [];
    return regs.reduce(function (p, r) {
      return p.then(function () { return imagenBoleta(r); }).then(function (blob) {
        const img = document.createElement('img');
        const url = URL.createObjectURL(blob);
        urls.push(url);
        img.alt = 'Boleta de ' + r.nombre;
        img.src = url;
        caja.appendChild(img);
        return img.decode();
      });
    }, Promise.resolve()).then(function () {
      window.addEventListener('afterprint', function () {
        caja.innerHTML = '';
        urls.forEach(function (u) { URL.revokeObjectURL(u); });
      }, { once: true });
      window.print();
    });
  }

  function dataURL(blob) {
    return new Promise(function (resolver, rechazar) {
      const l = new FileReader();
      l.onload = function () { resolver(l.result); };
      l.onerror = function () { rechazar(l.error); };
      l.readAsDataURL(blob);
    });
  }

  /** Copia de seguridad: todos los exámenes, con sus fotos, en un archivo. */
  async function guardarCopia() {
    avisar('Preparando la copia…', { ms: 2500 });
    guardarExamen();
    // Por trozos: con cientos de fotos, un solo texto gigante no cabría.
    const partes = ['{"tipo":"calificador-omr","version":1,"examenes":['];
    for (let i = 0; i < estado.examenes.length; i++) {
      const id = estado.examenes[i].id;
      const ex = leerJSON(PREFIJO_EXAMEN + id);
      if (!ex) continue;
      partes.push((partes.length > 1 ? ',' : '') + '{"id":' + JSON.stringify(id) + ',"datos":' + JSON.stringify(ex) + ',"hojas":[');
      let primera = true;
      for (const r of ex.resultados) {
        const h = ALMACEN.tiene(r.id) ? await ALMACEN.leer(r.id) : null;
        if (!h) continue;
        partes.push((primera ? '' : ',') + JSON.stringify(Object.assign({}, h, { imagen: await dataURL(h.imagen) })));
        primera = false;
      }
      partes.push(']}');
    }
    partes.push(']}');
    entregarArchivo(new Blob(partes, { type: 'application/json' }), 'Copia Calificador ' + fechaArchivo() + '.json');
  }

  async function abrirCopia(file) {
    let datos;
    try { datos = JSON.parse(await file.text()); } catch (e) { datos = null; }
    if (!datos || datos.tipo !== 'calificador-omr' || !Array.isArray(datos.examenes) || !datos.examenes.length) {
      preguntar('Ese archivo no es una copia del calificador', 'Elige el archivo «Copia Calificador ….json».', [['Entendido', true, 'btn-primario']]);
      return;
    }
    const repetidos = datos.examenes.filter(function (x) { return estado.examenes.some(function (e) { return e.id === x.id; }); });
    let modo = 'reemplazar';
    if (repetidos.length) {
      modo = await preguntar('Ya tienes ' + plural(repetidos.length, 'examen', 'exámenes') + ' de esa copia',
        'Reemplazar cambia los de este navegador por los de la copia.',
        [['Cancelar', null], ['Añadir aparte', 'aparte'], ['Reemplazar', 'reemplazar', 'btn-primario']]);
      if (!modo) return;
    }

    ocupar(true);
    let primero = null;
    try {
      for (const x of datos.examenes) {
        const d = x.datos || {};
        const aparte = modo === 'aparte' && repetidos.indexOf(x) >= 0;
        const id = aparte || !x.id ? nuevoId() : String(x.id);
        const nombre = String(d.nombre || 'Examen') + (aparte ? ' (copia)' : '');
        const resultados = sanearResultados(d.resultados);
        const ids = {};
        resultados.forEach(function (r) { ids[r.id] = aparte ? nuevoId() : r.id; r.id = ids[r.id]; });

        for (const h of (Array.isArray(x.hojas) ? x.hojas : [])) {
          if (!ids[h.id] || typeof h.imagen !== 'string' || h.imagen.indexOf('data:image/') !== 0) continue;
          const imagen = await (await fetch(h.imagen)).blob();
          await ALMACEN.guardar(Object.assign({}, h, { id: ids[h.id], examen: id, imagen: imagen }));
        }
        escribir(PREFIJO_EXAMEN + id, {
          nombre: nombre, institucion: String(d.institucion || ''), fecha: String(d.fecha || ''),
          config: sanearConfig(d.config), resultados: resultados,
          calificadoCon: d.calificadoCon ? sanearConfig(d.calificadoCon) : null
        });
        const ya = estado.examenes.find(function (e) { return e.id === id; });
        if (ya) ya.nombre = nombre; else estado.examenes.push({ id: id, nombre: nombre });
        primero = primero || id;
      }
      // El examen vacío con el que arranca la app sobra si ya hay otros.
      const vacio = estado.examen;
      if (vacio.id !== primero && !estado.resultados.length && estado.config.clave.every(function (v) { return v === null; })) {
        localStorage.removeItem(PREFIJO_EXAMEN + vacio.id);
        estado.examenes = estado.examenes.filter(function (e) { return e.id !== vacio.id; });
      }
    } finally { ocupar(false); }

    cargarExamen(primero);
    guardarLista();
    pintarTodo();
    irAVista(estado.resultados.length ? 'resultados' : 'config');
    avisar('Copia abierta: ' + plural(datos.examenes.length, 'examen', 'exámenes') + '.');
  }

  /* ===================================================================
     NAVEGACIÓN
     =================================================================== */

  function irAVista(nombre) {
    document.querySelectorAll('.tab').forEach(function (t) {
      t.classList.toggle('activa', t.dataset.vista === nombre);
    });
    document.querySelectorAll('.vista').forEach(function (v) {
      v.classList.toggle('activa', v.id === 'vista-' + nombre);
    });
    window.scrollTo({ top: 0 });
  }

  /* ===================================================================
     ARRANQUE
     =================================================================== */

  function cablearConfig() {
    $('selExamen').addEventListener('change', function () { abrirExamen(this.value); });
    $('btnNuevoExamen').addEventListener('click', pedirExamenNuevo);
    $('nuevoCancelar').addEventListener('click', function () { $('dlgNuevo').close(); });
    $('formNuevo').addEventListener('submit', crearDelFormulario);
    $('btnEliminarExamen').addEventListener('click', eliminarExamen);

    $('inExamen').addEventListener('input', function () {
      estado.examen.nombre = this.value.trim() || 'Sin nombre';
      estado.examenes.forEach(function (e) { if (e.id === estado.examen.id) e.nombre = estado.examen.nombre; });
      guardarLista();
      guardarExamen();
      renderSelector();
    });
    [['inInstitucion', 'institucion'], ['inFecha', 'fecha']].forEach(function (k) {
      $(k[0]).addEventListener('input', function () { estado.examen[k[1]] = this.value; guardarExamen(); });
    });

    $('numPreguntas').addEventListener('change', function () {
      cambiarNumPreguntas(this.value);
      this.value = estado.config.numPreguntas;
    });
    document.querySelectorAll('input[name="formato"]').forEach(function (r) {
      r.addEventListener('change', function () {
        if (!r.checked) return;
        estado.config.formato = r.value;
        aplicarFormatoAlDOM();
        guardarConfig();
      });
    });
    $('bloques').addEventListener('change', function () {
      estado.config.bloques = parseInt(this.value, 10) || 2;
      renderAvisoColumnas();
      guardarConfig();
    });

    $('btnAplicarClave').addEventListener('click', function () {
      const res = parsearClave($('claveTexto').value);
      if (res.aplicadas > 0) {
        estado.config.clave = res.nueva;
        renderClave();
        guardarConfig();
        revisarListoParaEscanear();
      }
      if (res.errores.length) {
        preguntar('Se aplicaron ' + plural(res.aplicadas, 'respuesta', 'respuestas'), res.errores.join('\n'), [['Entendido', true, 'btn-primario']]);
      } else {
        avisar('Clave aplicada: ' + plural(res.aplicadas, 'respuesta', 'respuestas') + '.');
      }
    });
    $('btnLimpiarClave').addEventListener('click', function () {
      const antes = estado.config.clave;
      const poner = function (clave) {
        estado.config.clave = clave;
        renderClave();
        guardarConfig();
        revisarListoParaEscanear();
      };
      poner(new Array(estado.config.numPreguntas).fill(null));
      $('claveTexto').value = '';
      avisar('Clave borrada.', { accion: 'Deshacer', alAccion: function () {
        if (antes.length === estado.config.numPreguntas) poner(antes);
      } });
    });
    $('btnClaveFoto').addEventListener('click', function () { $('inputClave').click(); });
    $('inputClave').addEventListener('change', function () {
      if (this.files && this.files.length) leerClaveDeFoto(this.files[0]);
      this.value = '';
    });

    $('btnAgregarRango').addEventListener('click', function () {
      const rangos = estado.config.rangos;
      // El nuevo rango arranca justo donde terminó el último.
      const ultimo = rangos.length ? Math.max.apply(null, rangos.map(function (r) { return r.hasta || 0; })) : 0;
      const desde = Math.min(ultimo + 1, estado.config.numPreguntas);
      rangos.push({ curso: '', desde: desde, hasta: estado.config.numPreguntas, puntos: 1, destacado: false });
      renderRangos();
      onRangosCambian();
      const campos = $('tablaRangos').querySelectorAll('.in-curso');
      campos[campos.length - 1].focus();
    });

    const alCambiarExigencia = function () {
      renderSensibilidad();
      guardarConfig();
      revisarListoParaEscanear();
    };
    document.querySelectorAll('input[name="exigencia"]').forEach(function (r) {
      r.addEventListener('change', function () {
        if (!r.checked) return;
        Object.assign(estado.config, NIVELES[r.value]);
        alCambiarExigencia();
      });
    });
    ['minima', 'umbral', 'margen'].forEach(function (k) {
      $(k).addEventListener('input', function () {
        estado.config[k] = parseInt(this.value, 10);
        // La marca mínima no puede pasar de la válida: una empuja a la otra.
        if (estado.config.minima > estado.config.umbral) {
          estado.config[k === 'minima' ? 'umbral' : 'minima'] = estado.config[k];
        }
        alCambiarExigencia();
      });
    });

    $('inAlumnos').addEventListener('input', function () {
      estado.config.alumnos = leerAlumnos(this.value);
      renderAlumnos();
      clearTimeout(renderAlumnos._t);
      renderAlumnos._t = setTimeout(function () { guardarConfig(); renderResultados(); }, 400);
    });

    $('btnCopiaGuardar').addEventListener('click', function () {
      guardarCopia().catch(function (e) { avisar('No se pudo crear la copia: ' + e.message, { tipo: 'error' }); });
    });
    $('btnCopiaAbrir').addEventListener('click', function () { $('inputCopia').click(); });
    $('inputCopia').addEventListener('change', function () {
      if (this.files && this.files.length) {
        abrirCopia(this.files[0]).catch(function (e) { avisar('No se pudo abrir la copia: ' + e.message, { tipo: 'error', ms: 8000 }); });
      }
      this.value = '';
    });
    $('btnResetConfig').addEventListener('click', function () {
      preguntar('¿Volver a la configuración de fábrica?',
        'Se borran la clave, los puntajes y la lista de estudiantes de este examen. Los resultados no se borran.',
        [['Cancelar', false], ['Resetear', true, 'btn-peligro']]
      ).then(function (si) {
        if (!si) return;
        estado.config = configPorDefecto();
        aplicarConfigAlDOM();
        guardarConfig();
      });
    });

    $('btnRecalificar').addEventListener('click', function () {
      recalificar().catch(function (e) { avisar('No se pudo recalificar: ' + e.message, { tipo: 'error' }); });
    });
    $('btnEsOtro').addEventListener('click', separarExamen);
    $('btnDeshacerCambios').addEventListener('click', deshacerCambios);
    $('btnEscalaOk').addEventListener('click', function () {
      estado.avisoEscala = null;
      guardarExamen();
      renderAvisoEscala();
    });
  }

  function cablearEscaneo() {
    persona.camara = camposPersona($('camPersona'));
    persona.dialogo = camposPersona($('nombrePersona'));

    // --- Subida de fotos: botón, arrastrar y soltar ---
    $('btnElegir').addEventListener('click', function () { $('inputArchivo').click(); });
    $('inputArchivo').addEventListener('change', function () {
      if (this.files && this.files.length) recibirArchivos(this.files);
      this.value = '';   // permite volver a elegir los mismos archivos
    });

    // Celular: cámara directa. Se comprueba la configuración ANTES de abrirla,
    // para no hacer tomar una foto que luego no se puede calificar.
    $('btnCamara').addEventListener('click', function () { if (listoODetener()) $('inputCamara').click(); });
    $('inputCamara').addEventListener('change', function () {
      if (this.files && this.files.length) recibirArchivos(this.files, true);
      this.value = '';
    });
    $('btnGuiada').classList.toggle('oculto', !CAMARA.disponible());
    $('btnGuiada').addEventListener('click', abrirCamaraGuiada);

    const zona = $('zonaSoltar');
    ['dragenter', 'dragover'].forEach(function (ev) {
      zona.addEventListener(ev, function (e) { e.preventDefault(); zona.classList.add('soltando'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      zona.addEventListener(ev, function (e) {
        e.preventDefault();
        if (ev === 'dragleave' && zona.contains(e.relatedTarget)) return;
        zona.classList.remove('soltando');
      });
    });
    zona.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files.length) recibirArchivos(e.dataTransfer.files);
    });
    // El navegador abre la imagen si la sueltas fuera de la zona: lo evitamos.
    ['dragover', 'drop'].forEach(function (ev) {
      document.addEventListener(ev, function (e) { if (!zona.contains(e.target)) e.preventDefault(); });
    });

    $('formNombre').addEventListener('submit', function (e) {
      const nombre = persona.dialogo.leer();
      if (!nombre) { e.preventDefault(); return; }
      $('inNombre').value = nombre;
      guardarResultadoActual();
    });
    $('nombreDetalle').addEventListener('click', function () { $('dlgNombre').close(); });
    // En una foto recién tomada, el nombre se escribe en la pregunta, por partes.
    $('inNombre').addEventListener('click', function () { if (this.readOnly) preguntarDeQuien(); });
    $('inNombre').addEventListener('input', function () { this.setCustomValidity(''); });
    $('btnGuardarResultado').addEventListener('click', guardarResultadoActual);
    $('btnDescartar').addEventListener('click', descartarHoja);
    $('inNombre').addEventListener('change', function () {
      const a = alumnoPara(this.value);
      if (!a) return;
      this.value = a.nombre;
      if (!$('inCodigo').value) $('inCodigo').value = a.codigo;
    });

    $('canvasOverlay').addEventListener('click', onClicOverlay);
    // Cursor de mano solo sobre una burbuja, para que se note que es clicable.
    $('canvasOverlay').addEventListener('mousemove', function (ev) {
      if (estado.escaneoActual) this.style.cursor = burbujaEn(ev) ? 'pointer' : 'default';
    });

    $('btnRapidaNulas').addEventListener('click', function () { revisionRapida(registrosDelLote(), 'n'); });
    $('btnRapidaVerificar').addEventListener('click', function () { revisionRapida(registrosDelLote(), 'v'); });
    $('btnIrResultados').addEventListener('click', function () { irAVista('resultados'); });
  }

  function cablearResultados() {
    $('btnIrEscanear').addEventListener('click', function () { irAVista('escanear'); });
    $('btnExportarExcel').addEventListener('click', exportarExcel);
    $('btnExportarCSV').addEventListener('click', exportarCSV);
    $('btnImprimirTodas').addEventListener('click', function () {
      if (!listoParaInforme()) return;
      avisar('Preparando ' + plural(estado.resultados.length, 'boleta', 'boletas') + '…');
      imprimirBoletas(INFORME.ranking(estado.resultados).map(function (x) { return x.r; }));
    });
    $('btnLimpiarResultados').addEventListener('click', function () {
      const n = estado.resultados.length;
      if (!n) return;
      preguntar('¿Borrar ' + plural(n, 'resultado', 'resultados') + ' de este examen?',
        'Se borran también sus fotos. No se puede deshacer; si dudas, guarda antes una copia.',
        [['Cancelar', false], ['Borrar', true, 'btn-peligro']]
      ).then(function (si) {
        if (!si) return;
        ALMACEN.borrar(estado.resultados.map(function (r) { return r.id; })).catch(function () { /* quedan huérfanas */ });
        estado.resultados = [];
        estado.calificadoCon = null;
        estado.ultimosIds = [];
        guardarExamen();
        renderResultados();
        renderBloqueRevision();
        revisarListoParaEscanear();
      });
    });

    document.querySelectorAll('.segmento').forEach(function (b) {
      b.addEventListener('click', function () { mostrarPanel(b.dataset.panel); });
    });
    $('buscarNombre').addEventListener('input', function () { estado.buscar = this.value; renderTabla(); });
    document.querySelectorAll('#tablaResultados thead th[data-orden]').forEach(function (th) {
      th.addEventListener('click', function () {
        const campo = th.dataset.orden;
        if (estado.orden.campo === campo) estado.orden.asc = !estado.orden.asc;
        else estado.orden = { campo: campo, asc: ['puesto', 'nombre', 'codigo'].indexOf(campo) >= 0 };
        renderTabla();
      });
    });

    $('boletaCerrar').addEventListener('click', function () { $('dlgBoleta').close(); });
    $('boletaDescargar').addEventListener('click', function () { descargar(boletaAbierta.blob, boletaAbierta.registro.nombre + '.png'); });
    $('boletaCompartir').addEventListener('click', compartirBoleta);
    $('boletaImprimir').addEventListener('click', function () { imprimirBoletas([boletaAbierta.registro]); });
    $('dlgBoleta').addEventListener('close', function () {
      if (boletaAbierta) URL.revokeObjectURL(boletaAbierta.url);
      boletaAbierta = null;
    });
  }

  function cablearEventos() {
    document.querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () { irAVista(t.dataset.vista); });
    });
    cablearConfig();
    cablearEscaneo();
    cablearResultados();

    // Evita perder trabajo al recargar con una hoja sin guardar o un lote a medias.
    window.addEventListener('beforeunload', function (e) {
      const sinGuardar = estado.escaneoActual && !estado.escaneoActual.registroId;
      if (sinGuardar || estado.procesando) { e.preventDefault(); e.returnValue = ''; }
    });
    // La misma app en otra pestaña cambió este examen: se toma lo último.
    window.addEventListener('storage', function (e) {
      if (e.key !== PREFIJO_EXAMEN + estado.examen.id || !e.newValue || estado.procesando || estado.escaneoActual) return;
      cargarExamen(estado.examen.id);
      pintarTodo();
    });
  }

  /** Muestra u oculta lo que solo aplica a un formato de hoja. */
  function aplicarFormatoAlDOM() {
    $('camposExterna').classList.toggle('oculto', estado.config.formato !== 'externa');
    renderAvisoColumnas();
    renderConsejos();
  }

  /** Vuelca el estado.config a los controles de la pantalla. */
  function aplicarConfigAlDOM() {
    document.querySelector('input[name="formato"][value="' + estado.config.formato + '"]').checked = true;
    $('bloques').value = estado.config.bloques;
    aplicarFormatoAlDOM();
    $('numPreguntas').value = estado.config.numPreguntas;
    $('inAlumnos').value = estado.config.alumnos.map(function (a) {
      return a.nombre + (a.codigo ? '; ' + a.codigo : '');
    }).join('\n');
    $('detalleAjustes').open = false;

    renderSensibilidad();
    renderClave();
    $('detalleClave').open = estado.config.clave.some(function (v) { return v === null; }) &&
                             estado.config.clave.some(function (v) { return v !== null; });
    renderRangos();
    renderValidacion();
    revisarListoParaEscanear();
  }

  function renderAvisoEscala() {
    const u = estado.avisoEscala;
    $('avisoEscala').classList.toggle('oculto', u === null);
    if (u === null) return;
    const alta = u > 50;
    $('textoEscala').textContent = 'La lectura de marcas mejoró y ahora mide de otra forma, así que la exigencia volvió a «Normal». ' +
      (alta ? 'Antes la tenías al ' + u + ' %, tan alta que anulaba muchas respuestas bien marcadas. ' : '') +
      (estado.resultados.length ? (estado.resultados.length === 1 ? 'El resultado guardado se leyó' : 'Los ' + estado.resultados.length + ' resultados guardados se leyeron') +
        ' con el método anterior: vuelve a subir las fotos para corregirlo.' : '');
  }

  /** Dibuja todo desde cero (al abrir la app o cambiar de examen). */
  function pintarTodo() {
    renderSelector();
    $('inExamen').value = estado.examen.nombre;
    $('inInstitucion').value = estado.examen.institucion;
    $('inFecha').value = estado.examen.fecha;
    $('claveTexto').value = '';
    $('buscarNombre').value = '';
    aplicarConfigAlDOM();
    renderAvisoEscala();
    renderBloqueRevision();
    renderResultados();
  }

  function iniciar() {
    cargarTodo();
    cablearEventos();
    pintarTodo();
    ALMACEN.listo.then(renderResultados);   // ya se sabe qué hojas tienen foto
    // Con exámenes ya configurados, lo que toca es calificar.
    if (configCompleta().ok) irAVista(estado.resultados.length ? 'resultados' : 'escanear');

    // El chip de la cabecera avisa cuándo OpenCV está realmente listo.
    // Mientras tanto la página sigue respondiendo: la descarga y compilación
    // de OpenCV ocurren dentro del Web Worker, no aquí.
    const chip = $('estadoCV');
    OMR.esperarOpenCV().then(function () {
      estado.cvListo = true;
      chip.textContent = 'OpenCV listo';
      chip.className = 'chip chip-listo';
    }).catch(function (e) {
      chip.textContent = 'Error de OpenCV';
      chip.className = 'chip chip-error';
      mensajeEscaneo(e.message, 'error');
    });
  }

  document.addEventListener('DOMContentLoaded', iniciar);
})();
