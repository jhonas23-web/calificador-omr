/* =====================================================================
   rapida.js — Recorte ampliado de una pregunta y lo que leyó la app
   ---------------------------------------------------------------------
   Sirve para MIRAR las preguntas nulas y dudosas; aquí no se cambia nada.
   (El archivo conserva su nombre de cuando era la "revisión rápida": las
   apps ya instaladas lo buscan así para poder actualizarse.)
   ===================================================================== */

(function (global) {
  'use strict';

  const LETRAS = ['A', 'B', 'C', 'D', 'E'];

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

  global.RECORTES = { recorte: recorte, lectura: lectura, valorDe: valorDe };
})(window);
