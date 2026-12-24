/* =====================================================================
   rapida.js — Revisión rápida
   ---------------------------------------------------------------------
   Pasa una por una las preguntas dudosas de TODAS las hojas, ampliadas,
   para decidirlas con un toque o una tecla. Con 40 exámenes es mucho más
   rápido que abrir hoja por hoja.

   Teclas:  A–E = esa letra · Enter = dejar como está · 0 = en blanco ·
            N = nula · ← = volver a la anterior · Esc = cerrar
   ===================================================================== */

(function (global) {
  'use strict';

  const LETRAS = ['A', 'B', 'C', 'D', 'E'];
  const $ = function (id) { return document.getElementById(id); };

  /**
   * recorte — Copia ampliada de una fila de burbujas, con la letra y el % de
   * tinta encima de cada una para juzgar de un vistazo.
   */
  function recorte(fuente, burbujas, ratios, umbral) {
    const b = burbujas, r = b[0].r;
    const ys = b.map(function (q) { return q.y; });
    const x0 = Math.max(0, Math.round(b[0].x - r * 1.8));
    const x1 = Math.min(fuente.width, Math.round(b[b.length - 1].x + r * 1.8));
    const y0 = Math.max(0, Math.round(Math.min.apply(null, ys) - r * 1.7));
    const y1 = Math.min(fuente.height, Math.round(Math.max.apply(null, ys) + r * 1.7));

    const escala = 3, ancho = (x1 - x0) * escala;
    // La ficha se ve a unos 260 px de ancho: la letra se dimensiona para
    // que, ya reducida, quede a ~14 px y se lea sin esfuerzo.
    const letra = Math.round(ancho / 260 * 14);
    const cabeza = Math.round(letra * 2.4);
    const c = document.createElement('canvas');
    c.className = 'rev-recorte';
    c.width = ancho;
    c.height = (y1 - y0) * escala + cabeza;

    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(fuente, x0, y0, x1 - x0, y1 - y0, 0, cabeza, c.width, c.height - cabeza);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    b.forEach(function (q, i) {
      const cx = (q.x - x0) * escala;
      g.fillStyle = '#111827';
      g.font = 'bold ' + letra + 'px system-ui, sans-serif';
      g.fillText(LETRAS[i], cx, letra * 0.7);
      if (ratios && typeof ratios[i] === 'number') {
        const pct = Math.round(ratios[i] * 100);
        g.fillStyle = pct >= umbral ? '#111827' : '#6b7280';
        g.font = Math.round(letra * 0.8) + 'px system-ui, sans-serif';
        g.fillText(pct + '%', cx, letra * 1.75);
      }
    });
    return c;
  }

  /** Lo que leyó la app, en palabras. */
  function lectura(r) {
    const letras = (r.candidatos || []).map(function (i) { return LETRAS[i]; });
    if (r.estado === 'anulada') return 'nula: doble marca (' + letras.join(' + ') + ')';
    if (r.estado === 'dudosa') return 'nula: marca poco clara en ' + letras[0];
    if (r.estado === 'blanco') return 'en blanco';
    return LETRAS[r.indice];
  }

  /** El valor que equivale a "la app tenía razón". */
  function valorDe(r) {
    if (r.estado === 'ok') return LETRAS[r.indice];
    return r.estado === 'blanco' ? 'blanco' : 'nula';
  }

  let op = null, pos = 0, hojaId = null, lienzo = null, ocupado = false;

  /**
   * abrir
   * @param {Object} opciones
   *   items      [{ id, numero }] en el orden en que se muestran
   *   umbral     % desde el que una marca es válida (solo para el dibujo)
   *   cargar     (id) => Promise<{ nombre, canvas, respuestas, posiciones }>
   *   decidir    (id, numero, valor) => Promise
   *   alCerrar   (decididas) => void
   */
  function abrir(opciones) {
    op = opciones;
    op.hechas = {};
    pos = 0; hojaId = null; lienzo = null;
    $('rapida').showModal();
    mostrar();
  }

  function cerrar() { if ($('rapida').open) $('rapida').close(); }

  function mostrar() {
    const total = op.items.length;
    $('rapidaRelleno').style.width = (pos / total * 100) + '%';
    const fin = pos >= total;
    $('rapidaFicha').classList.toggle('oculto', fin);
    $('rapidaFin').classList.toggle('oculto', !fin);
    $('rapidaAtras').disabled = pos === 0;
    if (fin) {
      const n = Object.keys(op.hechas).length;
      $('rapidaCuenta').textContent = 'Terminado';
      $('rapidaFinTexto').textContent = n === 1 ? '1 pregunta revisada' : n + ' preguntas revisadas';
      $('rapidaCerrarFin').focus();
      return;
    }

    const it = op.items[pos];
    $('rapidaCuenta').textContent = (pos + 1) + ' de ' + total;
    ocupado = true;
    const listo = hojaId === it.id ? Promise.resolve() : op.cargar(it.id).then(function (h) { hojaId = it.id; lienzo = h; });
    listo.then(function () {
      ocupado = false;
      if (op.items[pos] !== it) { mostrar(); return; }
      const r = lienzo.respuestas[it.numero - 1];
      $('rapidaNombre').textContent = lienzo.nombre;
      $('rapidaPregunta').textContent = 'Pregunta ' + it.numero;
      $('rapidaLectura').textContent = 'La app leyó: ' + lectura(r);
      $('rapidaLectura').className = 'rapida-lectura' + (r.estado === 'ok' || r.estado === 'blanco' ? '' : ' rapida-nula');
      const c = $('rapidaRecorte');
      c.innerHTML = '';
      c.appendChild(recorte(lienzo.canvas, lienzo.posiciones[it.numero - 1].burbujas, r.ratios, op.umbral));
      const propia = valorDe(r), elegida = op.hechas[it.id + '|' + it.numero];
      $('rapidaBotones').querySelectorAll('button').forEach(function (b) {
        b.classList.toggle('sugerida', b.dataset.valor === propia);
        b.classList.toggle('activa', b.dataset.valor === elegida);
      });
      // Reinicia la animación de entrada.
      $('rapidaFicha').classList.remove('entra');
      void $('rapidaFicha').offsetWidth;
      $('rapidaFicha').classList.add('entra');
    }).catch(function (e) {
      ocupado = false;
      console.warn('No se pudo abrir la hoja:', e);
      op.items.splice(pos, 1);     // sin foto no se puede revisar: se salta
      mostrar();
    });
  }

  function decidir(valor) {
    if (ocupado || !op || pos >= op.items.length) return;
    const it = op.items[pos];
    ocupado = true;
    op.decidir(it.id, it.numero, valor).then(function () {
      op.hechas[it.id + '|' + it.numero] = valor;
      pos++;
      mostrar();
    }).catch(function (e) {
      ocupado = false;
      $('rapidaLectura').textContent = 'No se pudo guardar: ' + (e.message || e);
    });
  }

  function dejarComoEsta() {
    if (ocupado || !op || pos >= op.items.length) return;
    decidir(valorDe(lienzo.respuestas[op.items[pos].numero - 1]));
  }

  function atras() {
    if (ocupado || pos === 0) return;
    pos--;
    mostrar();
  }

  function preparar() {
    const caja = $('rapidaBotones');
    LETRAS.concat(['blanco', 'nula']).forEach(function (v) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.valor = v;
      b.className = 'rev-btn' + (v.length > 1 ? ' rev-btn-texto' : '');
      b.textContent = v === 'blanco' ? 'En blanco' : (v === 'nula' ? 'Nula' : v);
      b.addEventListener('click', function () { decidir(v); });
      caja.appendChild(b);
    });
    $('rapidaDejar').addEventListener('click', dejarComoEsta);
    $('rapidaAtras').addEventListener('click', atras);
    $('rapidaCerrar').addEventListener('click', cerrar);
    $('rapidaCerrarFin').addEventListener('click', cerrar);
    $('rapida').addEventListener('close', function () {
      if (op) op.alCerrar(Object.keys(op.hechas).length);
      op = null; lienzo = null; hojaId = null; ocupado = false;
    });
    $('rapida').addEventListener('keydown', function (e) {
      if (e.ctrlKey || e.altKey || e.metaKey || e.repeat || !op || pos >= op.items.length) return;
      const k = e.key.toUpperCase();
      if (LETRAS.indexOf(k) >= 0) decidir(k);
      else if (k === '0') decidir('blanco');
      else if (k === 'N') decidir('nula');
      else if (k === 'ENTER') dejarComoEsta();
      else if (k === 'ARROWLEFT') atras();
      else return;
      e.preventDefault();
    });
  }

  document.addEventListener('DOMContentLoaded', preparar);

  global.RAPIDA = { abrir: abrir, recorte: recorte, lectura: lectura, valorDe: valorDe };
})(window);
