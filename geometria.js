/* =====================================================================
   geometria.js — Geometría compartida de la hoja de respuestas
   ---------------------------------------------------------------------
   Este archivo es la ÚNICA fuente de verdad sobre dónde está cada cosa
   en la hoja. Lo usan DOS archivos:

     - plantilla.html : para DIBUJAR la hoja que se imprime.
     - omr.js         : para saber DÓNDE MIRAR en la foto ya enderezada.

   Gracias a esto es imposible que la plantilla impresa y el detector
   se desincronicen: si cambias una constante aquí, ambos cambian.

   SISTEMA DE COORDENADAS
   ----------------------
   Trabajamos en un lienzo "ideal" de 850 x 1100 unidades (misma
   proporción que una hoja carta). Tras el warpPerspective, la foto de
   la hoja queda convertida exactamente a este lienzo, así que las
   coordenadas de abajo sirven igual para dibujar que para medir.
   ===================================================================== */

(function (global) {
  'use strict';

  // --- Lienzo de referencia -------------------------------------------
  const ANCHO = 850;
  const ALTO = 1100;

  // --- Marcadores de esquina (cuadrados negros sólidos) ---------------
  // El warpPerspective mapea los CENTROS de los 4 marcadores detectados
  // en la foto hacia estos 4 puntos exactos.
  const MARCA_LADO = 36;
  const MARCA_CENTROS = {
    sup_izq: { x: 46, y: 46 },
    sup_der: { x: ANCHO - 46, y: 46 },
    inf_der: { x: ANCHO - 46, y: ALTO - 46 },
    inf_izq: { x: 46, y: ALTO - 46 }
  };

  // --- Zona de encabezado (Nombre / Código), dentro de los marcadores --
  const CABECERA = { x0: 70, y0: 92, x1: 780, y1: 215 };

  // --- Zona de la grilla de preguntas ---------------------------------
  const GRID = { x0: 70, y0: 245, x1: 780, y1: 1035 };

  // --- Medidas de las burbujas ----------------------------------------
  const LETRAS = ['A', 'B', 'C', 'D', 'E'];
  const DY_MAX = 31.6;   // separación vertical máxima entre preguntas
  const DX = 34;         // separación horizontal entre burbujas A..E
  const R_MAX = 11;      // radio máximo de burbuja
  const LABEL_W = 36;    // ancho reservado para el número de pregunta

  /**
   * Decide cuántas columnas usar según el número de preguntas.
   * Buscamos que no queden más de ~25 filas por columna.
   */
  function numeroDeColumnas(n) {
    if (n <= 25) return 1;
    if (n <= 50) return 2;
    return 3;
  }

  /**
   * calcularLayout(n) — Corazón de este archivo.
   *
   * Devuelve, para N preguntas, la posición exacta (en unidades del
   * lienzo 850x1100) del número de cada pregunta y de sus 5 burbujas.
   *
   * Las preguntas se reparten llenando la primera columna de arriba a
   * abajo, luego la segunda, etc. (orden de lectura vertical).
   *
   * @param {number} n - cantidad de preguntas
   * @returns {{columnas:number, filas:number, radio:number, dy:number,
   *            cabecerasColumna:Array, preguntas:Array}}
   */
  function calcularLayout(n) {
    const columnas = numeroDeColumnas(n);
    const filas = Math.ceil(n / columnas);
    const anchoCol = (GRID.x1 - GRID.x0) / columnas;

    // La separación vertical se encoge si hay muchas filas, para que
    // siempre quepan dentro de la zona de grilla.
    const dy = Math.min(DY_MAX, (GRID.y1 - GRID.y0) / filas);
    const radio = Math.min(R_MAX, dy * 0.34);

    // Bloque = [número] + 5 burbujas. Lo centramos dentro de su columna.
    const anchoBloque = LABEL_W + 4 * DX + 2 * radio;
    const offset = Math.max(0, (anchoCol - anchoBloque) / 2);

    const preguntas = [];
    const cabecerasColumna = [];

    for (let c = 0; c < columnas; c++) {
      const xBloque = GRID.x0 + c * anchoCol + offset;
      const xPrimeraBurbuja = xBloque + LABEL_W + radio;

      // Fila de letras A B C D E que encabeza cada columna.
      cabecerasColumna.push({
        letras: LETRAS.map((letra, i) => ({
          letra: letra,
          x: xPrimeraBurbuja + i * DX,
          y: GRID.y0 - 10
        }))
      });

      for (let f = 0; f < filas; f++) {
        const numero = c * filas + f + 1;
        if (numero > n) break;

        const y = GRID.y0 + radio + f * dy;

        preguntas.push({
          numero: numero,
          columna: c,
          fila: f,
          // Número de pregunta, alineado a la derecha junto a la burbuja A
          etiqueta: { x: xBloque + LABEL_W - 8, y: y },
          burbujas: LETRAS.map((letra, i) => ({
            letra: letra,
            indice: i,
            x: xPrimeraBurbuja + i * DX,
            y: y,
            r: radio
          }))
        });
      }
    }

    // Ordenamos por número para que preguntas[i] sea la pregunta i+1.
    preguntas.sort((a, b) => a.numero - b.numero);

    return { columnas, filas, radio, dy, cabecerasColumna, preguntas };
  }

  global.GEO = {
    ANCHO, ALTO,
    MARCA_LADO, MARCA_CENTROS,
    CABECERA, GRID, LETRAS,
    calcularLayout
  };
// `self` funciona tanto en la página como dentro del Web Worker, donde
// `window` no existe. omr.js carga este archivo en los dos contextos.
})(self);
