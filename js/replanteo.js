// Replanteo: sube un plano DXF de AutoCAD, elige cualquier punto del plano y
// obtiene la distancia y el rumbo desde la estación hasta ese punto.
// Solo usa las coordenadas que escribes para la estación (lectura del receptor).
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const Core = window.Linderos;   // núcleo de cálculo (core.js)
  const R = { plano: null, sel: null };

  function getPuntos() { return (typeof window.linderosGetPuntos === 'function') ? window.linderosGetPuntos() : []; }
  function ajuste() { return { dE: Number($('repDE').value) || 0, dN: Number($('repDN').value) || 0 }; }
  function destinoDe(v) { const a = ajuste(); return { E: v.E + a.dE, N: v.N + a.dN }; }
  function estacion() {
    const E = parseFloat(String($('repEE').value).replace(',', '.')), N = parseFloat(String($('repEN').value).replace(',', '.'));
    return (isFinite(E) && isFinite(N)) ? { E: E, N: N } : null;
  }
  const f3 = v => Number(v).toFixed(3);

  // Límites del plano (con el ajuste) y del levantamiento, para dibujar todo en el mismo marco
  function limites() {
    const xs = [], ys = [];
    const add = p => { if (isFinite(p.E) && isFinite(p.N)) { xs.push(p.E); ys.push(p.N); } };
    if (R.plano) {
      R.plano.vertices.forEach(v => add(destinoDe(v)));
      R.plano.lineas.forEach(l => l.pts.forEach(p => add(destinoDe(p))));
    }
    getPuntos().forEach(p => add({ E: p.E, N: p.N }));
    if (!xs.length) return null;
    return { minE: Math.min(...xs), maxE: Math.max(...xs), minN: Math.min(...ys), maxN: Math.max(...ys) };
  }

  function dibujar() {
    const svg = $('repMapa');
    const lim = limites();
    if (!lim) { svg.innerHTML = ''; return; }
    const m = Math.max(lim.maxE - lim.minE, lim.maxN - lim.minN, 1) * 0.05;
    const x0 = lim.minE - m, y0 = -(lim.maxN + m), w = (lim.maxE - lim.minE) + 2 * m, h = (lim.maxN - lim.minN) + 2 * m;
    svg.setAttribute('viewBox', [x0, y0, w, h].join(' '));
    const r = w / 220;          // tamaño de símbolos según el ancho del plano
    let s = '';
    // levantamiento (gris)
    getPuntos().forEach(p => {
      s += '<circle cx="' + p.E + '" cy="' + (-p.N) + '" r="' + r * 0.6 + '" fill="#64748b"/>';
    });
    if (R.plano) {
      R.plano.lineas.forEach(l => {
        const pts = l.pts.map(p => { const d = destinoDe(p); return d.E + ',' + (-d.N); }).join(' ');
        if (l.pts.length >= 2) s += '<polyline points="' + pts + '"' + (l.cerrada ? ' data-cerrada="1"' : '') +
          ' fill="none" stroke="#38bdf8" stroke-width="' + r * 0.5 + '"/>';
      });
      R.plano.textos.forEach(t => {
        const d = destinoDe(t);
        s += '<text x="' + d.E + '" y="' + (-d.N) + '" font-size="' + r * 3 + '" fill="#e2e8f0">' + String(t.texto).replace(/[<>&]/g, '') + '</text>';
      });
      R.plano.vertices.forEach(v => {
        const d = destinoDe(v);
        s += '<circle cx="' + d.E + '" cy="' + (-d.N) + '" r="' + r * 1.1 + '" fill="#fbbf24"/>';
      });
    }
    // estación y línea hacia el punto elegido
    const est = estacion();
    if (est) s += '<circle cx="' + est.E + '" cy="' + (-est.N) + '" r="' + r * 1.6 + '" fill="none" stroke="#22c55e" stroke-width="' + r * 0.4 + '"/>';
    if (R.sel) {
      const d = destinoDe(R.sel);
      if (est) s += '<line x1="' + est.E + '" y1="' + (-est.N) + '" x2="' + d.E + '" y2="' + (-d.N) + '" stroke="#f87171" stroke-width="' + r * 0.4 + '" stroke-dasharray="' + r + ' ' + r + '"/>';
      s += '<circle cx="' + d.E + '" cy="' + (-d.N) + '" r="' + r * 2.2 + '" fill="none" stroke="#f87171" stroke-width="' + r * 0.6 + '"/>';
    }
    svg.innerHTML = s;
    R.vb = [x0, y0, w, h];
  }

  function lista() {
    const q = String($('repBuscar').value || '').toLowerCase();
    const vs = R.plano ? R.plano.vertices : [];
    const filtrados = vs.filter(v => !q || (v.capa + ' ' + v.tipo + ' ' + v.etiqueta + ' ' + v.E.toFixed(3) + ' ' + v.N.toFixed(3)).toLowerCase().indexOf(q) >= 0);
    const filas = filtrados.slice(0, 400).map(v => {
      const d = destinoDe(v);
      const sel = R.sel && R.sel.id === v.id ? ' style="background:#334155"' : '';
      return '<tr data-id="' + v.id + '" style="cursor:pointer"' + sel + '><td>' + v.id + '</td><td>' + v.tipo + '</td><td>' + v.capa +
        '</td><td>' + (v.etiqueta || '') + '</td><td>' + f3(d.E) + '</td><td>' + f3(d.N) + '</td></tr>';
    }).join('');
    $('repLista').innerHTML = vs.length ?
      '<div>' + filtrados.length + ' de ' + vs.length + ' puntos del plano (toca uno para elegirlo)</div>' +
      '<table><thead><tr><th>#</th><th>Tipo</th><th>Capa</th><th>Texto</th><th>E</th><th>N</th></tr></thead><tbody>' + filas + '</tbody></table>' :
      '<div>Sube un plano DXF para ver sus puntos.</div>';
  }

  function info() {
    const box = $('repInfo');
    if (!R.sel) { box.innerHTML = 'Elige un punto del plano para ver cómo replantearlo.'; return; }
    const d = destinoDe(R.sel);
    let html = '<b>Punto del plano</b><br>Capa: ' + R.sel.capa + ' · Tipo: ' + R.sel.tipo +
      '<br>Este (E): <b>' + f3(d.E) + '</b> · Norte (N): <b>' + f3(d.N) + '</b>';
    const est = estacion();
    if (!est) {
      html += '<br><br>Escribe tu estación (E y N del receptor) o elige un punto del levantamiento para ver distancia y rumbo.';
    } else {
      const r = Core.replanteoDatos(est, d);
      html += '<br><br><b>Desde la estación</b> (E ' + f3(est.E) + ', N ' + f3(est.N) + ')<br>' +
        'Distancia: <b>' + f3(r.dist) + ' m</b><br>Rumbo (azimut desde el Norte, sentido horario): <b>' + r.azimut.toFixed(4) + '°</b><br>' +
        'ΔE = ' + f3(r.dE) + ' m · ΔN = ' + f3(r.dN) + ' m';
      if (r.dist < 0.005) html += '<br><br><b>Estás sobre el punto.</b>';
      else html += '<br><br>Orienta el instrumento al azimut ' + r.azimut.toFixed(2) + '° y avanza ' + f3(r.dist) + ' m.';
    }
    box.innerHTML = html;
  }

  function elegir(id) {
    R.sel = R.plano.vertices[id] || null;
    dibujar(); lista(); info();
  }

  function llenarPuntos() {
    const sel = $('repPunto');
    const ps = getPuntos();
    sel.innerHTML = ps.map((p, i) => '<option value="' + i + '">' + (p.nombre || (i + 1)) + '  (' + f3(p.E) + ', ' + f3(p.N) + ')</option>').join('');
  }

  function cargarTexto(texto) {
    R.plano = Core.leerDXF(texto);
    R.sel = null;
    dibujar(); lista(); info();
    return R.plano.vertices.length;
  }

  function init() {
    $('repArchivo').addEventListener('change', e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const fr = new FileReader();
      fr.onload = () => {
        try {
          const n = cargarTexto(fr.result);
          $('repInfo').insertAdjacentHTML('afterbegin', '<div>Plano cargado: ' + n + ' puntos.</div>');
        } catch (err) {
          $('repInfo').innerHTML = 'No pude leer el plano: ' + err.message;
        }
      };
      fr.readAsText(f);
    });
    ['repDE', 'repDN', 'repEE', 'repEN'].forEach(id => $(id).addEventListener('input', () => { dibujar(); info(); }));
    $('repBuscar').addEventListener('input', lista);
    $('repLista').addEventListener('click', e => {
      const tr = e.target.closest('tr[data-id]');
      if (tr && R.plano) elegir(Number(tr.getAttribute('data-id')));
    });
    $('repUsarPunto').addEventListener('click', () => {
      const p = getPuntos()[Number($('repPunto').value)];
      if (!p) return;
      $('repEE').value = p.E.toFixed(3); $('repEN').value = p.N.toFixed(3);
      dibujar(); info();
    });
    $('repMapa').addEventListener('click', e => {
      if (!R.plano || !R.vb) return;
      const svg = $('repMapa'), rect = svg.getBoundingClientRect();
      const [x0, y0, w, h] = R.vb;
      const X = x0 + (e.clientX - rect.left) / rect.width * w;
      const Y = y0 + (e.clientY - rect.top) / rect.height * h;
      const E = X, N = -Y;
      let mejor = null, dmin = w / 40;
      R.plano.vertices.forEach(v => {
        const d = destinoDe(v);
        const dd = Math.hypot(d.E - E, d.N - N);
        if (dd < dmin) { dmin = dd; mejor = v; }
      });
      if (mejor) elegir(mejor.id);
    });
    $('repRefrescar').addEventListener('click', () => { llenarPuntos(); dibujar(); info(); });
    llenarPuntos();
    dibujar(); lista(); info();
  }

  window.Replanteo = { init: init, cargarTexto: cargarTexto, _estado: R };
  // Se conecta una sola vez: ahora si la página ya cargó, o al terminar de cargar
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { if ($('repMapa')) init(); });
  else if ($('repMapa')) init();
})();
