/* =====================================================================
   xlsx.js — Generador mínimo de archivos Excel (.xlsx)
   ---------------------------------------------------------------------
   ¿Por qué no exportar CSV y ya está?

   Porque un CSV no lleva dentro ninguna información sobre CÓMO leerlo, así
   que Excel lo interpreta según la configuración regional de Windows:

     - El separador de columnas es el "separador de listas" del sistema:
       coma en unos países, punto y coma en otros. Si no coincide, TODA la
       fila cae en la columna A (que es justo lo que pasaba).
     - El separador decimal cambia igual. Con la configuración equivocada,
       "27.75" se lee como texto, o peor, como una fecha.

   Un .xlsx no tiene ese problema: es un formato binario donde un número es
   un número y las columnas están declaradas. Se abre igual en cualquier
   equipo, en cualquier idioma.

   Un .xlsx es, por dentro, un ZIP con varios XML. Aquí se construye a mano:
   no hace falta ninguna librería externa, y como no comprimimos (los ZIP
   admiten el modo "almacenado"), nos ahorramos implementar deflate.
   ===================================================================== */

(function (global) {
  'use strict';

  /* -------------------------------------------------------------------
     CRC-32 — la cabecera de cada archivo del ZIP lo exige
     ------------------------------------------------------------------- */
  const TABLA_CRC = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      c = TABLA_CRC[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /* -------------------------------------------------------------------
     Escritor de bytes que va creciendo solo
     ------------------------------------------------------------------- */
  function Buffer2() {
    this.b = [];
  }
  Buffer2.prototype.u8 = function (v) { this.b.push(v & 0xFF); };
  Buffer2.prototype.u16 = function (v) { this.u8(v); this.u8(v >>> 8); };
  Buffer2.prototype.u32 = function (v) { this.u16(v & 0xFFFF); this.u16((v >>> 16) & 0xFFFF); };
  Buffer2.prototype.bytes = function (arr) {
    for (let i = 0; i < arr.length; i++) this.b.push(arr[i]);
  };
  Buffer2.prototype.tam = function () { return this.b.length; };
  Buffer2.prototype.final = function () { return new Uint8Array(this.b); };

  const codificar = (function () {
    const enc = new TextEncoder();
    return function (s) { return enc.encode(s); };
  })();

  /**
   * zip — Empaqueta varios archivos en un ZIP sin comprimir.
   * @param {Array} archivos - [{nombre, datos:Uint8Array}]
   */
  function zip(archivos) {
    const out = new Buffer2();
    const centrales = [];

    archivos.forEach(function (f) {
      const nombre = codificar(f.nombre);
      const crc = crc32(f.datos);
      const offset = out.tam();

      // --- Cabecera local ---
      out.u32(0x04034b50);
      out.u16(20);          // versión necesaria
      out.u16(0);           // sin flags
      out.u16(0);           // método 0 = almacenado (sin comprimir)
      out.u16(0); out.u16(0);   // hora y fecha (irrelevantes aquí)
      out.u32(crc);
      out.u32(f.datos.length);  // tamaño comprimido = original
      out.u32(f.datos.length);
      out.u16(nombre.length);
      out.u16(0);           // sin campo extra
      out.bytes(nombre);
      out.bytes(f.datos);

      centrales.push({ nombre: nombre, crc: crc, tam: f.datos.length, offset: offset });
    });

    // --- Directorio central ---
    const inicioCD = out.tam();
    centrales.forEach(function (c) {
      out.u32(0x02014b50);
      out.u16(20); out.u16(20);
      out.u16(0); out.u16(0);
      out.u16(0); out.u16(0);
      out.u32(c.crc);
      out.u32(c.tam); out.u32(c.tam);
      out.u16(c.nombre.length);
      out.u16(0); out.u16(0);
      out.u16(0); out.u16(0);
      out.u32(0);
      out.u32(c.offset);
      out.bytes(c.nombre);
    });
    const tamCD = out.tam() - inicioCD;

    // --- Cierre ---
    out.u32(0x06054b50);
    out.u16(0); out.u16(0);
    out.u16(centrales.length); out.u16(centrales.length);
    out.u32(tamCD); out.u32(inicioCD);
    out.u16(0);

    return out.final();
  }

  /* -------------------------------------------------------------------
     Construcción del XML de la hoja
     ------------------------------------------------------------------- */

  /** Escapa lo que XML no admite en crudo. */
  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      // Los caracteres de control rompen el archivo y Excel lo da por corrupto.
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  }

  /** 0 -> A, 25 -> Z, 26 -> AA … */
  function columna(i) {
    let s = '';
    i = i + 1;
    while (i > 0) {
      const r = (i - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      i = Math.floor((i - 1) / 26);
    }
    return s;
  }

  /* -------------------------------------------------------------------
     Estilos
     ------------------------------------------------------------------- */

  /**
   * crearEstilos — Excel guarda los estilos en una lista aparte y cada celda
   * apunta a uno por su número. Aquí se piden por descripción,
   *   { negrita, cursiva, tam, color:'FFFFFF', fondo:'1F3864',
   *     alinear:'center', ajustar:true, borde:true, formato:'0.0%' }
   * y se reutiliza el número si ya se pidió uno igual.
   */
  function crearEstilos() {
    const fuentes = [], fondos = [], formatos = [], xfs = [], vistos = {};
    const indice = function (lista, xml) {
      const i = lista.indexOf(xml);
      return i >= 0 ? i : lista.push(xml) - 1;
    };

    function pedir(e) {
      e = e || {};
      const clave = JSON.stringify(e);
      if (vistos[clave] !== undefined) return vistos[clave];

      const fuente = indice(fuentes, '<font>' + (e.negrita ? '<b/>' : '') + (e.cursiva ? '<i/>' : '') +
        '<sz val="' + (e.tam || 10) + '"/>' + (e.color ? '<color rgb="FF' + e.color + '"/>' : '') +
        '<name val="Arial"/></font>');
      // Los fondos 0 y 1 son fijos en Excel; los nuestros empiezan en el 2.
      const fondo = e.fondo ? 2 + indice(fondos, '<fill><patternFill patternType="solid"><fgColor rgb="FF' +
        e.fondo + '"/></patternFill></fill>') : 0;
      // Los formatos propios empiezan en el 164.
      const formato = e.formato ? 164 + indice(formatos, esc(e.formato)) : 0;

      const alinear = '<alignment vertical="center"' + (e.alinear ? ' horizontal="' + e.alinear + '"' : '') +
        (e.ajustar ? ' wrapText="1"' : '') + '/>';
      xfs.push('<xf numFmtId="' + formato + '" fontId="' + fuente + '" fillId="' + fondo + '" borderId="' +
        (e.borde ? 1 : 0) + '" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" ' +
        'applyAlignment="1">' + alinear + '</xf>');
      vistos[clave] = xfs.length - 1;
      return vistos[clave];
    }
    pedir({});   // el estilo 0 es el de las celdas sin estilo

    function xml() {
      const lado = function (n) { return '<' + n + ' style="thin"><color rgb="FFD0D7DE"/></' + n + '>'; };
      return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        (formatos.length ? '<numFmts count="' + formatos.length + '">' + formatos.map(function (f, i) {
          return '<numFmt numFmtId="' + (164 + i) + '" formatCode="' + f + '"/>';
        }).join('') + '</numFmts>' : '') +
        '<fonts count="' + fuentes.length + '">' + fuentes.join('') + '</fonts>' +
        '<fills count="' + (fondos.length + 2) + '"><fill><patternFill patternType="none"/></fill>' +
        '<fill><patternFill patternType="gray125"/></fill>' + fondos.join('') + '</fills>' +
        '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>' +
        lado('left') + lado('right') + lado('top') + lado('bottom') + '<diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="' + xfs.length + '">' + xfs.join('') + '</cellXfs></styleSheet>';
    }
    return { pedir: pedir, xml: xml };
  }

  /**
   * hojaXML — Genera el XML de una hoja (ver `libro` para sus campos).
   *
   * Los textos van como "inlineStr" para no tener que mantener aparte la
   * tabla de cadenas compartidas que usa Excel normalmente: con unos cientos
   * de filas la diferencia de tamaño no importa y el código queda mucho más
   * simple.
   */
  function hojaXML(hoja, estilos, primera) {
    let x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>';   // al imprimir, todo el ancho en una página

    const cf = (hoja.congelar && hoja.congelar.filas) || 0;
    const cc = (hoja.congelar && hoja.congelar.columnas) || 0;
    x += '<sheetViews><sheetView showGridLines="0" workbookViewId="0"' + (primera ? ' tabSelected="1"' : '') + '>';
    if (cf || cc) {
      x += '<pane' + (cc ? ' xSplit="' + cc + '"' : '') + (cf ? ' ySplit="' + cf + '"' : '') +
        ' topLeftCell="' + columna(cc) + (cf + 1) + '" activePane="' +
        (cf && cc ? 'bottomRight' : (cf ? 'bottomLeft' : 'topRight')) + '" state="frozen"/>';
    }
    x += '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>';

    if (hoja.anchos && hoja.anchos.length) {
      x += '<cols>';
      hoja.anchos.forEach(function (w, i) {
        x += '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>';
      });
      x += '</cols>';
    }

    x += '<sheetData>';
    hoja.filas.forEach(function (fila, r) {
      const alto = hoja.altos && hoja.altos[r];
      x += '<row r="' + (r + 1) + '"' + (alto ? ' ht="' + alto + '" customHeight="1"' : '') + '>';
      fila.forEach(function (celda, c) {
        const conEstilo = celda !== null && typeof celda === 'object';
        const v = conEstilo ? celda.v : celda;
        const s = conEstilo && celda.e ? ' s="' + estilos.pedir(celda.e) + '"' : '';
        const ref = columna(c) + (r + 1);
        if (v === null || v === undefined || v === '') {
          if (s) x += '<c r="' + ref + '"' + s + '/>';   // vacía, pero con color
        } else if (typeof v === 'number' && isFinite(v)) {
          x += '<c r="' + ref + '"' + s + '><v>' + v + '</v></c>';
        } else {
          x += '<c r="' + ref + '" t="inlineStr"' + s + '><is><t xml:space="preserve">' +
               esc(v) + '</t></is></c>';
        }
      });
      x += '</row>';
    });
    x += '</sheetData>';

    if (hoja.fusiones && hoja.fusiones.length) {
      x += '<mergeCells count="' + hoja.fusiones.length + '">' + hoja.fusiones.map(function (f) {
        return '<mergeCell ref="' + columna(f.c0) + (f.f0 + 1) + ':' + columna(f.c1) + (f.f1 + 1) + '"/>';
      }).join('') + '</mergeCells>';
    }
    x += '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>' +
      '<pageSetup paperSize="9" orientation="' + (hoja.horizontal ? 'landscape' : 'portrait') + '" fitToWidth="1" fitToHeight="0"/>';
    return x + '</worksheet>';
  }

  /**
   * libro — Devuelve un Blob .xlsx listo para descargar.
   *
   * @param {Array} hojas - una entrada por pestaña:
   *   nombre      texto de la pestaña
   *   filas       matriz de celdas; cada celda es un valor, o { v: valor, e: estilo }
   *   anchos      ancho de cada columna
   *   altos       { indiceDeFila: alto }
   *   congelar    { filas, columnas } que quedan fijas al desplazarse
   *   fusiones    [{ f0, c0, f1, c1 }] celdas combinadas (desde 0)
   *   horizontal  true = se imprime apaisada
   */
  function libro(hojas) {
    const CAB = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const PAQ = 'http://schemas.openxmlformats.org/package/2006/';
    const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
    const estilos = crearEstilos();

    // Excel no admite más de 31 letras, ni estos símbolos, ni nombres repetidos.
    const usados = {};
    const nombres = hojas.map(function (h, i) {
      let n = String(h.nombre || 'Hoja ' + (i + 1)).replace(/[\[\]:*?\/\\]/g, ' ').slice(0, 31);
      if (usados[n.toLowerCase()]) n = n.slice(0, 27) + ' (' + (i + 1) + ')';
      usados[n.toLowerCase()] = true;
      return n;
    });
    const xmlHojas = hojas.map(function (h, i) { return hojaXML(h, estilos, i === 0); });

    const archivos = [
      ['[Content_Types].xml',
        CAB + '<Types xmlns="' + PAQ + 'content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="' + MIME + 'sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="' + MIME + 'styles+xml"/>' +
        hojas.map(function (_, i) {
          return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="' + MIME + 'worksheet+xml"/>';
        }).join('') + '</Types>'],
      ['_rels/.rels',
        CAB + '<Relationships xmlns="' + PAQ + 'relationships"><Relationship Id="rId1" Type="' + DOC +
        '/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ['xl/workbook.xml',
        CAB + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="' + DOC + '"><sheets>' +
        nombres.map(function (n, i) {
          return '<sheet name="' + esc(n) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
        }).join('') + '</sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels',
        CAB + '<Relationships xmlns="' + PAQ + 'relationships">' +
        hojas.map(function (_, i) {
          return '<Relationship Id="rId' + (i + 1) + '" Type="' + DOC + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
        }).join('') +
        '<Relationship Id="rId' + (hojas.length + 1) + '" Type="' + DOC + '/styles" Target="styles.xml"/></Relationships>'],
      ['xl/styles.xml', estilos.xml()]
    ].concat(xmlHojas.map(function (x, i) { return ['xl/worksheets/sheet' + (i + 1) + '.xml', x]; }));

    return new Blob([zip(archivos.map(function (a) { return { nombre: a[0], datos: codificar(a[1]) }; }))], {
      type: MIME + 'sheet'
    });
  }

  global.XLSX = { libro: libro };
})(window);
