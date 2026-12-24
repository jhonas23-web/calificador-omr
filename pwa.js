/* =====================================================================
   pwa.js — Lo que convierte la página en una app instalable
   ---------------------------------------------------------------------
     - Registra el Service Worker (sw.js), que permite usarla sin internet.
     - Ofrece instalarla en la pantalla de inicio.
     - Avisa cuando hay una versión nueva.

   Es un añadido: si algo de esto no existe en el navegador, la app sigue
   funcionando igual como página normal.
   ===================================================================== */

(function () {
  'use strict';

  const CLAVE_SIN_AVISO = 'omr_ocultar_instalar';
  const $ = function (id) { return document.getElementById(id); };

  // En la computadora, con iniciar-app.bat, los archivos ya están en el
  // disco: no hace falta copia sin conexión ni instalar nada.
  const EN_PC = location.hostname === 'localhost';

  const instalada = window.matchMedia('(display-mode: standalone)').matches ||
                    navigator.standalone === true;   // iPhone / iPad

  // Los iPad modernos se identifican como Mac: los delata la pantalla táctil.
  const ES_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
                 (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  /* -------------------------------------------------------------------
     Instalar
     ------------------------------------------------------------------- */

  let peticionInstalar = null;

  function avisoDescartado() {
    try { return localStorage.getItem(CLAVE_SIN_AVISO) === '1'; } catch (e) { return false; }
  }

  function mostrarInstalar(texto, conBoton) {
    if (instalada || avisoDescartado()) return;
    $('textoInstalar').innerHTML = texto;
    $('btnInstalar').classList.toggle('oculto', !conBoton);
    $('avisoInstalar').classList.remove('oculto');
  }

  function prepararInstalacion() {
    // Android / Chrome: el navegador avisa de que se puede instalar.
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      peticionInstalar = e;
      mostrarInstalar('<b>Instala la app</b> para abrirla desde tu pantalla de inicio, ' +
        'a pantalla completa y sin internet.', true);
    });

    // iPhone / iPad: no existe botón automático, hay que explicarlo.
    if (ES_IOS) {
      mostrarInstalar('<b>Instala la app:</b> toca el botón <b>Compartir</b> del navegador y ' +
        'elige <b>Agregar a inicio</b>.', false);
    }

    $('btnInstalar').addEventListener('click', function () {
      if (!peticionInstalar) return;
      peticionInstalar.prompt();
      peticionInstalar = null;   // solo se puede usar una vez
      $('avisoInstalar').classList.add('oculto');
    });
    $('btnOcultarInstalar').addEventListener('click', function () {
      $('avisoInstalar').classList.add('oculto');
      try { localStorage.setItem(CLAVE_SIN_AVISO, '1'); } catch (e) { /* da igual */ }
    });
    window.addEventListener('appinstalled', function () {
      $('avisoInstalar').classList.add('oculto');
    });
  }

  /* -------------------------------------------------------------------
     Uso sin internet y actualizaciones
     ------------------------------------------------------------------- */

  function estadoOffline(texto) {
    $('estadoOffline').textContent = texto;
    $('estadoOffline').classList.remove('oculto');
  }

  function prepararSinConexion() {
    if (!('serviceWorker' in navigator)) return;

    navigator.serviceWorker.addEventListener('message', function (e) {
      const msg = e.data || {};
      if (msg.tipo === 'sin-conexion') {
        estadoOffline(msg.ok
          ? '✓ Lista para usarse sin internet en este dispositivo.'
          : 'Todavía no se puede usar sin internet: no se pudo guardar OpenCV. ' +
            'Se reintentará la próxima vez que abras la app con conexión.');
      }
      if (msg.tipo === 'version-nueva') $('avisoVersion').classList.remove('oculto');
    });
    $('btnActualizar').addEventListener('click', function () { location.reload(); });

    estadoOffline('Preparando el uso sin internet…');
    navigator.serviceWorker.register('sw.js')
      .then(function () { return navigator.serviceWorker.ready; })
      .then(function (reg) {
        const pedir = function () {
          reg.active.postMessage({ tipo: 'guardar-lib', url: OMR.URL_OPENCV });
          reg.active.postMessage({ tipo: 'comprobar' });
        };
        // Después de OpenCV: así no compiten por la conexión, y la página
        // ya terminó de cargar todos sus archivos.
        OMR.esperarOpenCV().then(pedir, pedir);
      })
      .catch(function (e) {
        console.warn('Sin Service Worker:', e);
        $('estadoOffline').classList.add('oculto');
      });

    // Pide al sistema que no borre los resultados si falta espacio.
    if (instalada && navigator.storage && navigator.storage.persist) navigator.storage.persist();
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (EN_PC) return;
    prepararInstalacion();
    prepararSinConexion();
  });
})();
