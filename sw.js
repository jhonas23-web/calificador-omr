/* =====================================================================
   sw.js — Service Worker: hace que la app funcione sin internet
   ---------------------------------------------------------------------
   Se queda entre la app y la red, y guarda dos cosas en el teléfono:

     1. Los archivos de la app (CACHE_APP): se sirven SIEMPRE desde la
        copia guardada, así abre al instante y sin conexión.
     2. OpenCV.js (CACHE_LIB): los ~3 MB se descargan una sola vez.

   ¿Y las actualizaciones? Cuando la app ya terminó de cargar, pide
   "comprobar". Se bajan los archivos publicados, se comparan con la copia
   y, si algo cambió, se reemplazan TODOS juntos y se avisa a la app para
   que ofrezca recargar. No hay que subir ningún número de versión a mano.

   Aquí nunca pasan fotos ni resultados: solo archivos del programa.
   ===================================================================== */

'use strict';

const CACHE_APP = 'omr-app-v1';
const CACHE_LIB = 'omr-lib-v1';

const ARCHIVOS = [
  'index.html',
  'plantilla.html',
  'style.css',
  'geometria.js',
  'xlsx.js',
  'omr.js',
  'omr-externa.js',
  'lectura.js',
  'almacen.js',
  'informe.js',
  'rapida.js',
  'camara.js',
  'app.js',
  'pwa.js',
  'manifest.webmanifest',
  'iconos/icono-180.png',
  'iconos/icono-192.png',
  'iconos/icono-512.png',
  'iconos/icono-adaptable-512.png'
];

const absoluta = function (ruta) { return new URL(ruta, self.registration.scope).href; };

/* -------------------------------------------------------------------
   Instalación y activación
   ------------------------------------------------------------------- */

self.addEventListener('install', function (e) {
  e.waitUntil((async function () {
    const cache = await caches.open(CACHE_APP);
    // Solo lo que falte. Si ya había una copia, NO se toca: la app puede
    // estar cargándose ahora mismo y mezclaría archivos viejos y nuevos.
    // De ponerla al día se encarga "comprobar".
    const faltan = [];
    for (const ruta of ARCHIVOS) {
      if (!await cache.match(absoluta(ruta))) faltan.push(ruta);
    }
    await cache.addAll(faltan.map(function (ruta) {
      return new Request(absoluta(ruta), { cache: 'reload' });
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', function (e) {
  e.waitUntil((async function () {
    // El dominio puede alojar otras páginas: solo borramos cachés nuestras.
    const nombres = await caches.keys();
    await Promise.all(nombres.filter(function (n) {
      return n.indexOf('omr-') === 0 && n !== CACHE_APP && n !== CACHE_LIB;
    }).map(function (n) { return caches.delete(n); }));
    await self.clients.claim();
  })());
});

/* -------------------------------------------------------------------
   Peticiones: primero la copia guardada, después la red
   ------------------------------------------------------------------- */

self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;

  const url = new URL(e.request.url);
  const propia = url.origin === self.location.origin;
  // Solo lo nuestro y OpenCV: el resto va directo a la red.
  if (!propia && url.hostname !== 'cdn.jsdelivr.net') return;

  e.respondWith((async function () {
    const cache = await caches.open(propia ? CACHE_APP : CACHE_LIB);
    // "…/calificador-omr/" y "…/calificador-omr/index.html" son lo mismo.
    const clave = url.href.split(/[?#]/)[0] === self.registration.scope
      ? absoluta('index.html')
      : e.request;
    const guardada = await cache.match(clave, { ignoreSearch: propia });
    return guardada || fetch(e.request);
  })());
});

/* -------------------------------------------------------------------
   Mensajes de la app (ver pwa.js)
   ------------------------------------------------------------------- */

self.addEventListener('message', function (e) {
  const msg = e.data || {};
  const responder = function (datos) { if (e.source) e.source.postMessage(datos); };

  if (msg.tipo === 'guardar-lib') {
    e.waitUntil(guardarLibreria(msg.url).then(
      function () { responder({ tipo: 'sin-conexion', ok: true }); },
      function () { responder({ tipo: 'sin-conexion', ok: false }); }
    ));
  }

  if (msg.tipo === 'comprobar') {
    e.waitUntil(comprobarNovedades().then(
      function (hay) { if (hay) responder({ tipo: 'version-nueva' }); },
      function () { /* sin conexión: seguimos con la copia guardada */ }
    ));
  }
});

/** Guarda OpenCV una sola vez, y descarta versiones anteriores. */
async function guardarLibreria(url) {
  const cache = await caches.open(CACHE_LIB);
  if (!await cache.match(url)) {
    // add() falla si la respuesta no es correcta: nunca se guarda un
    // archivo roto o una página de error en lugar de la librería.
    await cache.add(new Request(url, { mode: 'cors', credentials: 'omit' }));
  }
  for (const pet of await cache.keys()) {
    if (pet.url !== url) await cache.delete(pet);
  }
}

/** ¿Lo publicado es distinto de la copia? Si lo es, la actualiza entera. */
async function comprobarNovedades() {
  const cache = await caches.open(CACHE_APP);

  const nuevas = await Promise.all(ARCHIVOS.map(async function (ruta) {
    // 'no-cache' = preguntar al servidor si cambió, aunque haya copia.
    const resp = await fetch(absoluta(ruta), { cache: 'no-cache' });
    if (!resp.ok) throw new Error(ruta + ': ' + resp.status);
    return { ruta: ruta, resp: resp, bytes: new Uint8Array(await resp.clone().arrayBuffer()) };
  }));

  let cambio = false;
  for (const n of nuevas) {
    const vieja = await cache.match(absoluta(n.ruta));
    if (!vieja || !iguales(new Uint8Array(await vieja.arrayBuffer()), n.bytes)) {
      cambio = true;
      break;
    }
  }
  if (!cambio) return false;

  // Todas o ninguna: solo llegamos aquí si se descargaron TODAS bien.
  await Promise.all(nuevas.map(function (n) { return cache.put(absoluta(n.ruta), n.resp); }));
  return true;
}

function iguales(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
