/*!
 * linderos-gnss · core.js
 * Lógica sin DOM: lectura de TXT / CSV / XLS(X), agrupación por código,
 * orden de unión (según croquis), cálculo de áreas y generación de DXF / CSV.
 * Licencia: MIT
 */
(function (root) {
  'use strict';

  // Nombres de columna reconocidos (cabecera). Se pueden ampliar aquí.
  const ALIAS = {
    name: /^(nombre|name|id|punto|pto|pt|point)$/i,
    code: /^(c[oó]digo|code|capa|layer|descripci[oó]n|desc)$/i,
    N:    /^(n|norte|northing|y)$/i,
    E:    /^(e|este|easting|x)$/i,
    h:    /^(h|z|cota|elev|elevaci[oó]n|altura)$/i
  };
  // Orden por defecto cuando el archivo NO trae cabecera (igual al CSV de APKSURV)
  const ORDEN_DEFECTO = { name: 0, code: 1, N: 2, E: 3, h: 4 };

  // Sugerencias de tipo según el nombre de la capa (el usuario puede cambiarlo)
  const POLI_RE  = /lindero|predio|lote|casa|edif|pergol|fuente|kiosk|piscin|[áa]rea|constru|terreno|vivienda|bodega|cancha|techo/i;
  const LINEA_RE = /cerca|v[ií]a|camino|calle|muro|tuber|drenaje|l[ií]nea|borde|acera|grada|canal|cord[oó]n|cuneta/i;

  // Colores AutoCAD (índice ACI) para las capas
  const PALETA = [1, 3, 5, 6, 2, 4, 30, 140, 200, 250, 160, 210];

  /* ---------- utilidades ---------- */

  function limpiar(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/^\uFEFF/, '')
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .trim();
  }

  // Acepta 868072.68 y también 868072,68 (decimal con coma)
  function aNumero(v) {
    if (typeof v === 'number') return v;
    let s = limpiar(v).replace(/\s/g, '');
    if (s === '') return NaN;
    if (s.indexOf(',') >= 0 && s.indexOf('.') < 0) s = s.replace(',', '.');
    else s = s.replace(/,/g, '');
    return Number(s);
  }

  // Quita acentos y caracteres no ASCII (DXF R12 trabaja con ASCII/ANSI)
  function sinAcentos(s) {
    return String(s)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\x20-\x7E]/g, '_');
  }

  // Número del punto para etiquetas y para el orden de unión: PT12 -> "12", Base_0 -> "0"
  function numeroPunto(p) {
    const nombre = String(p.nombre || '');
    const m = nombre.match(/(\d+)\s*$/);
    return m ? String(Number(m[1])) : nombre;
  }

  function normalizarNumero(t) {
    const s = String(t).replace(/^[A-Za-z]+/, '').trim();   // PT12 -> 12
    return /^\d+$/.test(s) ? String(Number(s)) : s;
  }

  /* ---------- lectura ---------- */

  // Texto (TXT / CSV / TSV) -> filas de celdas. Detecta el separador.
  function textoAFilas(texto) {
    const lineas = String(texto)
      .replace(/^\uFEFF/, '')
      .split(/\r\n|\r|\n/)
      .filter(l => l.trim() !== '');
    if (!lineas.length) return [];

    const primera = lineas[0];
    const cuenta = c => primera.split(c).length - 1;
    let sep = [',', ';', '\t'].reduce((a, b) => (cuenta(b) > cuenta(a) ? b : a), ',');
    if (cuenta(sep) === 0) sep = /\s+/;   // TXT separado por espacios

    return lineas.map(l => l.split(sep).map(limpiar));
  }

  // Libro Excel (XLS / XLSX) -> filas. Requiere la librería SheetJS (XLSX) ya cargada.
  function libroAFilas(XLSX, datos) {
    const libro = XLSX.read(datos, { type: 'array' });
    const hoja = libro.Sheets[libro.SheetNames[0]];
    return XLSX.utils.sheet_to_json(hoja, { header: 1, raw: true, defval: '' });
  }

  function tipoColumna(texto) {
    const t = limpiar(texto);
    for (const k of ['name', 'code', 'N', 'E', 'h']) {
      if (ALIAS[k].test(t)) return k;
    }
    return null;
  }

  // Archivo sin cabecera: detecta qué es cada columna por su contenido.
  //  - columna numérica entera y primera  -> número / nombre del punto
  //  - numéricas grandes (>1000)          -> coordenadas: la primera es el Norte, la segunda el Este
  //  - numérica pequeña                   -> altura
  //  - texto                              -> descripción (código)
  // Sirve para: Nombre,Código,N,E,h  |  Número,N,E,h,Código  |  Nombre,N,E,h  |  etc.
  function detectarSinCabecera(filas) {
    const ncol = Math.max.apply(null, filas.map(f => f.length));
    const estad = [];
    for (let c = 0; c < ncol; c++) {
      let num = 0, tot = 0, suma = 0, enteros = 0;
      filas.forEach(f => {
        const v = limpiar(f[c]);
        if (v === '') return;
        tot++;
        const x = aNumero(f[c]);
        if (isFinite(x)) { num++; suma += Math.abs(x); if (Number.isInteger(x)) enteros++; }
      });
      estad.push({
        numerica: tot > 0 && num / tot > 0.9,
        media: num ? suma / num : 0,
        entera: tot > 0 && enteros === tot
      });
    }
    const mapa = {};
    // Columna 0 entera -> número del punto (no es coordenada)
    let inicio = 0;
    if (estad[0].numerica && estad[0].entera) { mapa.name = 0; inicio = 1; }
    const coords = [], alturas = [], textos = [];
    for (let c = inicio; c < ncol; c++) {
      const e = estad[c];
      if (e.numerica && e.media > 1000) coords.push(c);
      else if (e.numerica) alturas.push(c);
      else textos.push(c);
    }
    if (coords.length < 2) return Object.assign({}, ORDEN_DEFECTO);   // no se pudo detectar: formato de APKSURV
    mapa.N = coords[0];
    mapa.E = coords[1];
    if (alturas.length) mapa.h = alturas[0];
    if (mapa.name === undefined && textos.length) { mapa.name = textos[0]; textos.shift(); }
    if (textos.length) mapa.code = textos[0];
    return mapa;
  }

  // Filas -> puntos { nombre, codigo, N, E, h }
  function filasAPuntos(filas) {
    filas = filas.filter(f => f && f.some(c => limpiar(c) !== ''));
    if (!filas.length) throw new Error('El archivo está vacío.');

    const tipos = filas[0].map(tipoColumna);
    let mapa, inicio = 0;
    if (tipos.indexOf('N') >= 0 && tipos.indexOf('E') >= 0) {
      mapa = {};
      tipos.forEach((t, i) => { if (t && mapa[t] === undefined) mapa[t] = i; });
      inicio = 1;
    } else {
      mapa = detectarSinCabecera(filas);
    }
    if (mapa.N === undefined || mapa.E === undefined) {
      throw new Error('No encuentro las columnas N (norte) y E (este).');
    }

    const puntos = [], omitidos = [];
    filas.slice(inicio).forEach((f, i) => {
      const N = aNumero(f[mapa.N]);
      const E = aNumero(f[mapa.E]);
      if (!isFinite(N) || !isFinite(E)) { omitidos.push(i + inicio + 1); return; }
      const h = mapa.h !== undefined ? aNumero(f[mapa.h]) : NaN;
      const nombre = mapa.name !== undefined ? limpiar(f[mapa.name]) : '';
      puntos.push({
        orden: puntos.length,
        nombre: nombre || String(puntos.length + 1),
        codigo: mapa.code !== undefined ? limpiar(f[mapa.code]) : '',
        N: N,
        E: E,
        h: isFinite(h) ? h : null
      });
    });
    if (!puntos.length) throw new Error('No hay puntos con N y E válidos.');
    return { puntos: puntos, omitidos: omitidos, mapa: mapa, encabezado: inicio === 1 };
  }

  // Reconoce el orden de las columnas por su contenido (cuando el archivo no tiene encabezado):
  // texto -> código (C); enteros pequeños -> número de punto (P); dos columnas de coordenadas grandes
  // -> la de valor menor es norte (N) y la otra este (E); decimales entre 0 y 9000 -> altura (A).
  function detectarOrdenPorContenido(filas) {
    filas = filas.filter(f => f && f.some(x => limpiar(x) !== ''));
    const ncol = Math.max(...filas.map(f => f.length));
    const cols = [];
    for (let j = 0; j < ncol; j++) {
      const vals = filas.map(f => limpiar(f[j])).filter(v => v !== '');
      const nums = vals.map(v => aNumero(v)).filter(v => isFinite(v));
      const esNum = nums.length >= vals.length * 0.9 && nums.length > 0;
      cols.push({
        j: j, vals: vals, nums: nums, esNum: esNum,
        todosEnteros: esNum && nums.every(v => Number.isInteger(v)),
        media: esNum ? nums.reduce((t, v) => t + v, 0) / nums.length : NaN,
        min: esNum ? Math.min(...nums) : NaN, max: esNum ? Math.max(...nums) : NaN,
        decimales: vals.some(v => /[.,]\d/.test(v))
      });
    }
    const L = new Array(ncol).fill('-');
    // texto: código
    const texto = cols.filter(c => !c.esNum && c.vals.length);
    if (texto.length) L[texto[0].j] = 'C';
    // coordenadas: columnas numéricas grandes (más de 100000)
    const grandes = cols.filter(c => c.esNum && c.min > 100000 && c.decimales);
    if (grandes.length >= 2) {
      const [a, b] = grandes.slice().sort((x, y) => x.media - y.media);
      L[a.j] = 'N'; L[b.j] = 'E';
    }
    // altura: decimales entre 0 y 9000 que no sean coordenadas
    const alt = cols.filter(c => c.esNum && c.decimales && c.min >= 0 && c.max <= 9000 && L[c.j] === '-');
    if (alt.length) L[alt[0].j] = 'A';
    // número de punto: enteros pequeños (el primero de ellos)
    const ent = cols.filter(c => c.esNum && c.todosEnteros && L[c.j] === '-');
    if (ent.length) L[ent[0].j] = 'P';
    return L.join('');
  }

  // Orden de columnas dado con letras: P punto/nombre, N norte, E este, A altura,
  // C código, D descripción, - ignorar. Ej.: "PNEAC" = punto, norte, este, altura, código.
  function filasPorOrden(filas, letras, conEncabezado) {
    filas = filas.filter(f => f && f.some(c => limpiar(c) !== ''));
    if (!filas.length) throw new Error('El archivo está vacío.');
    const L = String(letras || '').toUpperCase().replace(/[^PNEACD-]/g, '');
    const col = {};
    for (let i = 0; i < L.length; i++) {
      const t = L[i];
      if (t === '-') continue;
      if (col[t] === undefined) col[t] = [];
      col[t].push(i);
    }
    if (col.N === undefined || col.E === undefined) throw new Error('El orden debe incluir N (norte) y E (este), por ejemplo PNEAC.');
    const inicio = conEncabezado ? 1 : 0;
    const puntos = [], omitidos = [];
    filas.slice(inicio).forEach((f, i) => {
      const N = aNumero(f[col.N[0]]), E = aNumero(f[col.E[0]]);
      if (!isFinite(N) || !isFinite(E)) { omitidos.push(i + inicio + 1); return; }
      const h = col.A ? aNumero(f[col.A[0]]) : NaN;
      const nombre = col.P ? limpiar(f[col.P[0]]) : '';
      const codigo = [...(col.C || []), ...(col.D || [])].map(k => limpiar(f[k])).filter(Boolean).join(' ');
      puntos.push({ orden: puntos.length, nombre: nombre || String(puntos.length + 1), codigo: codigo, N: N, E: E, h: isFinite(h) ? h : null });
    });
    if (!puntos.length) throw new Error('No hay puntos con N y E válidos.');
    const mapa = {};
    if (col.P) mapa.name = col.P[0];
    if (col.N) mapa.N = col.N[0];
    if (col.E) mapa.E = col.E[0];
    if (col.A) mapa.h = col.A[0];
    if (col.C || col.D) mapa.code = (col.C || col.D)[0];
    return { puntos: puntos, omitidos: omitidos, mapa: mapa, encabezado: !!conEncabezado };
  }

  // Letras de orden que corresponden a lo que detectó la app (para mostrarlas al usuario)
  function letrasDeMapa(mapa, ncol) {
    const letras = Array(ncol).fill('-');
    Object.keys(mapa).forEach(k => {
      const t = { name: 'P', N: 'N', E: 'E', h: 'A', code: 'C' }[k];
      if (t && mapa[k] !== undefined && mapa[k] < ncol) letras[mapa[k]] = t;
    });
    return letras.join('');
  }

  // Orden de los puntos por su número (1, 2, 3… y no por capas)
  function ordenarPuntos(puntos) {
    const num = p => { const m = String(p.nombre || '').match(/(\d+)\s*$/); return m ? Number(m[1]) : Infinity; };
    return puntos.slice().sort((a, b) => {
      const d = num(a) - num(b);
      if (d !== 0 && !isNaN(d)) return d;
      return (a.orden || 0) - (b.orden || 0);
    });
  }

  // Lee un DXF de AutoCAD (sección ENTITIES). Devuelve vértices seleccionables y líneas en E (X) y N (Y).
  function leerDXF(texto) {
    const L = String(texto).replace(/\r/g, '').split('\n');
    const pares = [];
    for (let i = 0; i + 1 < L.length; i += 2) pares.push([parseInt(L[i].trim(), 10), L[i + 1].trim()]);
    const ini = pares.findIndex(p => p[0] === 2 && p[1] === 'ENTITIES');
    if (ini < 0) throw new Error('El archivo no tiene la sección ENTITIES: revisa que sea un DXF de AutoCAD.');
    const ents = [];
    let cur = null;
    for (let k = ini + 1; k < pares.length; k++) {
      const [cod, val] = pares[k];
      if (cod === 0) {
        if (val === 'ENDSEC') break;
        cur = { tipo: val, g: [] };
        ents.push(cur);
      } else if (cur) cur.g.push([cod, val]);
    }
    const get = (g, cod) => { const x = g.find(p => p[0] === cod); return x ? x[1] : undefined; };
    const num = (g, cod) => parseFloat(get(g, cod));
    const capaDe = g => get(g, 8) || '0';
    const vertices = [], lineas = [], textos = [], circulos = [];
    const addV = (E, N, tipo, capa, etiqueta) => {
      if (isFinite(E) && isFinite(N)) vertices.push({ id: vertices.length, E: E, N: N, tipo: tipo, capa: capa, etiqueta: etiqueta || '' });
    };
    for (let k = 0; k < ents.length; k++) {
      const e = ents[k], capa = capaDe(e.g);
      if (e.tipo === 'POINT') {
        addV(num(e.g, 10), num(e.g, 20), 'Punto', capa);
      } else if (e.tipo === 'LINE') {
        const A = { E: num(e.g, 10), N: num(e.g, 20) }, B = { E: num(e.g, 11), N: num(e.g, 21) };
        lineas.push({ pts: [A, B], cerrada: false, capa: capa });
        addV(A.E, A.N, 'Línea', capa); addV(B.E, B.N, 'Línea', capa);
      } else if (e.tipo === 'LWPOLYLINE') {
        const pts = [];
        e.g.forEach(([cod, val]) => {
          if (cod === 10) pts.push({ E: parseFloat(val), N: NaN });
          else if (cod === 20 && pts.length) pts[pts.length - 1].N = parseFloat(val);
        });
        const cerrada = (num(e.g, 70) & 1) === 1;
        lineas.push({ pts: pts, cerrada: cerrada, capa: capa });
        pts.forEach(p => addV(p.E, p.N, 'Polilínea', capa));
      } else if (e.tipo === 'POLYLINE') {
        const pts = [];
        let j = k + 1;
        while (j < ents.length && ents[j].tipo !== 'SEQEND') {
          if (ents[j].tipo === 'VERTEX') pts.push({ E: num(ents[j].g, 10), N: num(ents[j].g, 20) });
          j++;
        }
        const cerrada = (num(e.g, 70) & 1) === 1;
        lineas.push({ pts: pts, cerrada: cerrada, capa: capa });
        pts.forEach(p => addV(p.E, p.N, 'Polilínea', capa));
        k = j;
      } else if (e.tipo === 'INSERT') {
        addV(num(e.g, 10), num(e.g, 20), 'Bloque', capa, get(e.g, 2) || '');
      } else if (e.tipo === 'CIRCLE' || e.tipo === 'ARC') {
        const C = { E: num(e.g, 10), N: num(e.g, 20) }, r = num(e.g, 40);
        if (isFinite(C.E) && isFinite(C.N)) circulos.push({ E: C.E, N: C.N, r: isFinite(r) ? r : 0, arco: e.tipo === 'ARC', capa: capa });
      } else if (e.tipo === 'TEXT' || e.tipo === 'MTEXT') {
        textos.push({ E: num(e.g, 10), N: num(e.g, 20), texto: get(e.g, 1) || '', capa: capa });
      }
    }
    if (!vertices.length && !lineas.length) throw new Error('No encontré puntos ni líneas en el plano.');
    return { vertices: vertices, lineas: lineas, textos: textos, circulos: circulos };
  }

  // Replanteo: distancia y rumbo (azimut, desde el Norte, sentido horario) desde la estación hasta el punto
  function replanteoDatos(estacion, destino) {
    const dE = destino.E - estacion.E, dN = destino.N - estacion.N;
    const dist = Math.hypot(dE, dN);
    let az = Math.atan2(dE, dN) * 180 / Math.PI;
    if (az < 0) az += 360;
    return { dE: dE, dN: dN, dist: dist, azimut: az };
  }

  // Puntos -> texto en el orden de letras dado (P, N, E, A, C, D). PNEZD = formato AutoCAD.
  function puntosATexto(puntos, letras, conEncabezado) {
    const L = String(letras || 'PNEAC').toUpperCase();
    const nombres = { P: 'Punto', N: 'Norte', E: 'Este', A: 'Altura', C: 'Codigo', D: 'Descripcion' };
    const fmt3 = v => (v === null || v === undefined || !isFinite(v)) ? '' : Number(v).toFixed(3);
    const lineas = [];
    if (conEncabezado) lineas.push([...L].map(t => nombres[t] || '').join(','));
    puntos.forEach(p => {
      const fila = [...L].map(t => {
        if (t === 'P') return String(p.nombre || '');
        if (t === 'N') return fmt3(p.N);
        if (t === 'E') return fmt3(p.E);
        if (t === 'A') return fmt3(p.h);
        if (t === 'C' || t === 'D') return String(p.codigo || '').replace(/[,;\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
        return '';
      });
      lineas.push(fila.join(','));
    });
    return lineas.join('\r\n') + '\r\n';
  }

  /* ---------- agrupación ---------- */

  // Orden numérico natural: PT2 < PT10
  function ordenar(puntos) {
    return puntos.slice().sort((a, b) =>
      a.nombre.localeCompare(b.nombre, 'es', { numeric: true, sensitivity: 'base' }) ||
      a.orden - b.orden);
  }

  function nombreCapa(codigo) {
    return (limpiar(codigo) || 'SIN_CODIGO').toUpperCase();
  }

  // Nombre del layer (capa DXF) a partir de la figura: ZV1 -> ZV, GR12 -> GR, CASA -> CASA
  function capaDeFigura(nombre) {
    const s = String(nombre).replace(/[\s_\-]*\d+$/, '');
    return s || nombre;
  }

  function tipoSugerido(nombre) {
    if (/fuente/i.test(nombre)) return 'circulo';
    if (POLI_RE.test(nombre)) return 'poligono';
    if (LINEA_RE.test(nombre)) return 'linea';
    return 'puntos';
  }

  // Cada código es una figura (ZV1, ZV2, C1…). Con la opción "separar" el layer
  // es el nombre sin número (ZV). Sin ella, cada código es su propio layer.
  function agrupar(puntos, opciones) {
    const separar = !!(opciones && opciones.quitarNumero);
    const mapa = new Map();
    puntos.forEach(p => {
      // Todos los códigos de vía (via, via1, via 2…) van a una sola capa VIA; lo mismo con linderos
      const k = /via/i.test(String(p.codigo || '')) ? 'VIA' : (/linder/i.test(String(p.codigo || '')) ? 'LINDERO' : nombreCapa(p.codigo));
      if (!mapa.has(k)) mapa.set(k, []);
      mapa.get(k).push(p);
    });
    return Array.from(mapa, ([nombre, pts]) => ({
      nombre: nombre,
      layer: separar ? capaDeFigura(nombre) : nombre,
      tipo: 'puntos',
      puntos: ordenar(pts),
      union: ''
    }));
  }

  /* ---------- orden de unión (croquis) ---------- */

  // Convierte el texto de unión en figuras.
  //  "1-2-3-4-1"       -> una figura (si es polígono, se cierra)
  //  "1-2-3; 5-6-7"    -> dos figuras separadas por ";"
  // Si la capa es "puntos", el orden de unión no se aplica.
  // Arco: curva suave que pasa por los puntos en orden (Catmull-Rom).
  // Si la lista se cierra (repite el primer número), la curva vuelve al inicio.
  function muestrearArco(pts, cerrada) {
    const n = pts.length;
    if (n < 2) return pts;
    const k = 12;
    const P = i => cerrada ? pts[((i % n) + n) % n] : pts[Math.max(0, Math.min(n - 1, i))];
    const mix = (a, b, c, d, t) => 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
    const out = [];
    const seg = cerrada ? n : n - 1;
    for (let q = 0; q < seg; q++) {
      const p0 = P(q - 1), p1 = P(q), p2 = P(q + 1), p3 = P(q + 2);
      for (let j = 0; j < k; j++) {
        const t = j / k;
        const h = (p1.h !== null && p1.h !== undefined && p2.h !== null && p2.h !== undefined) ? p1.h + (p2.h - p1.h) * t : null;
        out.push({ E: mix(p0.E, p1.E, p2.E, p3.E, t), N: mix(p0.N, p1.N, p2.N, p3.N, t), h: h });
      }
    }
    const fin = cerrada ? pts[0] : pts[n - 1];
    out.push({ E: fin.E, N: fin.N, h: fin.h });
    out.origen = pts;
    out.cerrada = cerrada;
    return out;
  }

  function figuras(capa) {
    if (capa.tipo === 'puntos' || !limpiar(capa.union)) {
      return { figs: [capa.puntos], avisos: [] };
    }
    const porNum = new Map();
    capa.puntos.forEach(p => {
      const k = normalizarNumero(numeroPunto(p));
      if (!porNum.has(k)) porNum.set(k, p);
    });

    const figs = [], avisos = [];
    String(capa.union).split(';').forEach(grupo => {
      const tokens = grupo.trim().split(/[\s,\-]+/).filter(Boolean);
      if (!tokens.length) return;
      const pts = [];
      tokens.forEach(t => {
        const p = porNum.get(normalizarNumero(t));
        if (p) pts.push(p);
        else avisos.push('No existe el punto ' + t);
      });
      // Si el último punto repite el primero, el polígono ya queda cerrado
      const cerrada = (capa.tipo === 'polilinea' || capa.tipo === 'poligono' || capa.tipo === 'arco') &&
        pts.length > 1 && pts[0] === pts[pts.length - 1];
      if (cerrada) pts.pop();
      pts.cerrada = cerrada;
      if (capa.tipo === 'arco') { if (pts.length) figs.push(muestrearArco(pts, cerrada)); return; }
      if (pts.length) figs.push(pts);
    });
    return { figs: figs, avisos: avisos };
  }

  /* ---------- geometría ---------- */

  function distancia(a, b) {
    return Math.hypot(b.E - a.E, b.N - a.N);
  }

  function perimetro(pts, cerrado) {
    let L = 0;
    for (let i = 0; i < pts.length - 1; i++) L += distancia(pts[i], pts[i + 1]);
    if (cerrado && pts.length > 2) L += distancia(pts[pts.length - 1], pts[0]);
    return L;
  }

  // Fórmula de Gauss (lazos). Se resta el primer punto para evitar errores
  // de redondeo con coordenadas grandes (p. ej. 1058864.29).
  function areaGauss(pts) {
    if (pts.length < 3) return 0;
    const x0 = pts[0].E, y0 = pts[0].N;
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      s += (a.E - x0) * (b.N - y0) - (b.E - x0) * (a.N - y0);
    }
    return Math.abs(s) / 2;
  }

  // Círculo que mejor se ajusta a los puntos (mínimos cuadrados).
  // Con 3 puntos no alineados es el círculo exacto que pasa por ellos.
  function ajusteCirculo(pts) {
    const n = pts.length;
    if (n < 3) return null;
    let mx = 0, my = 0;
    pts.forEach(p => { mx += p.E; my += p.N; });
    mx /= n; my /= n;
    let Suu = 0, Svv = 0, Suv = 0, Suuu = 0, Svvv = 0, Suvv = 0, Svuu = 0;
    pts.forEach(p => {
      const u = p.E - mx, v = p.N - my;
      Suu += u * u; Svv += v * v; Suv += u * v;
      Suuu += u * u * u; Svvv += v * v * v;
      Suvv += u * v * v; Svuu += v * u * u;
    });
    const D = (Suuu + Suvv) / 2, E = (Svvv + Svuu) / 2;
    const den = Suu * Svv - Suv * Suv;
    if (Math.abs(den) < 1e-9) return null;          // puntos alineados
    const uc = (D * Svv - Suv * E) / den;
    const vc = (Suu * E - Suv * D) / den;
    const r = Math.sqrt(uc * uc + vc * vc + (Suu + Svv) / n);
    const cx = mx + uc, cy = my + vc;
    let desv = 0;
    pts.forEach(p => { desv = Math.max(desv, Math.abs(Math.hypot(p.E - cx, p.N - cy) - r)); });
    return { cx: cx, cy: cy, r: r, desv: desv };
  }

  // Tolerancia aceptable de desviación de los puntos respecto al círculo
  function tolerancia(r) { return Math.max(0.05, 0.01 * r); }

  // Calcula sobre todas las figuras de la capa
  function calcular(capa) {
    const f = figuras(capa);
    const avisos = f.avisos.slice();
    const r = { n: 0, area: 0, ha: 0, perimetro: 0, longitud: 0, aviso: '' };
    f.figs.forEach(pts => {
      r.n += (pts.origen || pts).length;
      if (capa.tipo === 'circulo') {
        const c = ajusteCirculo(pts);
        if (!c) { avisos.push('Un círculo necesita 3 puntos no alineados'); return; }
        if (c.desv > tolerancia(c.r)) avisos.push('Puntos fuera del círculo (desviación máx. ' + c.desv.toFixed(2) + ' m)');
        r.area += Math.PI * c.r * c.r;
        r.perimetro += 2 * Math.PI * c.r;
        return;
      }
      if (capa.tipo === 'poligono' || (capa.tipo === 'polilinea' && pts.cerrada)) {
        if (pts.length < 3) avisos.push('Una figura tiene menos de 3 puntos');
        r.area += areaGauss(pts);
        r.perimetro += perimetro(pts, true);
      } else if (capa.tipo === 'polilinea' || capa.tipo === 'arco') {
        if (pts.length < 2) avisos.push('Una línea tiene menos de 2 puntos');
        r.longitud += perimetro(pts, !!pts.cerrada && capa.tipo === 'arco');
      } else if (capa.tipo === 'linea' || capa.tipo === 'borde') {
        if (pts.length < 2) avisos.push('Una línea tiene menos de 2 puntos');
        r.longitud += perimetro(pts, false);
      }
    });
    r.ha = r.area / 10000;
    r.aviso = avisos.join('; ');
    return r;
  }

  function extension(puntos) {
    if (!puntos || !puntos.length) return null;
    let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
    puntos.forEach(p => {
      if (p.E < minE) minE = p.E;
      if (p.E > maxE) maxE = p.E;
      if (p.N < minN) minN = p.N;
      if (p.N > maxN) maxN = p.N;
    });
    return { minE: minE, maxE: maxE, minN: minN, maxN: maxN, w: maxE - minE, h: maxN - minN };
  }

  // Croquis: una línea por figura, "NOMBRE / tipo / orden de unión" (también acepta |).
  // Los números pueden pertenecer a cualquier código. Líneas con # se ignoran.
  function croquis(texto, puntos) {
    const porNum = new Map();
    puntos.forEach(p => {
      const k = normalizarNumero(numeroPunto(p));
      if (!porNum.has(k)) porNum.set(k, p);
    });
    const capas = [], avisos = [];
    String(texto || '').split(/\r?\n/).forEach(linea => {
      const l = linea.trim();
      if (!l || l.charAt(0) === '#') return;
      const partes = l.split(/[\/|]/).map(x => x.trim());
      if (partes.length < 3 || !partes[0]) {
        avisos.push('Línea mal escrita (usa NOMBRE | tipo | orden): ' + l);
        return;
      }
      const nombre = partes[0].toUpperCase();
      const t = partes[1].toLowerCase();
      const tipo = t.indexOf('pun') === 0 || t === 'p' ? 'puntos'
        : t.indexOf('lin') === 0 || t === 'l' ? 'linea'
        : t.indexOf('cir') === 0 || t === 'c' ? 'circulo'
        : t.indexOf('bor') === 0 || t === 'b' ? 'borde'
        : t.indexOf('arc') === 0 || t.indexOf('cur') === 0 || t === 'a' ? 'arco'
        : 'polilinea';
      const union = partes.slice(2).join('/');
      const usados = [];
      union.split(';').forEach(g => {
        g.trim().split(/[\s,\-]+/).filter(Boolean).forEach(tok => {
          const p = porNum.get(normalizarNumero(tok));
          if (p) { if (usados.indexOf(p) < 0) usados.push(p); }
          else avisos.push('No existe el punto ' + tok + ' (' + nombre + ')');
        });
      });
      capas.push({ nombre: nombre, layer: capaDeFigura(nombre), tipo: tipo, puntos: usados, union: union, croquis: true });
    });
    return { capas: capas, avisos: avisos };
  }

  /* ---------- triangulación y curvas de nivel ---------- */

  // Triangulación de Delaunay (Bowyer–Watson). Devuelve triángulos [i, j, k] (índices de pts).
  function triangular(pts) {
    const n = pts.length;
    if (n < 3) return [];
    let mx = 0, my = 0;
    pts.forEach(p => { mx += p.E; my += p.N; });
    mx /= n; my /= n;
    const P = pts.map(p => ({ x: p.E - mx, y: p.N - my }));   // coordenadas locales (precisión)
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    P.forEach(p => {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    });
    const dm = Math.max(maxX - minX, maxY - minY) || 1;
    P.push({ x: 0, y: 20 * dm }, { x: -20 * dm, y: -20 * dm }, { x: 20 * dm, y: -20 * dm });

    function circ(i, j, k) {
      const a = P[i], b = P[j], c = P[k];
      const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
      if (Math.abs(d) < 1e-12) return { x: 0, y: 0, r: Infinity };
      const a2 = a.x * a.x + a.y * a.y, b2 = b.x * b.x + b.y * b.y, c2 = c.x * c.x + c.y * c.y;
      const x = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
      const y = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
      return { x: x, y: y, r: Math.hypot(a.x - x, a.y - y) };
    }
    const crear = (i, j, k) => ({ v: [i, j, k], cc: circ(i, j, k) });

    let tris = [crear(n, n + 1, n + 2)];
    for (let i = 0; i < n; i++) {
      const p = P[i];
      const malos = [], buenos = [];
      tris.forEach(t => {
        const d = Math.hypot(p.x - t.cc.x, p.y - t.cc.y);
        if (d < t.cc.r) malos.push(t); else buenos.push(t);
      });
      const aristas = new Map();
      malos.forEach(t => {
        const v = t.v;
        [[v[0], v[1]], [v[1], v[2]], [v[2], v[0]]].forEach(([u, w]) => {
          const k = u < w ? u + ',' + w : w + ',' + u;
          aristas.set(k, (aristas.get(k) || 0) + 1);
        });
      });
      const nuevos = [];
      aristas.forEach((cnt, k) => {
        if (cnt === 1) {
          const [u, w] = k.split(',').map(Number);
          nuevos.push(crear(u, w, i));
        }
      });
      tris = buenos.concat(nuevos);
    }
    return tris.filter(t => t.v[0] < n && t.v[1] < n && t.v[2] < n).map(t => t.v);
  }

  // Clave de punto para unir segmentos: redondeo a 0.1 mm; el +0 evita -0 frente a 0
  function claveP(p) { return (Math.round(p.E * 1e4) + 0) + ',' + (Math.round(p.N * 1e4) + 0); }

  // ¿Los segmentos ab y cd se cruzan (también si uno pasa justo por un extremo del otro)?
  function cruza(a, b, c, d) {
    const o = (p, q, r) => (q.E - p.E) * (r.N - p.N) - (q.N - p.N) * (r.E - p.E);
    const enSeg = (p, q, r) =>
      Math.min(p.E, q.E) - 1e-9 <= r.E && r.E <= Math.max(p.E, q.E) + 1e-9 &&
      Math.min(p.N, q.N) - 1e-9 <= r.N && r.N <= Math.max(p.N, q.N) + 1e-9;
    const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    if (d1 === 0 && enSeg(c, d, a)) return true;
    if (d2 === 0 && enSeg(c, d, b)) return true;
    if (d3 === 0 && enSeg(a, b, c)) return true;
    if (d4 === 0 && enSeg(a, b, d)) return true;
    return false;
  }

  // Cruce estricto: solo cuenta si las dos líneas se cruzan de verdad (no al tocarse en un extremo)
  function cruzaEstricto(a, b, c, d) {
    const o = (p, q, r) => (q.E - p.E) * (r.N - p.N) - (q.N - p.N) * (r.E - p.E);
    const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  }

  // Corte de esquinas (Chaikin): cada vuelta suaviza la línea. Los extremos de una curva abierta se mantienen.
  function chaikin(pts, cerrada) {
    const out = [];
    const mezcla = (A, B) => [
      { E: 0.75 * A.E + 0.25 * B.E, N: 0.75 * A.N + 0.25 * B.N },
      { E: 0.25 * A.E + 0.75 * B.E, N: 0.25 * A.N + 0.75 * B.N }
    ];
    if (cerrada) {
      const n = pts.length;
      for (let i = 0; i < n; i++) out.push(...mezcla(pts[i], pts[(i + 1) % n]));
      return out;
    }
    out.push({ E: pts[0].E, N: pts[0].N });
    for (let i = 0; i < pts.length - 1; i++) out.push(...mezcla(pts[i], pts[i + 1]));
    const u = pts[pts.length - 1];
    out.push({ E: u.E, N: u.N });
    return out;
  }

  // Suaviza una curva sin dejar que ninguna vuelta cruce un borde
  function suavizarLinea(pts, muros, vueltas) {
    if (pts.length < 3) return pts;
    const cerrada = Math.hypot(pts[0].E - pts[pts.length - 1].E, pts[0].N - pts[pts.length - 1].N) < 1e-3;
    let base = cerrada ? pts.slice(0, -1) : pts.slice();
    let actual = pts;
    for (let k = 0; k < vueltas; k++) {
      const nuevo = chaikin(base, cerrada);
      const seq = cerrada ? nuevo.concat([nuevo[0]]) : nuevo;
      let choca = false;
      for (let i = 0; i < seq.length - 1 && !choca; i++) {
        for (const m of muros) {
          if (cruzaEstricto(seq[i], seq[i + 1], m[0], m[1])) { choca = true; break; }
        }
      }
      if (choca) break;
      base = nuevo;
      actual = seq;
    }
    return actual;
  }

  // Clave de un triángulo (sus tres vértices por coordenadas, sin importar el orden)
  function claveTri(objs) { return objs.map(claveP).sort().join('|'); }

  // Aplica al resultado de la triangulación los triángulos borrados y los creados por el usuario.
  // ed = { eliminados: Set de claves, creados: [[{E,N}, {E,N}, {E,N}], ...] }
  function aplicarEdicionTri(tris, todos, ed) {
    const elim = ed.eliminados || new Set();
    const out = tris.filter(I => !elim.has(claveTri(I.map(i => todos[i]))));
    const porClave = new Map();
    todos.forEach((p, i) => porClave.set(claveP(p), i));
    (ed.creados || []).forEach(T => {
      if (elim.has(claveTri(T))) return;
      const I = T.map(p => porClave.get(claveP(p)));
      if (I.every(i => i !== undefined) && new Set(I).size === 3) out.push(I);
    });
    return out;
  }

  // Curvas de nivel.
  //  puntos:  todos los puntos (con altura h)
  //  bordes:  [{ pts: [punto, ...], cerrado: true/false }]
  // Un borde se interpola entre sus propios puntos (cada 1 m) y actúa como barrera:
  // ningún triángulo cruza el borde, así que las alturas de un lado no se mezclan
  // con las del otro, y las curvas terminan en el borde.
  function curvasNivel(puntos, equidistancia, bordes, opciones) {
    const eq = Number(equidistancia);
    const o = Object.assign({ suave: false, vueltas: 3 }, opciones || {});
    const pts = puntos.filter(p => p.h !== null && p.h !== undefined && isFinite(p.h));
    const res = { curvas: [], puntos: pts.length, sinAltura: puntos.length - pts.length, hMin: null, hMax: null };
    if (pts.length < 3 || !(eq > 0)) return res;

    let hMin = Infinity, hMax = -Infinity;
    pts.forEach(p => { hMin = Math.min(hMin, p.h); hMax = Math.max(hMax, p.h); });
    res.hMin = hMin; res.hMax = hMax;

    // Lista de puntos para la triangulación (incluye los puntos densificados del borde)
    const todos = pts.slice();
    const idx = new Map();
    todos.forEach((p, i) => idx.set(p, i));
    // Un mismo lugar (mismas coordenadas) no se repite en la triangulación
    const porClave = new Map();
    todos.forEach((p, i) => porClave.set(claveP(p), i));
    const indiceDe = p => {
      if (!idx.has(p)) {
        const k = claveP(p);
        if (porClave.has(k)) { idx.set(p, porClave.get(k)); }
        else { idx.set(p, todos.length); porClave.set(k, todos.length); todos.push(p); }
      }
      return idx.get(p);
    };

    const aristasMuro = new Set();   // "i,j" de aristas que forman parte de un borde
    const vertMuro = new Set();      // índices de los puntos que forman el borde
    const muros = [];                // segmentos de borde (para detectar triángulos que lo cruzan)
    (bordes || []).forEach(b => {
      const v = b.pts;
      if (!v || v.length < 2) return;
      if (v.some(p => !p || p.h === null || p.h === undefined || !isFinite(p.h))) return;  // borde sin alturas: se omite
      const n = b.cerrado ? v.length : v.length - 1;
      for (let q = 0; q < n; q++) {
        const A = v[q], B = v[(q + 1) % v.length];
        if (A === B) continue;
        // Cortes exactos: en cada tramo, el punto donde pasa cada curva pedida (múltiplo de la equidistancia)
        const cortes = [];
        if (B.h !== A.h) {
          const h0 = Math.min(A.h, B.h), h1 = Math.max(A.h, B.h);
          for (let m = Math.ceil(h0 / eq); m * eq <= h1; m++) {
            const L = m * eq;
            const t = (L - A.h) / (B.h - A.h);
            if (t <= 1e-9 || t >= 1 - 1e-9) continue;   // coincide con un vértice (ya existe)
            cortes.push({ t: t, h: L });
          }
          cortes.sort((x, y) => x.t - y.t);
        }
        const secuencia = cortes
          .map(c => ({ E: A.E + c.t * (B.E - A.E), N: A.N + c.t * (B.N - A.N), h: c.h }))
          .concat([B]);
        let anterior = indiceDe(A);
        secuencia.forEach(obj => {
          const actual = indiceDe(obj);
          aristasMuro.add(Math.min(anterior, actual) + ',' + Math.max(anterior, actual));
          vertMuro.add(anterior); vertMuro.add(actual);
          muros.push([todos[anterior], todos[actual]]);
          anterior = actual;
        });
      }
    });

    // Líneas de quiebre: se añaden puntos cada 1 m a lo largo de la línea, con la altura
    // interpolada. La triangulación sigue la línea y las curvas cambian de dirección en ella.
    (o.quiebres || []).forEach(q => {
      for (let s = 0; s < q.length - 1; s++) {
        const A = q[s], B = q[s + 1];
        if (A.h === null || A.h === undefined || B.h === null || B.h === undefined) continue;
        const L = Math.hypot(B.E - A.E, B.N - A.N);
        const k = Math.max(1, Math.ceil(L / 1.0));
        for (let j = 1; j <= k; j++) {
          const t = j / k;
          const obj = j === k ? B : { E: A.E + t * (B.E - A.E), N: A.N + t * (B.N - A.N), h: A.h + t * (B.h - A.h) };
          indiceDe(obj);
        }
        indiceDe(A);
      }
    });

    // Triángulos que no cruzan ningún borde (con la edición de triángulos del usuario)
    let triBase = triangular(todos);
    if (o.triEdit) triBase = aplicarEdicionTri(triBase, todos, o.triEdit);
    const tris = triBase.filter(([i, j, k]) => {
      const T = [i, j, k];
      for (let e = 0; e < 3; e++) {
        const a = T[e], b = T[(e + 1) % 3];
        const clave = a < b ? a + ',' + b : b + ',' + a;
        if (aristasMuro.has(clave)) continue;          // arista del borde: permitida (el borde termina la curva)
        const ta = todos[a], tb = todos[b];
        for (const m of muros) {
          // Aristas que comparten un vértice con el borde no cuentan como cruce
          if (m[0] === ta || m[0] === tb || m[1] === ta || m[1] === tb) continue;
          if (cruza(ta, tb, m[0], m[1])) return false;
        }
      }
      return true;
    });

    const porNivel = new Map();   // m (múltiplo de eq) -> [[cruce, cruce], ...]
    tris.forEach((I, t) => {
      const T = I.map(i => todos[i]);
      const tmin = Math.min(T[0].h, T[1].h, T[2].h);
      const tmax = Math.max(T[0].h, T[1].h, T[2].h);
      for (let m = Math.ceil(tmin / eq); m * eq <= tmax; m++) {
        // Nivel desplazado 1e-7 veces la equidistancia: ningún vértice queda justo sobre la curva
        const L = m * eq + eq * 1e-7;
        const cruces = [];
        for (let e = 0; e < 3; e++) {
          const f = (e + 1) % 3;
          const lo = I[e] < I[f] ? e : f, hi = I[e] < I[f] ? f : e;
          const a = T[lo], b = T[hi];
          let ha = a.h - L, hb = b.h - L;
          if ((ha < 0) !== (hb < 0)) {
            const tt = ha / (ha - hb);
            const pt = { E: a.E + tt * (b.E - a.E), N: a.N + tt * (b.N - a.N) };
            const clave = I[lo] < I[hi] ? I[lo] + ',' + I[hi] : I[hi] + ',' + I[lo];
            // En un borde, cada lado tiene su propia clave: la curva termina allí.
            // Cruces justo en un vértice del borde también se separan por lado.
            const enBorde = aristasMuro.has(clave) ||
              (vertMuro.has(I[lo]) && tt < 1e-3) || (vertMuro.has(I[hi]) && tt > 1 - 1e-3);
            pt.k = enBorde ? 'M' + t + '_' + e : claveP(pt);
            cruces.push(pt);
          }
        }
        if (cruces.length === 2 && cruces[0].k !== cruces[1].k &&
            Math.hypot(cruces[0].E - cruces[1].E, cruces[0].N - cruces[1].N) > 1e-9) {
          if (!porNivel.has(m)) porNivel.set(m, []);
          porNivel.get(m).push(cruces);
        }
      }
    });

    porNivel.forEach((segs, m) => {
      const adj = new Map();
      segs.forEach((s, i) => s.forEach((p, end) => {
        if (!adj.has(p.k)) adj.set(p.k, []);
        adj.get(p.k).push({ i: i, end: end });
      }));
      const usado = segs.map(() => false);
      const extender = (linea, alFinal) => {
        for (;;) {
          const p = alFinal ? linea[linea.length - 1] : linea[0];
          const cand = (adj.get(p.k) || []).find(x => !usado[x.i]);
          if (!cand) break;
          usado[cand.i] = true;
          const otro = segs[cand.i][cand.end === 0 ? 1 : 0];
          if (alFinal) linea.push(otro); else linea.unshift(otro);
        }
      };
      const lineas = [];
      segs.forEach((s, i) => {
        if (usado[i]) return;
        usado[i] = true;
        const linea = [s[0], s[1]];
        extender(linea, true);
        extender(linea, false);
        const suave = o.suave ? suavizarLinea(linea, muros, o.vueltas) : linea;
        const mid = suave[Math.floor(suave.length / 2)];
        lineas.push({ pts: suave, etiqueta: { E: mid.E, N: mid.N } });
      });
      res.curvas.push({ nivel: m * eq, lineas: lineas });
    });
    res.triangulos = tris.map(I => I.map(i => todos[i]));
    res.curvas.sort((a, b) => a.nivel - b.nivel);
    return res;
  }

  /* ---------- DXF (AutoCAD R12, ASCII) ---------- */

  function nombreLayerDXF(nombre, usados) {
    const base = sinAcentos(nombre)
      .replace(/[<>\/\\":;?*|=`,]/g, '_')
      .replace(/\s+/g, '_')
      .toUpperCase()
      .slice(0, 255) || 'CAPA';
    let nombreFinal = base, k = 2;
    while (usados.has(nombreFinal)) nombreFinal = base + '_' + (k++);
    usados.add(nombreFinal);
    return nombreFinal;
  }

  // Símbolos básicos para bloques (en metros). Si el bloque ya existe en tu dibujo de AutoCAD,
  // se usa el de tu biblioteca; estas definiciones solo se crean si el nombre no existe.
  const BLOQUES_BASICOS = {
    ARBOL:  [['C', 0, 0, 1.5], ['C', 0, 0, 0.3]],
    MUEBLE: [['L', -0.5, -0.3, 0.5, -0.3], ['L', 0.5, -0.3, 0.5, 0.3], ['L', 0.5, 0.3, -0.5, 0.3], ['L', -0.5, 0.3, -0.5, -0.3]],
    POSTE:  [['C', 0, 0, 0.3]],
    BANCA:  [['L', -1, -0.25, 1, -0.25], ['L', 1, -0.25, 1, 0.25], ['L', 1, 0.25, -1, 0.25], ['L', -1, 0.25, -1, -0.25]]
  };

  // capas: [{ nombre, layer, tipo, puntos, union, bloque }] -> texto DXF (un layer por nombre común)
  // DXF de líneas y textos por capa (perfil longitudinal y secciones transversales).
  // capasL: [{ nombre, color, lineas: [[{E,N}, ...], ...], textos: [{E,N,h,texto}] }]
  function generarDXFLineas(capasL, opciones) {
    const off = (opciones && opciones.capasOff) || new Set();
    const L = [];
    const par = (cod, val) => { L.push(String(cod)); L.push(String(val)); };
    const num = v => Number(v).toFixed(4);
    const usados = new Set();
    const mapa = new Map();
    capasL.forEach(c => mapa.set(c, nombreLayerDXF(c.nombre, usados)));
    par(0, 'SECTION'); par(2, 'HEADER'); par(9, '$INSUNITS'); par(70, 6); par(0, 'ENDSEC');
    par(0, 'SECTION'); par(2, 'TABLES');
    par(0, 'TABLE'); par(2, 'LAYER'); par(70, capasL.length + 1);
    par(0, 'LAYER'); par(2, '0'); par(70, 0); par(62, 7); par(6, 'CONTINUOUS');
    capasL.forEach(c => { par(0, 'LAYER'); par(2, mapa.get(c)); par(70, 0); par(62, off.has(mapa.get(c)) ? -(c.color || 7) : (c.color || 7)); par(6, 'CONTINUOUS'); });
    par(0, 'ENDTAB'); par(0, 'ENDSEC');
    par(0, 'SECTION'); par(2, 'ENTITIES');
    capasL.forEach(c => {
      const ly = mapa.get(c);
      c.lineas.forEach(pts => {
        if (pts.length < 2) return;
        par(0, 'POLYLINE'); par(8, ly); par(66, 1); par(10, '0'); par(20, '0'); par(30, '0');
        pts.forEach(p => { par(0, 'VERTEX'); par(8, ly); par(10, num(p.E)); par(20, num(p.N)); par(30, '0'); });
        par(0, 'SEQEND'); par(8, ly);
      });
      (c.textos || []).forEach(t => {
        par(0, 'TEXT'); par(8, ly); par(10, num(t.E)); par(20, num(t.N)); par(30, '0');
        par(40, num(t.h || 1)); par(1, sinAcentos(String(t.texto)));
      });
    });
    par(0, 'ENDSEC'); par(0, 'EOF');
    return L.join('\r\n') + '\r\n';
  }

  // Script de AutoCAD (.scr): crea las capas, dibuja cada punto con su señal y su texto.
  // Se ejecuta con el comando SCRIPT en cualquier dibujo (no depende de la plantilla ni de PDMODE).
  // Opciones: alturaPuntos, senal ('cruz' | 'punto' | 'ninguna'), tamSenal, etiquetasPuntos (número),
  // alturasPuntos (altura), descripcion (código/descripción en el texto).
  // Script de AutoCAD (.scr): mismas capas que el DXF (PUNTOS, NUMEROS, DESCRIPCION, ALTURA y las líneas).
  // Las capas apagadas se apagan con el comando OFF.
  function generarSCR(capas, opciones) {
    const o = Object.assign({ alturaPuntos: 0.5, senal: 'cruz', tamSenal: 0.5, etiquetasPuntos: true,
                              alturasPuntos: false, descripcion: true, capasOff: null }, opciones || {});
    const f = v => Number(v).toFixed(3);
    const usados = new Set(['0']);
    const off = o.capasOff || new Set();
    const capasPts = capas.filter(c => c.tipo === 'puntos' && c.puntos && c.puntos.length);
    const hayPuntos = capasPts.some(c => !c.comoLinea);
    const lyPts = hayPuntos ? nombreLayerDXF('PUNTOS', usados) : null;
    const lyNum = hayPuntos ? nombreLayerDXF('NUMEROS', usados) : null;
    const lyDesc = hayPuntos ? nombreLayerDXF('DESCRIPCION', usados) : null;
    const lyAlt = hayPuntos ? nombreLayerDXF('ALTURA', usados) : null;
    const lineasCapa = new Map();
    capasPts.filter(c => c.comoLinea).forEach(c => lineasCapa.set(c, nombreLayerDXF(c.layerDXF || c.layer || c.nombre, usados)));
    const lin = ['; Linderos GNSS: puntos y líneas', '; Para usarlo: en AutoCAD escribe SCRIPT y elige este archivo.'];
    const defCapa = (nombre, color) => {
      lin.push('-LAYER'); lin.push('M'); lin.push(nombre); lin.push('');
      lin.push('-LAYER'); lin.push('C'); lin.push(String(color)); lin.push(nombre); lin.push('');
      if (off.has(nombre)) { lin.push('-LAYER'); lin.push('OFF'); lin.push(nombre); lin.push(''); }
    };
    if (hayPuntos) { defCapa(lyPts, 7); defCapa(lyNum, 2); defCapa(lyDesc, 3); defCapa(lyAlt, 4); }
    lineasCapa.forEach(n => defCapa(n, 3));
    let actual = null;
    const pon = n => { if (n !== actual) { lin.push('-LAYER'); lin.push('S'); lin.push(n); lin.push(''); actual = n; } };
    const texto = (n, x, y, s, alt) => { pon(n); lin.push('TEXT'); lin.push(f(x) + ',' + f(y)); lin.push(f(alt)); lin.push('0'); lin.push(sinAcentos(String(s))); };
    if (o.senal === 'punto') { lin.push('PDMODE'); lin.push('0'); lin.push('PDSIZE'); lin.push(f(o.tamSenal)); }
    capasPts.forEach(c => {
      if (c.comoLinea) {
        pon(lineasCapa.get(c));
        lin.push('PLINE'); c.puntos.forEach(p => lin.push(f(p.E) + ',' + f(p.N))); lin.push('');
        return;
      }
      c.puntos.forEach(p => {
        const Z = (p.h === null || p.h === undefined) ? 0 : p.h;
        pon(lyPts);
        if (o.senal === 'cruz') {
          const t = o.tamSenal / 2;
          lin.push('LINE'); lin.push(f(p.E - t) + ',' + f(p.N)); lin.push(f(p.E + t) + ',' + f(p.N)); lin.push('');
          lin.push('LINE'); lin.push(f(p.E) + ',' + f(p.N - t)); lin.push(f(p.E) + ',' + f(p.N + t)); lin.push('');
        } else if (o.senal === 'punto') {
          lin.push('POINT'); lin.push(f(p.E) + ',' + f(p.N) + ',' + f(Z)); lin.push('');
        }
        const ha = o.alturaPuntos, x0 = p.E + ha * 0.5, y0 = p.N + ha * 0.5;
        if (o.etiquetasPuntos) texto(lyNum, x0, y0, numeroPunto(p), ha);
        if (o.descripcion && p.codigo) texto(lyDesc, x0, y0 - ha * 1.4, String(p.codigo).replace(/\s+/g, ' ').trim(), ha);
        if (o.alturasPuntos) texto(lyAlt, x0, y0 - ha * 2.8, f(Z), ha);
      });
    });
    lin.push('ZOOM'); lin.push('E'); lin.push('');
    return lin.join('\r\n') + '\r\n';
  }

  // Altura del terreno en una abscisa (interpolación lineal entre los datos del perfil)
  function alturaEnAbscisa(datos, s) {
    const v = datos.filter(d => d.h !== null && isFinite(d.h));
    if (!v.length) return null;
    if (s <= v[0].s) return v[0].h;
    if (s >= v[v.length - 1].s) return v[v.length - 1].h;
    for (let i = 0; i < v.length - 1; i++) {
      const a = v[i], b = v[i + 1];
      if (s >= a.s && s <= b.s) return b.s === a.s ? a.h : a.h + (b.h - a.h) * (s - a.s) / (b.s - a.s);
    }
    return null;
  }

  // Hoja del perfil longitudinal: marco, ejes de cota y de abscisas, perfil, cota de diseño y títulos.
  // La hoja se dibuja en milímetros de papel (A3 horizontal), en metros para el DXF.
  // opc: { datos: [{s, h}], longitud, cota, escH, escV, pasoCota, pasoEst, titulo, capasOff }
  // Perfil longitudinal: malla de cotas y abscisas, línea de terreno, cota de diseño y tabla
  // inferior con la cota del terreno y la cota de diseño en cada abscisa.
  // opc: { datos:[{s,h}], longitud, cota, escH, escV, pasoCota, pasoEst, titulo, factor }
  function perfilCapas(opc) {
    const k = opc.factor > 0 ? opc.factor : 1, M = 0.001 * k;
    const escH = opc.escH > 0 ? opc.escH : 500, escV = opc.escV > 0 ? opc.escV : 100;
    const pc = opc.pasoCota > 0 ? opc.pasoCota : 1, pe = opc.pasoEst > 0 ? opc.pasoEst : 20;
    const L = opc.longitud, cota = (opc.cota === null || opc.cota === undefined) ? null : opc.cota;
    const razante = (opc.razante && opc.razante.length >= 2) ? opc.razante : null;
    const W = 420, Hh = 297, ALT = 2.5, FILA = 8;
    const hs = opc.datos.filter(d => d.h !== null && isFinite(d.h)).map(d => d.h)
      .concat(cota !== null ? [cota] : []).concat(razante ? razante.map(p => p.h) : []);
    const hBase = Math.floor(Math.min(...hs) / pc) * pc - pc, hTop = Math.ceil(Math.max(...hs) / pc) * pc + pc;
    const altoPerfil = (hTop - hBase) * 1000 / escV;
    const x0 = 72;
    const y0 = Math.max(90, Math.min(190, (Hh - altoPerfil) / 2 + 35));
    const X = s => x0 + s * 1000 / escH, Y = h => y0 + (h - hBase) * 1000 / escV;
    const P = (x, y) => ({ E: x * M, N: y * M });
    const linea = pts => pts.map(p => P(p[0], p[1]));
    const xFin = X(L);
    const peDib = pe * 1000 / escH >= 14 ? pe : Math.ceil(14 * escH / 1000 / pe) * pe;   // separación mínima en papel
    const estaciones = []; for (let s = 0; s <= L + 1e-9; s += peDib) estaciones.push(s);
    // la última abscisa (el final del eje) solo se pone si no se encima con la anterior
    if (L - estaciones[estaciones.length - 1] >= peDib * 0.5) estaciones.push(L);
    const st = s => { const km = Math.floor(s / 1000), m = Math.round(s - km * 1000); return km + '+' + String(m).padStart(3, '0'); };
    const malla = [], marcos = [], txt = [], tabla = [], terreno = [], raz = [];
    marcos.push(linea([[0, 0], [W, 0], [W, Hh], [0, Hh], [0, 0]]));
    marcos.push(linea([[10, 10], [W - 10, 10], [W - 10, Hh - 10], [10, Hh - 10], [10, 10]]));
    for (let h = Math.ceil(hBase / pc) * pc; h <= hTop + 1e-9; h += pc) {
      malla.push(linea([[x0, Y(h)], [xFin, Y(h)]]));
      txt.push({ E: (x0 - 14) * M, N: (Y(h) - 1) * M, h: ALT * M, texto: h.toFixed(pc < 1 ? 2 : 0) });
    }
    estaciones.forEach(s => malla.push(linea([[X(s), Y(hBase)], [X(s), Y(hTop)]])));
    const pts = opc.datos.filter(d => d.h !== null && isFinite(d.h)).map(d => [X(d.s), Y(d.h)]);
    if (pts.length >= 2) terreno.push(linea(pts));
    if (razante) raz.push(linea(razante.map(p => [X(p.s), Y(p.h)])));
    const filas = [{ n: 'ABSCISA (m)', f: null }, { n: 'COTA TERRENO (m)', f: s => alturaEnAbscisa(opc.datos, s) }];
    if (razante) filas.push({ n: 'COTA RAZANTE (m)', f: s => alturaEnAbscisa(razante, s) });
    if (cota !== null) filas.push({ n: 'COTA DISEÑO (m)', f: () => cota });
    const yFila = i => y0 - 14 - i * FILA;
    filas.forEach((fila, i) => {
      tabla.push(linea([[x0, yFila(i) + FILA / 2], [xFin, yFila(i) + FILA / 2]]));
      txt.push({ E: (x0 - 4 - 0) * M, N: (yFila(i) - 1) * M, h: ALT * M, texto: '' });
      txt.push({ E: 12 * M, N: (yFila(i) - 1) * M, h: ALT * M, texto: fila.n });
      estaciones.forEach(s => {
        const v = fila.f ? fila.f(s) : null;
        txt.push({ E: (X(s) - 4) * M, N: (yFila(i) - 1) * M, h: ALT * M,
          texto: fila.f === null ? st(s) : (v === null || v === undefined ? '-' : v.toFixed(2)) });
      });
    });
    tabla.push(linea([[x0, yFila(filas.length) + FILA / 2], [xFin, yFila(filas.length) + FILA / 2]]));
    const cotaLinea = cota !== null ? [linea([[x0, Y(cota)], [xFin, Y(cota)]])] : [];
    const titulos = [
      { E: 20 * M, N: 282 * M, h: 5 * M, texto: opc.titulo || 'PERFIL LONGITUDINAL' },
      { E: 20 * M, N: 274 * M, h: 3 * M, texto: 'Escala H 1:' + escH + '  Escala V 1:' + escV + '  Longitud ' + L.toFixed(2) + ' m' +
        (cota !== null ? '  Cota de diseño ' + cota.toFixed(2) + ' m' : '') + (razante ? '  Razante dibujada' : '') },
      { E: (x0 - 14) * M, N: (Y(hTop) + 4) * M, h: ALT * M, texto: 'COTA (m)' }
    ];
    if (xFin > W - 20) titulos.push({ E: 20 * M, N: 266 * M, h: 3 * M, texto: 'AVISO: el perfil no cabe en A3 a esta escala. Usa una escala menor (ej. 1:1000).' });
    return [
      { nombre: 'PERFIL_MARCO', color: 7, lineas: marcos, textos: [] },
      { nombre: 'PERFIL_MALLA', color: 8, lineas: malla, textos: [] },
      { nombre: 'PERFIL_TERRENO', color: 3, lineas: terreno, textos: [] },
      { nombre: 'PERFIL_RAZANTE', color: 1, lineas: raz, textos: [] },
      { nombre: 'PERFIL_DISENO', color: 1, lineas: cotaLinea, textos: [] },
      { nombre: 'PERFIL_TABLA', color: 8, lineas: tabla, textos: [] },
      { nombre: 'PERFIL_TEXTOS', color: 7, lineas: [], textos: txt.filter(t => t.texto !== '').concat(titulos) }
    ];
  }

  // Secciones transversales: una por recuadro, con eje, cota de diseño, cota del terreno
  // y abscisas (distancia al eje) como un perfil.
  // opc: { secciones:[{s, perfil:[{d,h}], areaCorte, areaRelleno}], semi, esc, pasoCota, cota, intervalo, factor, titulo }
  function seccionesCapas(opc) {
    const k = opc.factor > 0 ? opc.factor : 1, M = 0.001 * k;
    const esc = opc.esc > 0 ? opc.esc : 200, pc = opc.pasoCota > 0 ? opc.pasoCota : 1;
    const paso = 1;                                              // abscisas cada 1 m a lado y lado
    const W = 420, ALT = 1.8, FILA = 7;
    const anchoMM = 2 * opc.semi * 1000 / esc + 30;
    // separación de las abscisas: la mínima que deja los textos sin encimarse (≥ 12 mm de papel)
    let stepAbs = 1; while (stepAbs * 1000 / esc < 12) stepAbs += 1;
    const pasoAbs = (opc.pasoAbs > 0 && opc.pasoAbs * 1000 / esc >= 12) ? opc.pasoAbs : stepAbs;
    const ML = {}; const add = (n, linea) => { (ML[n] = ML[n] || []).push(linea); };
    const txt = [];
    let x = 15, yTop = 285, alturaFila = 0;
    opc.secciones.forEach(sec => {
      const cotaSec = (sec.cota !== undefined && sec.cota !== null) ? sec.cota : (opc.cota === undefined ? null : opc.cota);
      const dis = sec.diseno ? sec.diseno.filter(p => p.h !== null) : [];
      const hs = sec.perfil.filter(p => p.h !== null && isFinite(p.h)).map(p => p.h).concat(dis.map(p => p.h)).concat(cotaSec !== null ? [cotaSec] : []);
      if (!hs.length) return;
      const hB = Math.floor(Math.min(...hs) / pc) * pc - pc, hT = Math.ceil(Math.max(...hs) / pc) * pc + pc;
      const altoGrafico = (hT - hB) * 1000 / esc;
      const altoTotal = altoGrafico + 4 * FILA + 14;               // gráfico + tabla + títulos
      if (x + anchoMM > W - 15) { x = 15; yTop = yTop - alturaFila - 12; alturaFila = 0; }
      const ox = x + 15, oy = yTop - altoTotal;                    // origen del recuadro (mm)
      const X = d => ox + (d + opc.semi) * 1000 / esc, Y = h => oy + 4 * FILA + (h - hB) * 1000 / esc;
      const P = (a, b) => ({ E: a * M, N: b * M });
      const rect = (a, b, c2, d2) => [P(a, b), P(c2, b), P(c2, d2), P(a, d2), P(a, b)];
      add('SECC_MARCO', rect(x, yTop - altoTotal - 2, x + anchoMM, yTop));
      // malla de cotas
      for (let h = Math.ceil(hB / pc) * pc; h <= hT + 1e-9; h += pc) add('SECC_MALLA', [P(X(-opc.semi), Y(h)), P(X(opc.semi), Y(h))]);
      // eje, cota de diseño y terreno
      add('SECC_EJE', [P(X(0), Y(hB)), P(X(0), Y(hT))]);
      if (sec.banca && cotaSec !== null) {
        txt.push({ E: (X(-sec.banca / 2) + 0.5) * M, N: (Y(cotaSec) + 2) * M, h: ALT * M, texto: 'BANCA ' + sec.banca.toFixed(2) + ' m' });
        if (sec.talud) {
          const tipo = (side) => side === 1 ? 'CORTE' : (side === -1 ? 'RELLENO' : '');
          if (sec.lados && sec.lados.der !== null) txt.push({ E: (X(sec.banca / 2) + 1) * M, N: (Y(cotaSec) - 6) * M, h: ALT * M, texto: 'TALUD ' + sec.talud.toFixed(2) + ':1 ' + tipo(sec.lados.der) });
          if (sec.lados && sec.lados.izq !== null) txt.push({ E: (X(-sec.banca / 2) - 14) * M, N: (Y(cotaSec) - 6) * M, h: ALT * M, texto: 'TALUD ' + sec.talud.toFixed(2) + ':1 ' + tipo(sec.lados.izq) });
        }
      }
      if (dis.length >= 2) add('SECC_DISENO', dis.map(p => P(X(p.d), Y(p.h))));
      else if (cotaSec !== null) add('SECC_DISENO', [P(X(-opc.semi), Y(cotaSec)), P(X(opc.semi), Y(cotaSec))]);
      const pts = sec.perfil.filter(p => p.h !== null && isFinite(p.h)).map(p => P(X(p.d), Y(p.h)));
      if (pts.length >= 2) add('SECC_TERRENO', pts);
      // abscisas y tabla (terreno y diseño en cada abscisa)
      const yAbs = oy + 3 * FILA, yTer = oy + 2 * FILA, yDis = oy + FILA;
      add('SECC_TABLA', [P(X(-opc.semi), yAbs + FILA / 2), P(X(opc.semi), yAbs + FILA / 2)]);
      add('SECC_TABLA', [P(X(-opc.semi), yTer + FILA / 2), P(X(opc.semi), yTer + FILA / 2)]);
      add('SECC_TABLA', [P(X(-opc.semi), yDis + FILA / 2), P(X(opc.semi), yDis + FILA / 2)]);
      for (let d = -opc.semi; d <= opc.semi + 1e-9; d += pasoAbs) {
        const ht = (() => { const v = sec.perfil.filter(p => p.h !== null); if (!v.length) return null;
          for (let i = 0; i < v.length - 1; i++) if (d >= v[i].d && d <= v[i + 1].d) return v[i].h + (v[i + 1].h - v[i].h) * (d - v[i].d) / (v[i + 1].d - v[i].d || 1);
          return null; })();
        add('SECC_TABLA', [P(X(d), yAbs - 1), P(X(d), yAbs + FILA + 1)]);
        txt.push({ E: (X(d) - 2) * M, N: (yAbs + 1) * M, h: ALT * M, texto: (d >= 0 ? '+' : '') + d.toFixed(0) });
        txt.push({ E: (X(d) - 2) * M, N: (yTer + 1) * M, h: ALT * M, texto: ht === null ? '-' : ht.toFixed(2) });
        txt.push({ E: (X(d) - 2) * M, N: (yDis + 1) * M, h: ALT * M, texto: cotaSec === null ? '-' : cotaSec.toFixed(2) });
      }
      txt.push({ E: (X(opc.semi) + 2) * M, N: (yAbs + 1) * M, h: ALT * M, texto: 'ABSC.' });
      txt.push({ E: (X(opc.semi) + 2) * M, N: (yTer + 1) * M, h: ALT * M, texto: 'TERR.' });
      txt.push({ E: (X(opc.semi) + 2) * M, N: (yDis + 1) * M, h: ALT * M, texto: 'DIS.' });
      if (cotaSec !== null) txt.push({ E: (X(0) + 1) * M, N: (oy + 4 * FILA + (cotaSec - hB) * 1000 / esc + 1) * M, h: ALT * M, texto: 'D ' + cotaSec.toFixed(2) });
      txt.push({ E: (X(0) + 1) * M, N: (yTop - 1) * M, h: ALT * M, texto: 'E ' + sec.s.toFixed(1) + ' m  corte ' + sec.areaCorte.toFixed(2) + ' m2  relleno ' + sec.areaRelleno.toFixed(2) + ' m2' });
      alturaFila = Math.max(alturaFila, altoTotal);
      x += anchoMM + 15;
    });
    txt.push({ E: 15 * M, N: 292 * M, h: 4 * M, texto: opc.titulo || 'SECCIONES TRANSVERSALES' });
    txt.push({ E: 15 * M, N: 287 * M, h: 2.5 * M, texto: 'Escala 1:' + esc + '  Ancho a cada lado ' + opc.semi + ' m  Abscisas cada ' + paso + ' m' + (opc.cota !== undefined && opc.cota !== null ? '  Cota de diseño ' + opc.cota.toFixed(2) + ' m' : '  Cota de diseño: razante') });
    return [
      { nombre: 'SECC_MARCO', color: 7, lineas: ML.SECC_MARCO || [], textos: [] },
      { nombre: 'SECC_MALLA', color: 8, lineas: ML.SECC_MALLA || [], textos: [] },
      { nombre: 'SECC_EJE', color: 2, lineas: ML.SECC_EJE || [], textos: [] },
      { nombre: 'SECC_BANCA', color: 6, lineas: ML.SECC_BANCA || [], textos: [] },
      { nombre: 'SECC_DISENO', color: 1, lineas: ML.SECC_DISENO || [], textos: [] },
      { nombre: 'SECC_TERRENO', color: 3, lineas: ML.SECC_TERRENO || [], textos: [] },
      { nombre: 'SECC_TABLA', color: 8, lineas: ML.SECC_TABLA || [], textos: [] },
      { nombre: 'SECC_TEXTOS', color: 7, lineas: [], textos: txt }
    ];
  }

  // Hoja de secciones transversales: una sección por recuadro, en filas, con su escala.
  // opc: { secciones: [{s, perfil:[{d,h}], areaCorte, areaRelleno}], semi, esc, pasoCota, cota, capasOff }
  function generarPerfilDXF(opc) {
    return generarDXFLineas(perfilCapas(opc), { capasOff: opc.capasOff });
  }

  function generarSeccionesDXF(opc) {
    return generarDXFLineas(seccionesCapas(opc), { capasOff: opc.capasOff });
  }

  function generarDXF(capas, opciones) {
    const o = Object.assign({ etiquetasPuntos: true, alturasPuntos: false, descripcion: true, etiquetasArea: true, alturaTexto: 1, alturaPuntos: 0.5, senal: 'cruz', tamSenal: 0.5, capasOff: null }, opciones || {});
    const out = [];
    const par = (codigo, valor) => { out.push(String(codigo), String(valor)); };
    const num = v => Number(v).toFixed(4);
    const z = p => (p.h === null || p.h === undefined ? 0 : p.h);

    const usados = new Set(['0']);
    const mapaCapa = new Map();   // clave -> { ly, color }
    const off = o.capasOff || new Set();   // capas apagadas (se escriben con color negativo)
    // Los puntos van a una sola capa PUNTOS; números, descripciones y alturas tienen su propia capa
    const hayPuntos = capas.some(c => c.tipo === 'puntos' && !c.comoLinea && c.puntos && c.puntos.length);
    const claveDe = c => (c.tipo === 'puntos' && !c.comoLinea && !c.layerDXF) ? '__pts' : (c.layerDXF || c.layer || c.nombre);
    if (hayPuntos) {
      [['__pts', 'PUNTOS', 7], ['__num', 'NUMEROS', 2], ['__desc', 'DESCRIPCION', 3], ['__alt', 'ALTURA', 4]]
        .forEach(([k, n, col]) => mapaCapa.set(k, { ly: nombreLayerDXF(n, usados), color: col }));
    }
    capas.forEach(c => {
      const clave = claveDe(c);
      if (!mapaCapa.has(clave)) {
        mapaCapa.set(clave, { ly: nombreLayerDXF(clave, usados), color: PALETA[mapaCapa.size % PALETA.length] });
      }
    });
    const items = capas.map(c => ({ capa: c, ly: mapaCapa.get(claveDe(c)).ly }));
    let lyCurvas = null, lyTxt = null;
    if (o.curvas && o.curvas.curvas && o.curvas.curvas.length) {
      lyCurvas = nombreLayerDXF('CURVAS', usados);
      lyTxt = nombreLayerDXF('CURVAS_TXT', usados);
      mapaCapa.set('__curvas', { ly: lyCurvas, color: 8 });
      mapaCapa.set('__txt', { ly: lyTxt, color: 2 });
    }
    let lyM = null, lyR = null;
    if (o.marco) {
      lyM = nombreLayerDXF('MARCO', usados);
      lyR = nombreLayerDXF('ROTULO', usados);
      mapaCapa.set('__marco', { ly: lyM, color: 7 });
      mapaCapa.set('__rotulo', { ly: lyR, color: 3 });
    }
    // Capas extra (perfil longitudinal, secciones transversales): van dentro del mismo dibujo
    (o.extras || []).forEach(ex => mapaCapa.set('__ex:' + ex.nombre, { ly: nombreLayerDXF(ex.nombre, usados), color: ex.color || 7 }));
    (o.bloques || []).forEach(b => b.capas.forEach(ex => { if (!mapaCapa.has('__ex:' + ex.nombre)) mapaCapa.set('__ex:' + ex.nombre, { ly: nombreLayerDXF(ex.nombre, usados), color: ex.color || 7 }); }));

    const texto = (ly, x, y, s, alt) => {
      par(0, 'TEXT'); par(8, ly); par(10, num(x)); par(20, num(y)); par(30, '0');
      par(40, num(alt)); par(1, sinAcentos(s));
    };

    // HEADER
    par(0, 'SECTION'); par(2, 'HEADER');
    par(9, '$ACADVER'); par(1, 'AC1009');
    par(9, '$DWGCODEPAGE'); par(3, 'ANSI_1252');
    par(9, '$INSUNITS'); par(70, 6);            // 6 = metros
    if (o.senal === 'punto') { par(9, '$PDMODE'); par(70, 0); par(9, '$PDSIZE'); par(40, num(o.tamSenal)); }   // punto de tamaño fijo
    par(0, 'ENDSEC');

    // TABLES (capas)
    par(0, 'SECTION'); par(2, 'TABLES');
    par(0, 'TABLE'); par(2, 'LAYER'); par(70, mapaCapa.size + 1);
    par(0, 'LAYER'); par(2, '0'); par(70, 0); par(62, 7); par(6, 'CONTINUOUS');
    mapaCapa.forEach(v => {
      par(0, 'LAYER'); par(2, v.ly); par(70, 0); par(62, off.has(v.ly) ? -v.color : v.color); par(6, 'CONTINUOUS');
    });
    par(0, 'ENDTAB');
    par(0, 'ENDSEC');

    // BLOCKS: símbolos básicos usados por las capas con bloque
    const usados2 = [...new Set(capas.filter(c => c.tipo === 'puntos' && c.bloque && BLOQUES_BASICOS[c.bloque]).map(c => c.bloque))];
    if (usados2.length || (o.bloques && o.bloques.length)) {
      par(0, 'SECTION'); par(2, 'BLOCKS');
      usados2.forEach(nombre => {
        par(0, 'BLOCK'); par(8, '0'); par(2, nombre); par(70, '0'); par(10, '0'); par(20, '0'); par(30, '0'); par(3, nombre);
        BLOQUES_BASICOS[nombre].forEach(f => {
          if (f[0] === 'C') {
            par(0, 'CIRCLE'); par(8, '0'); par(10, num(f[1])); par(20, num(f[2])); par(30, '0'); par(40, num(f[3]));
          } else {
            par(0, 'LINE'); par(8, '0'); par(10, num(f[1])); par(20, num(f[2])); par(30, '0');
            par(11, num(f[3])); par(21, num(f[4])); par(31, '0');
          }
        });
        par(0, 'ENDBLK'); par(8, '0');
      });
      (o.bloques || []).forEach(b => {
        par(0, 'BLOCK'); par(8, '0'); par(2, b.nombre); par(70, 0); par(10, '0'); par(20, '0'); par(30, '0'); par(3, b.nombre);
        b.capas.forEach(ex => {
          const ly = mapaCapa.get('__ex:' + ex.nombre).ly;
          (ex.lineas || []).forEach(pts => {
            if (!pts || pts.length < 2) return;
            par(0, 'POLYLINE'); par(8, ly); par(66, 1); par(10, '0'); par(20, '0'); par(30, '0');
            pts.forEach(p => { par(0, 'VERTEX'); par(8, ly); par(10, num(p.E)); par(20, num(p.N)); par(30, '0'); });
            par(0, 'SEQEND'); par(8, ly);
          });
          (ex.textos || []).forEach(t => texto(ly, t.E, t.N, t.texto, t.h || 0.0025));
        });
        par(0, 'ENDBLK'); par(8, '0');
      });
      par(0, 'ENDSEC');
    }

    // ENTITIES
    par(0, 'SECTION'); par(2, 'ENTITIES');
    items.forEach(it => {
      const capa = it.capa, ly = it.ly, alt = o.alturaTexto;

      if (capa.tipo === 'puntos' && capa.comoLinea && capa.puntos.length >= 2) {
        // Grupo dibujado como polilínea (por ejemplo VIA): una línea por el orden de los puntos
        par(0, 'POLYLINE'); par(8, ly); par(66, 1); par(10, '0'); par(20, '0'); par(30, '0');
        capa.puntos.forEach(p => {
          par(0, 'VERTEX'); par(8, ly); par(10, num(p.E)); par(20, num(p.N)); par(30, num(z(p)));
        });
        par(0, 'SEQEND'); par(8, ly);
        return;
      }
      if (capa.tipo === 'puntos') {
        capa.puntos.forEach(p => {
          if (capa.bloque) {
            par(0, 'INSERT'); par(8, ly); par(2, capa.bloque); par(10, num(p.E)); par(20, num(p.N)); par(30, num(z(p)));
            par(41, '1'); par(42, '1'); par(43, '1'); par(50, '0');
          } else if (o.senal === 'cruz') {
            const t = o.tamSenal / 2, zz = num(z(p));
            par(0, 'LINE'); par(8, ly); par(10, num(p.E - t)); par(20, num(p.N)); par(30, zz); par(11, num(p.E + t)); par(21, num(p.N)); par(31, zz);
            par(0, 'LINE'); par(8, ly); par(10, num(p.E)); par(20, num(p.N - t)); par(30, zz); par(11, num(p.E)); par(21, num(p.N + t)); par(31, zz);
          } else if (o.senal === 'punto') {
            par(0, 'POINT'); par(8, ly); par(10, num(p.E)); par(20, num(p.N)); par(30, num(z(p)));
          }
          // Textos del punto, cada uno en su capa: número (NUMEROS), descripción (DESCRIPCION), altura (ALTURA)
          const lyN = mapaCapa.get('__num').ly, lyD = mapaCapa.get('__desc').ly, lyA = mapaCapa.get('__alt').ly;
          const ha = o.alturaPuntos, x0 = p.E + ha * 0.5, y0 = p.N + ha * 0.5;
          if (o.etiquetasPuntos) texto(lyN, x0, y0, numeroPunto(p), ha);
          if (o.descripcion !== false && p.codigo) texto(lyD, x0, y0 - ha * 1.4, String(p.codigo).replace(/\s+/g, ' ').trim(), ha);
          if (o.alturasPuntos) texto(lyA, x0, y0 - ha * 2.8, z(p).toFixed(2), ha);
        });
        return;
      }

      if (capa.tipo === 'circulo') {
        figuras(capa).figs.forEach(fig => {
          const c = ajusteCirculo(fig);
          if (!c) return;
          par(0, 'CIRCLE'); par(8, ly); par(10, num(c.cx)); par(20, num(c.cy)); par(30, '0'); par(40, num(c.r));
          if (o.etiquetasArea) texto(ly, c.cx, c.cy, capa.nombre + ' ' + (Math.PI * c.r * c.r).toFixed(2) + ' m2', alt);
        });
        return;
      }

      const cerradoDe = fig => capa.tipo === 'poligono' ? true
        : (capa.tipo === 'polilinea' || capa.tipo === 'arco') ? !!fig.cerrada : false;
      figuras(capa).figs.forEach(fig => {
        const cerrado = cerradoDe(fig);
        if (fig.length < 2 || (cerrado && fig.length < 3)) return;

        par(0, 'POLYLINE'); par(8, ly); par(66, 1);
        par(10, '0'); par(20, '0'); par(30, '0');
        par(70, cerrado ? 1 : 0);
        fig.forEach(p => {
          par(0, 'VERTEX'); par(8, ly); par(10, num(p.E)); par(20, num(p.N)); par(30, num(z(p))); par(70, 0);
        });
        par(0, 'SEQEND'); par(8, ly);

        if (cerrado && capa.tipo !== 'arco' && o.etiquetasArea) {
          const area = calcular({ tipo: 'poligono', puntos: fig }).area;
          const cx = fig.reduce((s, p) => s + p.E, 0) / fig.length;
          const cy = fig.reduce((s, p) => s + p.N, 0) / fig.length;
          texto(ly, cx, cy, capa.nombre + ' ' + area.toFixed(2) + ' m2', alt);
        }
      });
    });

    if (lyCurvas) {
      o.curvas.curvas.forEach(cv => {
        cv.lineas.forEach(l => {
          const pts = l.pts, f = pts[0], u = pts[pts.length - 1];
          const cerrada = pts.length > 2 && Math.hypot(f.E - u.E, f.N - u.N) < 1e-3;
          par(0, 'POLYLINE'); par(8, lyCurvas); par(66, 1);
          par(10, '0'); par(20, '0'); par(30, num(cv.nivel));
          par(70, cerrada ? 1 : 0);
          pts.forEach(p => {
            par(0, 'VERTEX'); par(8, lyCurvas); par(10, num(p.E)); par(20, num(p.N));
            par(30, num(cv.nivel)); par(70, 0);
          });
          par(0, 'SEQEND'); par(8, lyCurvas);
          if (!o.nivelesEtiq || o.nivelesEtiq.has(cv.nivel)) {
            // Cota girada a lo largo de la curva (igual que en pantalla)
            const n = pts.length, k = Math.floor(n / 2);
            const pa = pts[Math.max(0, k - 1)], pb = pts[Math.min(n - 1, k + 1)];
            let ang = Math.atan2(pb.N - pa.N, pb.E - pa.E) * 180 / Math.PI;
            if (ang > 90) ang -= 180;
            if (ang < -90) ang += 180;
            par(0, 'TEXT'); par(8, lyTxt); par(10, num(l.etiqueta.E)); par(20, num(l.etiqueta.N)); par(30, '0');
            par(40, num(o.alturaTexto)); par(50, num(ang)); par(1, sinAcentos(cv.nivel.toFixed(2)));
          }
        });
      });
    }

    (o.bloques || []).forEach(b => {
      par(0, 'INSERT'); par(8, '0'); par(2, b.nombre); par(10, num(b.dx || 0)); par(20, num(b.dy || 0)); par(30, '0');
      par(41, 1); par(42, 1); par(43, 1); par(50, 0);
    });
    (o.extras || []).forEach(ex => {
      const ly = mapaCapa.get('__ex:' + ex.nombre).ly;
      const dx = ex.dx || 0, dy = ex.dy || 0;
      (ex.lineas || []).forEach(pts => {
        if (!pts || pts.length < 2) return;
        par(0, 'POLYLINE'); par(8, ly); par(66, 1); par(10, '0'); par(20, '0'); par(30, '0');
        pts.forEach(p => { par(0, 'VERTEX'); par(8, ly); par(10, num(p.E + dx)); par(20, num(p.N + dy)); par(30, '0'); });
        par(0, 'SEQEND'); par(8, ly);
      });
      (ex.textos || []).forEach(t => texto(ly, t.E + dx, t.N + dy, t.texto, t.h || 0.0025));
    });
    if (o.marco) {
      o.marco.L.forEach(l => {
        const ly = l[4] === 'ROTULO' ? lyR : lyM;
        par(0, 'LINE'); par(8, ly); par(10, num(l[0])); par(20, num(l[1])); par(30, '0');
        par(11, num(l[2])); par(21, num(l[3])); par(31, '0');
      });
      o.marco.T.forEach(t => {
        const ly = t.cap === 'ROTULO' ? lyR : lyM;
        par(0, 'TEXT'); par(8, ly); par(10, num(t.E)); par(20, num(t.N)); par(30, '0');
        par(40, num(t.h)); if (t.rot) par(50, String(t.rot)); par(1, sinAcentos(t.s));
      });
    }
    par(0, 'ENDSEC');
    par(0, 'EOF');
    return out.join('\r\n') + '\r\n';
  }

  /* ---------- formato de puntos para AutoCAD (número, Norte, Este, altura, descripción) ---------- */

  // Número del punto para el formato: si el nombre es numérico se usa; si no, el orden
  function numeroParaFormato(p) {
    const m = String(p.nombre || '').match(/^\s*(\d+)\s*$/);
    return m ? String(Number(m[1])) : String(p.orden + 1);
  }

  // Puntos ordenados por número y en el formato que pide AutoCAD al importar
  function aFormatoAutocad(puntos) {
    const ordenados = puntos.slice().sort((a, b) => Number(numeroParaFormato(a)) - Number(numeroParaFormato(b)));
    const lineas = ordenados.map(p => {
      const alt = (p.h === null || p.h === undefined) ? '' : Number(p.h).toFixed(3);
      const desc = String(p.codigo || '').replace(/[,;\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
      return [numeroParaFormato(p), Number(p.N).toFixed(3), Number(p.E).toFixed(3), alt, desc].join(',');
    });
    return lineas.join('\r\n') + '\r\n';
  }

  /* ---------- superficie del terreno, cortes y rellenos ---------- */

  // Superficie del terreno: triangulación de los puntos con altura y altura en cualquier punto
  function superficie(puntos) {
    const pts = puntos.filter(p => p.h !== null && p.h !== undefined && isFinite(p.h));
    const tris = triangular(pts);
    return {
      alturaEn(E, N) {
        for (let k = 0; k < tris.length; k++) {
          const a = pts[tris[k][0]], b = pts[tris[k][1]], c = pts[tris[k][2]];
          const d = (b.N - c.N) * (a.E - c.E) + (c.E - b.E) * (a.N - c.N);
          if (Math.abs(d) < 1e-12) continue;
          const w1 = ((b.N - c.N) * (E - c.E) + (c.E - b.E) * (N - c.N)) / d;
          const w2 = ((c.N - a.N) * (E - c.E) + (a.E - c.E) * (N - c.N)) / d;
          const w3 = 1 - w1 - w2;
          const eps = -1e-9;
          if (w1 >= eps && w2 >= eps && w3 >= eps) return w1 * a.h + w2 * b.h + w3 * c.h;
        }
        return null;
      }
    };
  }

  // ¿El punto (E,N) está dentro del polígono? (poly: lista de {E,N} sin repetir el primero)
  function dentroDePoligono(E, N, poly) {
    let dentro = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.N > N) !== (b.N > N) && E < (b.E - a.E) * (N - a.N) / (b.N - a.N) + a.E) dentro = !dentro;
    }
    return dentro;
  }

  // Volumen de corte (terreno sobre la cota de diseño) y relleno (terreno bajo la cota) en una zona
  function volumenCorteRelleno(superf, poly, cota, paso) {
    const p = paso > 0 ? paso : 0.5;
    const minE = Math.min.apply(null, poly.map(q => q.E)), maxE = Math.max.apply(null, poly.map(q => q.E));
    const minN = Math.min.apply(null, poly.map(q => q.N)), maxN = Math.max.apply(null, poly.map(q => q.N));
    let area = 0, corte = 0, relleno = 0, sinDato = 0;
    for (let x = minE + p / 2; x < maxE; x += p) {
      for (let y = minN + p / 2; y < maxN; y += p) {
        if (!dentroDePoligono(x, y, poly)) continue;
        const h = superf.alturaEn(x, y);
        if (h === null) { sinDato++; continue; }
        area += p * p;
        const dz = h - cota;
        if (dz > 0) corte += dz * p * p; else relleno -= dz * p * p;
      }
    }
    return { area: area, corte: corte, relleno: relleno, neto: corte - relleno, sinDato: sinDato, paso: p };
  }

  // Punto a una distancia s a lo largo de una línea, con la dirección de la línea en ese punto
  function puntoEnLinea(linea, s) {
    let acum = 0;
    for (let i = 0; i < linea.length - 1; i++) {
      const a = linea[i], b = linea[i + 1];
      const L = Math.hypot(b.E - a.E, b.N - a.N);
      if (L === 0) continue;
      if (s <= acum + L || i === linea.length - 2) {
        const t = Math.min(1, Math.max(0, (s - acum) / L));
        return { E: a.E + t * (b.E - a.E), N: a.N + t * (b.N - a.N), dE: (b.E - a.E) / L, dN: (b.N - a.N) / L };
      }
      acum += L;
    }
    const a = linea[linea.length - 2], b = linea[linea.length - 1];
    const L = Math.hypot(b.E - a.E, b.N - a.N) || 1;
    return { E: b.E, N: b.N, dE: (b.E - a.E) / L, dN: (b.N - a.N) / L };
  }

  function longitudLinea(linea) {
    let L = 0;
    for (let i = 0; i < linea.length - 1; i++) L += Math.hypot(linea[i + 1].E - linea[i].E, linea[i + 1].N - linea[i].N);
    return L;
  }

  // Puntos cercanos al eje cuya altura se sale de la de sus vecinos (posibles errores de digitalización)
  function puntosSospechosos(puntos, linea, corredor, umbral) {
    const con = puntos.filter(p => p.h !== null && p.h !== undefined && isFinite(p.h));
    const distEje = p => {
      let dmin = Infinity;
      for (let i = 0; i < linea.length - 1; i++) {
        const a = linea[i], b = linea[i + 1];
        const L2 = (b.E - a.E) ** 2 + (b.N - a.N) ** 2 || 1;
        const t = Math.max(0, Math.min(1, ((p.E - a.E) * (b.E - a.E) + (p.N - a.N) * (b.N - a.N)) / L2));
        dmin = Math.min(dmin, Math.hypot(p.E - (a.E + t * (b.E - a.E)), p.N - (a.N + t * (b.N - a.N))));
      }
      return dmin;
    };
    const res = [];
    con.forEach(p => {
      if (distEje(p) > corredor) return;
      const vecinos = con.filter(q => q !== p).map(q => ({ q: q, d: Math.hypot(q.E - p.E, q.N - p.N) }))
        .sort((x, y) => x.d - y.d).slice(0, 4);
      if (vecinos.length < 3) return;
      const media = vecinos.reduce((t, v) => t + v.q.h, 0) / vecinos.length;
      const dif = p.h - media;
      if (Math.abs(dif) > umbral) res.push({ nombre: p.nombre, E: p.E, N: p.N, h: p.h, vecinos: media, diferencia: dif });
    });
    return res;
  }

  // Perfil longitudinal: terreno a lo largo del eje, cada "paso" metros
  function perfilLongitudinal(superf, linea, cota, paso) {
    const p = paso > 0 ? paso : 1;
    const L = longitudLinea(linea);
    const datos = [];
    for (let s = 0; s <= L + 1e-9; s += p) {
      const q = puntoEnLinea(linea, Math.min(s, L));
      datos.push({ s: s, E: q.E, N: q.N, h: superf.alturaEn(q.E, q.N), cota: cota });
    }
    if (datos.length && datos[datos.length - 1].s < L - 1e-9) {
      const q = puntoEnLinea(linea, L);
      datos.push({ s: L, E: q.E, N: q.N, h: superf.alturaEn(q.E, q.N), cota: cota });
    }
    return { longitud: L, datos: datos };
  }

  // Secciones transversales perpendiculares al eje, cada "intervalo" metros, a ambos lados "semi" metros
  function seccionesTransversales(superf, linea, cota, intervalo, semi, paso, banca, talud) {
    const inter = intervalo > 0 ? intervalo : 5;
    const p = paso > 0 ? paso : 0.5;
    const L = longitudLinea(linea);
    const estaciones = [];
    for (let s = 0; s <= L + 1e-9; s += inter) estaciones.push(Math.min(s, L));
    if (estaciones[estaciones.length - 1] < L - 1e-9) estaciones.push(L);
    return estaciones.map(s => {
      const q = puntoEnLinea(linea, s);
      const nE = -q.dN, nN = q.dE;                  // perpendicular al eje
      const cotaS = typeof cota === 'function' ? cota(s) : cota;   // cota de la razante en esta abscisa
      const perfil = [];
      for (let d = -semi; d <= semi + 1e-9; d += p) {
        const E = q.E + d * nE, N = q.N + d * nN;
        perfil.push({ d: d, E: E, N: N, h: superf.alturaEn(E, N) });
      }
      // Diseño: plataforma de la banca a la cota de la razante, y a cada lado un talud
      // que sale del borde de la banca y termina donde toca el terreno natural.
      // Si el terreno en el borde está arriba de la razante es corte (el talud sube);
      // si está abajo es relleno (el talud baja).
      const B2 = banca > 0 ? banca / 2 : 0;
      const tal = talud > 0 ? talud : 0;
      const terrAt = dd => {
        const v = perfil.filter(p => p.h !== null);
        for (let k = 0; k < v.length - 1; k++) {
          if (dd >= v[k].d - 1e-9 && dd <= v[k + 1].d + 1e-9) {
            const t = v[k + 1].d === v[k].d ? 0 : (dd - v[k].d) / (v[k + 1].d - v[k].d);
            return v[k].h + (v[k + 1].h - v[k].h) * t;
          }
        }
        return null;
      };
      const lados = {};
      [1, -1].forEach(sg => {
        if (cotaS === null || cotaS === undefined || tal <= 0) { lados[sg] = null; return; }
        const tb = terrAt(sg * B2);
        if (tb === null) { lados[sg] = null; return; }   // sin terreno medido en el borde de la banca: no hay talud
        const corte = tb >= cotaS;
        lados[sg] = { sl: corte ? 1 : -1, parado: false, previo: tb - cotaS };
      });
      // Se recorre de adentro hacia afuera (por distancia al eje) para que el talud pare al tocar el terreno
      const orden = perfil.map((p, i) => i).sort((i, j) => Math.abs(perfil[i].d) - Math.abs(perfil[j].d));
      const disenoIdx = new Array(perfil.length);
      orden.forEach(i => {
        const p = perfil[i];
        disenoIdx[i] = (() => {
        if (cotaS === null || cotaS === undefined) return { d: p.d, h: null };
        const ad = Math.abs(p.d);
        if (tal <= 0 || ad <= B2 + 1e-9) return { d: p.d, h: cotaS };
        const sg = p.d >= 0 ? 1 : -1, st = lados[sg];
        if (!st || st.parado || p.h === null) return { d: p.d, h: null };   // ya tocó el terreno o no hay terreno
        const dd = cotaS + st.sl * (ad - B2) / tal;
        if (p.h !== null) {
          const dif = p.h - dd;
          if (dif !== 0) {
            if (st.previo !== null && st.previo !== 0 && Math.sign(dif) !== Math.sign(st.previo)) st.parado = true;   // el talud toca el terreno
            st.previo = dif;
          }
        }
        return { d: p.d, h: dd };
        })();
      });
      const diseno = disenoIdx;
      const sl = { der: lados[1] ? lados[1].sl : null, izq: lados[-1] ? lados[-1].sl : null };
      let areaCorte = 0, areaRelleno = 0;
      for (let i = 0; i < perfil.length - 1; i++) {
        const a = perfil[i], b = perfil[i + 1];
        if (a.h === null || b.h === null) continue;
        const da = diseno[i].h, db = diseno[i + 1].h;
        if (da === null || db === null) continue;
        const za = a.h - da, zb = b.h - db;
        const ancho = b.d - a.d;
        if (za >= 0 && zb >= 0) areaCorte += (za + zb) / 2 * ancho;
        else if (za <= 0 && zb <= 0) areaRelleno += (-za - zb) / 2 * ancho;
        else {
          const t = za / (za - zb);
          const ancho1 = t * ancho, ancho2 = (1 - t) * ancho;
          if (za > 0) { areaCorte += za / 2 * ancho1; areaRelleno += (-zb) / 2 * ancho2; }
          else { areaRelleno += (-za) / 2 * ancho1; areaCorte += zb / 2 * ancho2; }
        }
      }
      return { s: s, E: q.E, N: q.N, cota: cotaS, banca: banca > 0 ? banca : null, talud: tal > 0 ? tal : null, lados: sl, diseno: diseno, perfil: perfil, areaCorte: areaCorte, areaRelleno: areaRelleno };
    });
  }

  // Terreno después de excavar o rellenar: dentro de cada zona el terreno queda a la cota de diseño.
  // Los puntos del borde conservan su altura natural (para que el talud quede bien) y los puntos
  // medidos dentro de la zona se reemplazan por la superficie nueva.
  function terrenoConExcavaciones(puntos, excavaciones) {
    const orig = puntos.filter(p => p.h !== null && p.h !== undefined && isFinite(p.h));
    const superf = superficie(orig);            // altura natural de cada zona (independiente de las demás)
    const lista = excavaciones || [];
    // Se quitan los puntos medidos que caen dentro de cualquier zona excavada
    let base = orig.filter(p => !lista.some(ex => dentroDePoligono(p.E, p.N, ex.poly)));
    lista.forEach(ex => {
      const poly = ex.poly;
      const paso = ex.paso > 0 ? ex.paso : 0.5;
      const minE = Math.min.apply(null, poly.map(q => q.E)), maxE = Math.max.apply(null, poly.map(q => q.E));
      const minN = Math.min.apply(null, poly.map(q => q.N)), maxN = Math.max.apply(null, poly.map(q => q.N));
      const nuevos = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        const L = Math.hypot(b.E - a.E, b.N - a.N);
        const k = Math.max(1, Math.ceil(L / paso));
        for (let j = 0; j < k; j++) {
          const t = j / k;
          const E = a.E + t * (b.E - a.E), N = a.N + t * (b.N - a.N);
          const h = ex.lago ? ex.cota : superf.alturaEn(E, N);
          if (h !== null) nuevos.push({ E: E, N: N, h: h });
        }
      }
      for (let x = minE + paso / 2; x < maxE; x += paso) {
        for (let y = minN + paso / 2; y < maxN; y += paso) {
          if (dentroDePoligono(x, y, poly)) nuevos.push({ E: x, N: y, h: ex.cota });
        }
      }
      base = base.concat(nuevos);
    });
    return base;
  }

  /* ---------- CSV de resultados ---------- */

  function campoCSV(v) {
    const s = String(v);
    return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function generarCSV(capas) {
    const filas = [['Capa', 'Tipo', 'Puntos', 'Area_m2', 'Area_ha', 'Perimetro_m', 'Longitud_m']];
    capas.forEach(c => {
      const r = calcular(c);
      filas.push([c.nombre, c.tipo, r.n, r.area.toFixed(3), r.ha.toFixed(6),
                  r.perimetro.toFixed(3), r.longitud.toFixed(3)]);
    });
    return filas.map(f => f.map(campoCSV).join(',')).join('\r\n') + '\r\n';
  }

  const API = {
    aNumero, sinAcentos, numeroPunto,
    textoAFilas, libroAFilas, filasAPuntos,
    agrupar, tipoSugerido, figuras, croquis, ajusteCirculo,
    triangular, curvasNivel, cruza, suavizarLinea, claveTri, filasPorOrden, letrasDeMapa, puntosATexto, ordenarPuntos, leerDXF, replanteoDatos,
    calcular, extension,
    alturaEnAbscisa, puntosSospechosos, detectarOrdenPorContenido, nombreLayerDXF, generarDXF, generarDXFLineas, generarSCR, generarPerfilDXF, generarSeccionesDXF, perfilCapas, seccionesCapas, generarCSV, aFormatoAutocad,
    superficie, volumenCorteRelleno, perfilLongitudinal, seccionesTransversales, dentroDePoligono, terrenoConExcavaciones
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.Linderos = API;

})(typeof window !== 'undefined' ? window : globalThis);
