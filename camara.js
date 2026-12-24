/* =====================================================================
   camara.js — Cámara guiada (celular)
   ---------------------------------------------------------------------
   Muestra la cámara en vivo, dibuja el contorno de la hoja cuando la
   encuentra, dice qué corregir ("acércate", "hay poca luz"…) y dispara
   sola cuando la hoja se ve bien y está quieta. Después se queda lista
   para la hoja siguiente.

   El vídeo no se graba ni sale del teléfono: solo se analiza el
   fotograma actual.
   ===================================================================== */

(function (global) {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  const LADO_BUSQUEDA = 960;    // los fotogramas se analizan reducidos
  const QUIETOS = 3;            // fotogramas seguidos buenos antes de disparar

  let op = null, flujo = null, activa = false, pausada = false;
  let seguidos = 0, previas = null;

  function disponible() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  /**
   * abrir
   * @param {Object} opciones
   *   buscar     (canvas) => Promise<{ esquinas, luz, nitidez }>
   *   leer       (canvas) => Promise<{ ok, error, ... }>  califica la captura
   *   mostrar    (salida) => void    rellena la ficha del resultado
   *   guardar    () => boolean|Promise   false = no se guardó (sigue en la ficha)
   *   detalle    () => void          abre la hoja completa
   *   pista      qué debe verse de la hoja ("Que se vea el marco completo")
   *   alCerrar   () => void
   * @returns {Promise} se rechaza si no hay permiso o no hay cámara
   */
  function abrir(opciones) {
    return navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } }
    }).then(function (f) {
      op = opciones;
      flujo = f;
      const v = $('camVideo');
      v.srcObject = f;
      $('camara').showModal();
      return v.play().then(function () {
        activa = true;
        prepararLinterna();
        reanudar();
      });
    });
  }

  /** La linterna solo existe en algunos teléfonos (Android, cámara trasera). */
  function prepararLinterna() {
    const pista = flujo.getVideoTracks()[0];
    const puede = pista.getCapabilities && pista.getCapabilities().torch;
    $('camLinterna').classList.toggle('oculto', !puede);
    $('camLinterna').setAttribute('aria-pressed', 'false');
  }

  function alternarLinterna() {
    const b = $('camLinterna'), encender = b.getAttribute('aria-pressed') !== 'true';
    flujo.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: encender }] })
      .then(function () { b.setAttribute('aria-pressed', String(encender)); })
      .catch(function () { b.classList.add('oculto'); });
  }

  function cerrar() { if ($('camara').open) $('camara').close(); }

  function alCerrarse() {
    activa = false;
    if (flujo) flujo.getTracks().forEach(function (t) { t.stop(); });
    flujo = null;
    $('camVideo').srcObject = null;
    const fin = op && op.alCerrar;
    op = null;
    if (fin) fin();
  }

  function reanudar() {
    pausada = false; seguidos = 0; previas = null;
    $('camResultado').classList.add('oculto');
    $('camCongelada').classList.add('oculto');
    $('camPie').classList.remove('oculto');
    dibujar(null, false);
    consejo('Encuadra la hoja');
    ciclo();
  }

  function consejo(t, bien) {
    const c = $('camConsejo');
    if (c.textContent !== t) c.textContent = t;
    c.classList.toggle('bien', !!bien);
  }

  /** Copia el fotograma actual, reducido si se pide. */
  function fotograma(ladoMax) {
    const v = $('camVideo');
    const e = Math.min(1, ladoMax / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * e);
    c.height = Math.round(v.videoHeight * e);
    c.getContext('2d', { willReadFrequently: true }).drawImage(v, 0, 0, c.width, c.height);
    return c;
  }

  function ciclo() {
    if (!activa || pausada) return;
    const v = $('camVideo');
    if (!v.videoWidth) { setTimeout(ciclo, 150); return; }

    op.buscar(fotograma(LADO_BUSQUEDA)).then(function (h) {
      if (!activa || pausada) return;
      const j = juzgar(h, v.videoWidth / v.videoHeight);
      dibujar(h.esquinas, j.bien);
      consejo(j.texto, j.bien);
      seguidos = j.bien ? seguidos + 1 : 0;
      previas = h.esquinas;
      if (seguidos >= QUIETOS && $('camAuto').checked) { capturar(); return; }
      setTimeout(ciclo, 120);
    });
  }

  /** ¿Está para disparar? Si no, qué hay que corregir (lo más grave primero). */
  function juzgar(h, proporcion) {
    const no = function (t) { return { bien: false, texto: t }; };
    if (!h.esquinas) return no(h.luz < 45 ? 'Hay muy poca luz' : op.pista);
    const e = h.esquinas;
    if (e.some(function (p) { return p.x < 0.004 || p.x > 0.996 || p.y < 0.004 || p.y > 0.996; })) {
      return no('La hoja se sale: aléjate un poco');
    }
    // Tamaño de la hoja respecto al lado que la limita.
    const ancho = Math.hypot(e[1].x - e[0].x, (e[1].y - e[0].y) / proporcion);
    const alto = Math.hypot((e[3].x - e[0].x) * proporcion, e[3].y - e[0].y);
    if (Math.max(ancho, alto) < 0.6) return no('Acércate más');
    if (h.luz < 60) return no('Hay poca luz');
    const quieta = previas && e.every(function (p, i) {
      return Math.hypot(p.x - previas[i].x, p.y - previas[i].y) < 0.012;
    });
    if (!quieta) return no('Quédate quieto…');
    if (h.nitidez < 5) return no('Se ve borrosa: espera a que enfoque');
    return { bien: true, texto: 'Perfecto, no te muevas' };
  }

  /** Contorno de la hoja sobre el vídeo (que se ve con object-fit: contain). */
  function dibujar(esquinas, bien) {
    const c = $('camGuia'), v = $('camVideo');
    const W = v.clientWidth, H = v.clientHeight, dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
    }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!esquinas || !v.videoWidth) return;
    const s = Math.min(W / v.videoWidth, H / v.videoHeight);
    const w = v.videoWidth * s, h = v.videoHeight * s, x0 = (W - w) / 2, y0 = (H - h) / 2;
    g.beginPath();
    esquinas.forEach(function (p, i) { g[i ? 'lineTo' : 'moveTo'](x0 + p.x * w, y0 + p.y * h); });
    g.closePath();
    g.lineWidth = 4;
    g.lineJoin = 'round';
    g.strokeStyle = bien ? '#22c55e' : '#facc15';
    g.fillStyle = bien ? 'rgba(34,197,94,.18)' : 'rgba(250,204,21,.10)';
    g.fill();
    g.stroke();
  }

  function capturar() {
    if (!activa || pausada || !$('camVideo').videoWidth) return;
    pausada = true;
    const foto = fotograma(4096);

    // La imagen se queda congelada: se nota que ya disparó.
    const fija = $('camCongelada');
    fija.width = foto.width; fija.height = foto.height;
    fija.getContext('2d').drawImage(foto, 0, 0);
    fija.classList.remove('oculto');
    $('camPie').classList.add('oculto');
    if (navigator.vibrate) navigator.vibrate(60);
    consejo('Leyendo…', true);

    op.leer(foto).then(function (salida) {
      if (!activa) return;
      if (!salida.ok) {
        consejo(salida.error);
        setTimeout(function () { if (activa) reanudar(); }, 3500);
        return;
      }
      consejo('Hoja leída', true);
      dibujar(null, false);
      op.mostrar(salida);
      $('camResultado').classList.remove('oculto');
    });
  }

  function preparar() {
    $('camCerrar').addEventListener('click', cerrar);
    $('camDisparar').addEventListener('click', capturar);
    $('camLinterna').addEventListener('click', alternarLinterna);
    $('camRepetir').addEventListener('click', reanudar);
    $('camGuardar').addEventListener('click', function () {
      Promise.resolve(op.guardar()).then(function (ok) { if (ok && activa) reanudar(); });
    });
    $('camDetalle').addEventListener('click', function () {
      const f = op.detalle;
      cerrar();
      f();
    });
    $('camara').addEventListener('close', alCerrarse);
  }

  document.addEventListener('DOMContentLoaded', preparar);

  global.CAMARA = { disponible: disponible, abrir: abrir };
})(window);
