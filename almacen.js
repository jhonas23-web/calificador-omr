/* =====================================================================
   almacen.js — Guarda las fotos de las hojas ya calificadas
   ---------------------------------------------------------------------
   Sirven para volver a abrir una hoja y corregirla otro día. Van en
   IndexedDB porque en localStorage solo caben ~5 MB (unas 30 fotos).

   Todo queda en este dispositivo. Si el navegador no deja usar IndexedDB
   (por ejemplo, en una ventana privada), se guardan en memoria y duran
   hasta que se cierre la página.

   Cada hoja: { id, examen, imagen: Blob JPEG, respuestas, posiciones,
                archivo, correcciones, calidad, formato }
   ===================================================================== */

(function (global) {
  'use strict';

  const ids = new Set();       // qué hojas tienen foto: se consulta al dibujar la tabla
  let memoria = null;          // Map de respaldo si no hay IndexedDB
  let base = null;

  const abierta = new Promise(function (resolver) {
    let pet;
    try { pet = indexedDB.open('omr_hojas', 1); } catch (e) { resolver(null); return; }
    pet.onupgradeneeded = function () { pet.result.createObjectStore('hojas', { keyPath: 'id' }); };
    pet.onsuccess = function () { resolver(pet.result); };
    pet.onerror = pet.onblocked = function () { resolver(null); };
  }).then(function (db) {
    base = db;
    if (!db) { memoria = new Map(); return undefined; }
    return operar('readonly', function (t) { return t.getAllKeys(); }).then(function (claves) {
      claves.forEach(function (k) { ids.add(k); });
    });
  }).catch(function (e) {
    console.warn('Sin IndexedDB, las fotos duran hasta cerrar la página:', e);
    base = null;
    memoria = new Map();
  });

  /** Ejecuta una operación y espera a que quede escrita de verdad en el disco. */
  function operar(modo, accion) {
    return new Promise(function (resolver, rechazar) {
      const tx = base.transaction('hojas', modo);
      const pet = accion(tx.objectStore('hojas'));
      tx.oncomplete = function () { resolver(pet && pet.result); };
      tx.onerror = tx.onabort = function () { rechazar(tx.error || new Error('No se pudo guardar la foto')); };
    });
  }

  function guardar(hoja) {
    return abierta.then(function () {
      if (memoria) { memoria.set(hoja.id, hoja); return undefined; }
      return operar('readwrite', function (t) { return t.put(hoja); });
    }).then(function () { ids.add(hoja.id); });
  }

  function leer(id) {
    return abierta.then(function () {
      if (memoria) return memoria.get(id) || null;
      return operar('readonly', function (t) { return t.get(id); }).then(function (h) { return h || null; });
    });
  }

  function borrar(lista) {
    return abierta.then(function () {
      lista.forEach(function (id) { ids.delete(id); });
      if (memoria) { lista.forEach(function (id) { memoria.delete(id); }); return undefined; }
      if (!lista.length) return undefined;
      return operar('readwrite', function (t) { lista.forEach(function (id) { t.delete(id); }); return null; });
    });
  }

  global.ALMACEN = {
    listo: abierta,
    tiene: function (id) { return ids.has(id); },
    guardar: guardar,
    leer: leer,
    borrar: borrar,
    ids: function () { return Array.from(ids); }
  };
})(window);
