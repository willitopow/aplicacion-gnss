// Replanteo: sube un plano DXF de AutoCAD, define la estación y la vista atrás, y mira distancia y
// azimut a cualquier punto del plano. El punto más cercano al ratón se marca (como el osnap).
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const Core = window.Linderos;
  const R = { plano: null, sel: null, hover: null, vb: null };

  function getPuntos() { return (typeof window.linderosGetPuntos === 'function') ? window.linderosGetPuntos() : []; }
  function num(id) { const v = parseFloat(String($(id).value).replace(',', '.')); return isFinite(v) ? v : null; }
  function ajuste() { return { dE: num('repDE') || 0, dN: num('repDN') || 0 }; }
  function destinoDe(v) { const a = ajuste(); return { E: v.E + a.dE, N: v.N + a.dN }; }
  function estacion() { const E = num('repEE'), N = num('repEN'); return (E !== null && N !== null) ? { E: E, N: N } : null; }
  function vistaAtras() { const E = num('repVE'), N = num('repVN'); return (E !== null && N !== null) ? { E: E, N: N } : null; }
  const f3 = v => Number(v).toFixed(3);
  const az = (a, b) => { let z = Math.atan2(b.E - a.E, b.N - a.N) * 180 / Math.PI; if (z < 0) z += 360; return z; };

  // Límites de todo lo que se ve (plano, levantamiento, estación y vista atrás)
  function limites() {
    const xs = [], ys = [];
    const add = p => { if (p && isFinite(p.E) && isFinite(p.N)) { xs.push(p.E); ys.push(p.N); } };
    if (R.plano) {
      R.plano.vertices.forEach(v => add(destinoDe(v)));
      R.plano.lineas.forEach(l => l.pts.forEach(p => add(destinoDe(p))));
      R.plano.textos.forEach(t => add(destinoDe(t)));
    }
    getPuntos().forEach(p => add({ E: p.E, N: p.N }));
    add(estacion()); add(vistaAtras());
    if (!xs.length) return null;
    return { minE: Math.min(...xs), maxE: Math.max(...xs), minN: Math.min(...ys), maxN: Math.max(...ys) };
  }

  // Ajusta el plano dentro del recuadro, sin recortar nada
  function ajustarVista() {
    const svg = $('repMapa');
    const lim = limites();
    if (!lim) { svg.innerHTML = ''; R.vb = null; return; }
    const ancho = Math.max(lim.maxE - lim.minE, 1), alto = Math.max(lim.maxN - lim.minN, 1);
    const pad = Math.max(ancho, alto) * 0.06;
    const w = ancho + 2 * pad, h = alto + 2 * pad;
    const cx = (lim.minE + lim.maxE) / 2, cy = (lim.minN + lim.maxN) / 2;
    R.vb = [cx - w / 2, -(cy + h / 2), w, h];
    svg.setAttribute('viewBox', R.vb.join(' '));
    dibujar();
  }

  function dibujar() {
    const svg = $('repMapa');
    if (!R.vb) return;
    const [x0, y0, w] = R.vb;
    const r = w / 220;   // tamaño de los símbolos según el ancho del plano
    let s = '';
    getPuntos().forEach(p => { s += '<circle cx="' + p.E + '" cy="' + (-p.N) + '" r="' + r * 0.6 + '" fill="#64748b"/>'; });
    if (R.plano) {
      R.plano.lineas.forEach(l => {
        if (l.pts.length < 2) return;
        const pts = l.pts.map(p => { const d = destinoDe(p); return d.E + ',' + (-d.N); }).join(' ');
        s += '<polyline points="' + pts + '" fill="none" stroke="#38bdf8" stroke-width="' + r * 0.5 + '"/>';
      });
      R.plano.textos.forEach(t => {
        const d = destinoDe(t);
        s += '<text x="' + d.E + '" y="' + (-d.N) + '" font-size="' + r * 3 + '" fill="#e2e8f0">' + String(t.texto).replace(/[<>&]/g, '') + '</text>';
      });
      R.plano.vertices.forEach(v => { const d = destinoDe(v); s += '<circle cx="' + d.E + '" cy="' + (-d.N) + '" r="' + r * 1.1 + '" fill="#fbbf24"/>'; });
    }
    const est = estacion(), atr = vistaAtras();
    if (est) s += '<circle cx="' + est.E + '" cy="' + (-est.N) + '" r="' + r * 1.8 + '" fill="none" stroke="#22c55e" stroke-width="' + r * 0.5 + '"/>';
    if (est && atr) s += '<line x1="' + est.E + '" y1="' + (-est.N) + '" x2="' + atr.E + '" y2="' + (-atr.N) + '" stroke="#a3e635" stroke-width="' + r * 0.4 + '" stroke-dasharray="' + r + ' ' + r + '"/>';
    if (est && R.sel) {
      const d = destinoDe(R.sel);
      s += '<line x1="' + est.E + '" y1="' + (-est.N) + '" x2="' + d.E + '" y2="' + (-d.N) + '" stroke="#f87171" stroke-width="' + r * 0.4 + '"/>';
    }
    if (R.hover) { const d = destinoDe(R.hover); s += '<circle cx="' + d.E + '" cy="' + (-d.N) + '" r="' + r * 2.4 + '" fill="none" stroke="#facc15" stroke-width="' + r * 0.6 + '"/>'; }
    if (R.sel) { const d = destinoDe(R.sel); s += '<circle cx="' + d.E + '" cy="' + (-d.N) + '" r="' + r * 3.4 + '" fill="none" stroke="#f87171" stroke-width="' + r * 0.8 + '"/>'; }
    svg.innerHTML = s;
  }

  function textoPunto(v) {
    const d = destinoDe(v);
    let t = v.tipo + (v.capa ? ' · capa ' + v.capa : '') + ' · E ' + f3(d.E) + ' · N ' + f3(d.N);
    const est = estacion();
    if (est) {
      const r = Core.replanteoDatos(est, d);
      t += ' · dist ' + f3(r.dist) + ' m · az ' + r.azimut.toFixed(2) + '°';
    }
    return t;
  }

  function info() {
    const box = $('repInfo');
    const est = estacion(), atr = vistaAtras();
    let html = '';
    if (!R.plano) {
      box.innerHTML = '<b>Cómo usarlo</b><br>1. Sube un plano DXF.<br>2. Escribe tu estación (E y N).<br>3. Escribe la vista atrás (otro punto conocido).<br>4. Pasa el ratón sobre el plano y toca el punto que quieres replantear.';
      return;
    }
    html += '<b>Plano:</b> ' + R.plano.vertices.length + ' puntos, ' + R.plano.lineas.length + ' líneas, ' + R.plano.textos.length + ' textos.<br>';
    if (est && atr) {
      html += '<b>Referencia</b>: azimut estación → vista atrás = <b>' + az(est, atr).toFixed(4) + '°</b>.<br>';
    } else if (est) {
      html += 'Falta la vista atrás para medir ángulos horizontales.<br>';
    } else {
      html += 'Escribe la estación para ver distancias y azimut.<br>';
    }
    if (R.sel) {
      const d = destinoDe(R.sel);
      html += '<hr><b>Punto elegido</b> (' + R.sel.tipo + (R.sel.capa ? ', capa ' + R.sel.capa : '') + ')<br>';
      html += 'E ' + f3(d.E) + ' · N ' + f3(d.N) + '<br>';
      if (est) {
        const r = Core.replanteoDatos(est, d);
        html += '<b>Distancia: ' + f3(r.dist) + ' m</b><br><b>Azimut: ' + r.azimut.toFixed(4) + '°</b> (desde el Norte, sentido horario)<br>';
        if (atr) {
          let ang = r.azimut - az(est, atr);
          if (ang < 0) ang += 360;
          html += '<b>Ángulo desde la vista atrás: ' + ang.toFixed(4) + '°</b> (a la derecha)<br>';
        }
        if (r.dist < 0.005) html += '<b>Ya estás sobre el punto.</b>';
      }
    }
    box.innerHTML = html;
  }

  function lista() {
    const q = String($('repBuscar').value || '').toLowerCase();
    const vs = R.plano ? R.plano.vertices : [];
    const filtrados = vs.filter(v => !q || (v.capa + ' ' + v.tipo + ' ' + v.etiqueta).toLowerCase().indexOf(q) >= 0);
    const filas = filtrados.slice(0, 300).map(v => {
      const d = destinoDe(v);
      return '<tr data-id="' + v.id + '" style="cursor:pointer;' + (R.sel && R.sel.id === v.id ? 'background:#334155' : '') + '"><td>' + v.id + '</td><td>' + v.tipo + '</td><td>' + v.capa + '</td><td>' + f3(d.E) + '</td><td>' + f3(d.N) + '</td></tr>';
    }).join('');
    $('repLista').innerHTML = vs.length
      ? '<div>' + filtrados.length + ' de ' + vs.length + ' puntos</div><table><thead><tr><th>#</th><th>Tipo</th><th>Capa</th><th>E</th><th>N</th></tr></thead><tbody>' + filas + '</tbody></table>'
      : '<div>Aún no hay plano cargado.</div>';
  }

  function refrescar() { dibujar(); info(); lista(); }

  function elegir(id) { R.sel = R.plano.vertices[id] || null; refrescar(); }

  // Punto más cercano al puntero, dentro de una distancia de pocos píxeles
  function masCercano(e) {
    const svg = $('repMapa'), rect = svg.getBoundingClientRect();
    if (!R.plano || !R.vb || !rect.width) return null;
    const [x0, y0, w, h] = R.vb;
    const X = x0 + (e.clientX - rect.left) / rect.width * w;
    const Y = y0 + (e.clientY - rect.top) / rect.height * h;
    const tol = w / rect.width * 14;   // 14 píxeles
    let mejor = null, dmin = tol;
    R.plano.vertices.forEach(v => {
      const d = destinoDe(v);
      const dd = Math.hypot(d.E - X, d.N + Y);
      if (dd < dmin) { dmin = dd; mejor = v; }
    });
    return mejor;
  }

  function init() {
    $('repArchivo').addEventListener('change', e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const fr = new FileReader();
      fr.onload = () => {
        try {
          R.plano = Core.leerDXF(fr.result);
          R.sel = null; R.hover = null;
          ajustarVista(); info(); lista();
          $('repInfo').insertAdjacentHTML('afterbegin', '<div style="color:#86efac">Plano cargado: ' + R.plano.vertices.length + ' puntos. Ya lo ves en el recuadro.</div>');
        } catch (err) {
          $('repInfo').innerHTML = '<span style="color:#fca5a5">No pude leer el plano: ' + err.message + '. Revisa que sea un DXF (no DWG).</span>';
        }
      };
      fr.readAsText(f);
    });
    ['repDE', 'repDN'].forEach(id => $(id).addEventListener('input', () => { ajustarVista(); info(); }));
    ['repEE', 'repEN', 'repVE', 'repVN'].forEach(id => $(id).addEventListener('input', () => { dibujar(); info(); lista(); }));
    $('repBuscar').addEventListener('input', lista);
    $('repLista').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr && R.plano) elegir(Number(tr.getAttribute('data-id'))); });
    $('repUsarPunto').addEventListener('click', () => {
      const p = getPuntos()[Number($('repPunto').value)];
      if (!p) return;
      $('repEE').value = p.E.toFixed(3); $('repEN').value = p.N.toFixed(3);
      refrescar();
    });
    $('repRefrescar').addEventListener('click', () => {
      $('repPunto').innerHTML = getPuntos().map((p, i) => '<option value="' + i + '">' + (p.nombre || (i + 1)) + ' (' + f3(p.E) + ', ' + f3(p.N) + ')</option>').join('');
      refrescar();
    });
    $('repAjustar').addEventListener('click', ajustarVista);
    const svg = $('repMapa'), tip = $('repTip');
    svg.addEventListener('pointermove', e => {
      const v = masCercano(e);
      R.hover = v;
      dibujar();
      if (v) {
        const box = svg.parentElement.getBoundingClientRect();
        tip.style.display = 'block';
        tip.style.left = (e.clientX - box.left + 12) + 'px';
        tip.style.top = (e.clientY - box.top + 12) + 'px';
        tip.textContent = textoPunto(v);
      } else tip.style.display = 'none';
    });
    svg.addEventListener('pointerleave', () => { R.hover = null; tip.style.display = 'none'; dibujar(); });
    svg.addEventListener('click', e => { const v = masCercano(e); if (v) elegir(v.id); });
    $('repPunto').innerHTML = getPuntos().map((p, i) => '<option value="' + i + '">' + (p.nombre || (i + 1)) + '</option>').join('');
    info(); lista();
  }

  window.Replanteo = { init: init, cargarTexto: function (t) { R.plano = Core.leerDXF(t); R.sel = null; ajustarVista(); info(); lista(); return R.plano.vertices.length; }, _estado: R };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { if ($('repMapa')) init(); });
  else if ($('repMapa')) init();
})();
