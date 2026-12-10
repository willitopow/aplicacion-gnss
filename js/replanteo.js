// Replanteo: plano DXF con zoom, osnap (vértice, intersección, centro, punto medio) y punto a replantear.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const Core = window.Linderos;
  const R = { plano: null, snaps: [], vb: null, target: null, hover: null, drag: null, pinch: null };
  const f3 = v => Number(v).toFixed(3);

  function getPuntos() { return (typeof window.linderosGetPuntos === 'function') ? window.linderosGetPuntos() : []; }
  function num(id) { const v = parseFloat(String($(id).value).replace(',', '.')); return isFinite(v) ? v : null; }
  function ajuste() { return { dE: num('repDE') || 0, dN: num('repDN') || 0 }; }
  function aPlano(p) { const a = ajuste(); return { E: p.E + a.dE, N: p.N + a.dN }; }
  function estacion() { const E = num('repEE'), N = num('repEN'); return (E !== null && N !== null) ? { E: E, N: N } : null; }
  function vistaAtras() { const E = num('repVE'), N = num('repVN'); return (E !== null && N !== null) ? { E: E, N: N } : null; }
  function az(a, b) { let z = Math.atan2(b.E - a.E, b.N - a.N) * 180 / Math.PI; if (z < 0) z += 360; return z; }

  // ---------- puntos de referencia (osnap) ----------
  function construirSnaps() {
    const s = [];
    if (!R.plano) { R.snaps = s; return; }
    R.plano.vertices.forEach(v => s.push({ tipo: 'Vértice', capa: v.capa, E: v.E, N: v.N, prio: 0 }));
    const segs = [];
    R.plano.lineas.forEach(l => {
      for (let i = 0; i < l.pts.length - 1; i++) {
        const A = l.pts[i], B = l.pts[i + 1];
        segs.push({ A: A, B: B, capa: l.capa });
        s.push({ tipo: 'Punto medio', capa: l.capa, E: (A.E + B.E) / 2, N: (A.N + B.N) / 2, prio: 3 });
      }
      if (l.cerrada && l.pts.length > 2) {
        const A = l.pts[l.pts.length - 1], B = l.pts[0];
        segs.push({ A: A, B: B, capa: l.capa });
      }
    });
    R.plano.circulos.forEach(c => s.push({ tipo: c.arco ? 'Centro (arco)' : 'Centro', capa: c.capa, E: c.E, N: c.N, prio: 2 }));
    // intersecciones entre segmentos (se limita la cantidad para que siga siendo rápido)
    if (segs.length <= 1500) {
      for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
        const p = segs[i].A, q = segs[i].B, r = segs[j].A, t = segs[j].B;
        const d = (q.E - p.E) * (t.N - r.N) - (q.N - p.N) * (t.E - r.E);
        if (Math.abs(d) < 1e-12) continue;
        const u = ((r.E - p.E) * (t.N - r.N) - (r.N - p.N) * (t.E - r.E)) / d;
        const v = ((r.E - p.E) * (q.N - p.N) - (r.N - p.N) * (q.E - p.E)) / d;
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) s.push({ tipo: 'Intersección', capa: segs[i].capa + ' / ' + segs[j].capa, E: p.E + u * (q.E - p.E), N: p.N + u * (q.N - p.N), prio: 1 });
      }
    }
    R.snaps = s.map(x => Object.assign({}, x, { E: x.E, N: x.N }));
    R.segs = segs.map(sg => ({ A: aPlano(sg.A), B: aPlano(sg.B), capa: sg.capa }));
    R.circs = R.plano.circulos.map(c => { const d = aPlano(c); return { E: d.E, N: d.N, r: c.r, capa: c.capa }; });
  }

  // Punto de referencia más cercano al puntero (coordenadas del plano ya con el ajuste)
  function snapEn(E, N, tol) {
    let mejor = null;
    R.snaps.forEach(sn => {
      const p = aPlano(sn);
      const d = Math.hypot(p.E - E, p.N - N);
      if (d > tol) return;
      if (!mejor || sn.prio < mejor.prio || (sn.prio === mejor.prio && d < mejor.d)) mejor = { tipo: sn.tipo, capa: sn.capa, E: p.E, N: p.N, prio: sn.prio, d: d };
    });
    if (mejor) return mejor;
    // cualquier punto de una línea o de un círculo
    (R.segs || []).forEach(sg => {
      const dx = sg.B.E - sg.A.E, dy = sg.B.N - sg.A.N, L2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((E - sg.A.E) * dx + (N - sg.A.N) * dy) / L2));
      const P = { E: sg.A.E + t * dx, N: sg.A.N + t * dy };
      const d = Math.hypot(P.E - E, P.N - N);
      if (d <= tol && (!mejor || d < mejor.d)) mejor = { tipo: 'Sobre línea', capa: sg.capa, E: P.E, N: P.N, prio: 4, d: d };
    });
    (R.circs || []).forEach(c => {
      const dist = Math.hypot(E - c.E, N - c.N);
      if (dist < 1e-9) return;
      const P = { E: c.E + (E - c.E) / dist * c.r, N: c.N + (N - c.N) / dist * c.r };
      const d = Math.abs(dist - c.r);
      if (d <= tol && (!mejor || d < mejor.d)) mejor = { tipo: 'Sobre círculo', capa: c.capa, E: P.E, N: P.N, prio: 4, d: d };
    });
    return mejor;
  }

  // ---------- vista (zoom y desplazamiento) ----------
  function setVB(x0, y0, w, h) {
    R.vb = [x0, y0, w, h];
    $('repMapa').setAttribute('viewBox', R.vb.join(' '));
    dibujar();
  }
  function pxAMundo(clientX, clientY) {
    const svg = $('repMapa'), rect = svg.getBoundingClientRect(), [x0, y0, w, h] = R.vb;
    return { E: x0 + (clientX - rect.left) / rect.width * w, N: -(y0 + (clientY - rect.top) / rect.height * h) };
  }
  function zoomEn(clientX, clientY, factor) {
    if (!R.vb) return;
    const [x0, y0, w, h] = R.vb;
    const svg = $('repMapa'), rect = svg.getBoundingClientRect();
    const X = x0 + (clientX - rect.left) / rect.width * w, Y = y0 + (clientY - rect.top) / rect.height * h;
    const nw = Math.max(w * factor, 1e-6), nh = Math.max(h * factor, 1e-6);
    setVB(X - (X - x0) * (nw / w), Y - (Y - y0) * (nh / h), nw, nh);
  }
  function zoomCentro(factor) {
    const svg = $('repMapa'), rect = svg.getBoundingClientRect();
    zoomEn(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }
  function ajustarVista() {
    const lim = limites();
    if (!lim) { $('repMapa').innerHTML = ''; R.vb = null; return; }
    const ancho = Math.max(lim.maxE - lim.minE, 1), alto = Math.max(lim.maxN - lim.minN, 1);
    const pad = Math.max(ancho, alto) * 0.06;
    const w = ancho + 2 * pad, h = alto + 2 * pad;
    const cx = (lim.minE + lim.maxE) / 2, cy = (lim.minN + lim.maxN) / 2;
    setVB(cx - w / 2, -(cy + h / 2), w, h);
  }
  function limites() {
    const xs = [], ys = [];
    const add = p => { if (p && isFinite(p.E) && isFinite(p.N)) { xs.push(p.E); ys.push(p.N); } };
    if (R.plano) {
      R.plano.vertices.forEach(v => add(aPlano(v)));
      R.plano.textos.forEach(t => add(aPlano(t)));
      R.plano.circulos.forEach(c => add(aPlano(c)));
    }
    getPuntos().forEach(p => add({ E: p.E, N: p.N }));
    add(estacion()); add(vistaAtras());
    if (!xs.length) return null;
    return { minE: Math.min(...xs), maxE: Math.max(...xs), minN: Math.min(...ys), maxN: Math.max(...ys) };
  }

  // ---------- dibujo ----------
  function dibujar() {
    const svg = $('repMapa');
    if (!R.vb) return;
    const [x0, , w] = R.vb;
    const r = w / 220;
    let s = '';
    getPuntos().forEach(p => { s += '<circle cx="' + p.E + '" cy="' + (-p.N) + '" r="' + r * 0.6 + '" fill="#64748b"/>'; });
    if (R.plano) {
      R.plano.lineas.forEach(l => {
        if (l.pts.length < 2) return;
        const pts = l.pts.map(p => { const d = aPlano(p); return d.E + ',' + (-d.N); }).join(' ');
        s += '<polyline points="' + pts + '"' + (l.cerrada ? ' data-cerrada="1"' : '') + ' fill="none" stroke="#38bdf8" stroke-width="' + r * 0.5 + '"/>';
      });
      R.plano.circulos.forEach(c => { const d = aPlano(c); s += '<circle cx="' + d.E + '" cy="' + (-d.N) + '" r="' + c.r + '" fill="none" stroke="#38bdf8" stroke-width="' + r * 0.4 + '"/>'; });
      R.plano.textos.forEach(t => { const d = aPlano(t); s += '<text x="' + d.E + '" y="' + (-d.N) + '" font-size="' + r * 3 + '" fill="#e2e8f0">' + String(t.texto).replace(/[<>&]/g, '') + '</text>'; });
      R.plano.vertices.forEach(v => { const d = aPlano(v); s += '<circle cx="' + d.E + '" cy="' + (-d.N) + '" r="' + r * 0.9 + '" fill="#fbbf24"/>'; });
    }
    const est = estacion(), atr = vistaAtras();
    if (est) s += '<circle cx="' + est.E + '" cy="' + (-est.N) + '" r="' + r * 1.8 + '" fill="none" stroke="#22c55e" stroke-width="' + r * 0.5 + '"/>';
    if (est && atr) s += '<line x1="' + est.E + '" y1="' + (-est.N) + '" x2="' + atr.E + '" y2="' + (-atr.N) + '" stroke="#a3e635" stroke-width="' + r * 0.4 + '" stroke-dasharray="' + r + ' ' + r + '"/>';
    if (est && R.target) s += '<line x1="' + est.E + '" y1="' + (-est.N) + '" x2="' + R.target.E + '" y2="' + (-R.target.N) + '" stroke="#f87171" stroke-width="' + r * 0.4 + '"/>';
    if (R.hover) s += '<g><rect x="' + (R.hover.E - r * 1.6) + '" y="' + (-R.hover.N - r * 1.6) + '" width="' + r * 3.2 + '" height="' + r * 3.2 + '" fill="none" stroke="#facc15" stroke-width="' + r * 0.5 + '"/></g>';
    if (R.target) s += '<circle cx="' + R.target.E + '" cy="' + (-R.target.N) + '" r="' + r * 3 + '" fill="none" stroke="#f87171" stroke-width="' + r * 0.9 + '"/><circle cx="' + R.target.E + '" cy="' + (-R.target.N) + '" r="' + r * 0.8 + '" fill="#f87171"/>';
    svg.innerHTML = s;
  }

  // ---------- textos ----------
  function info() {
    const box = $('repInfo');
    if (!R.plano) { box.innerHTML = '<b>Cómo usarlo</b><br>1. Sube un plano DXF (cualquier versión de AutoCAD, ASCII).<br>2. Escribe tu estación y la vista atrás.<br>3. Acércate con la rueda del ratón o con + / −.<br>4. Marca el punto: el osnap lo toma (vértice, intersección, centro o punto medio).'; return; }
    const est = estacion(), atr = vistaAtras();
    let html = '<b>Plano:</b> ' + R.plano.vertices.length + ' puntos, ' + R.plano.lineas.length + ' líneas, ' + R.plano.circulos.length + ' círculos, ' + R.plano.textos.length + ' textos.<br>';
    if (est && atr) html += '<b>Referencia</b>: azimut estación → vista atrás = <b>' + az(est, atr).toFixed(4) + '°</b>.<br>';
    else if (est) html += 'Falta la vista atrás para medir ángulos.<br>';
    else html += 'Escribe la estación para ver distancias y azimut.<br>';
    if (R.target) {
      html += '<hr><b>Punto a replantear</b>' + (R.target.tipo ? ' (' + R.target.tipo + (R.target.capa ? ', capa ' + R.target.capa : '') + ')' : ' (escrito a mano)') + '<br>';
      html += 'E ' + f3(R.target.E) + ' · N ' + f3(R.target.N) + '<br>';
      if (est) {
        const r = Core.replanteoDatos(est, R.target);
        html += '<b>Distancia: ' + f3(r.dist) + ' m</b><br><b>Azimut: ' + r.azimut.toFixed(4) + '°</b> (desde el Norte)<br>';
        if (atr) { let ang = r.azimut - az(est, atr); if (ang < 0) ang += 360; html += '<b>Ángulo desde la vista atrás: ' + ang.toFixed(4) + '°</b> (a la derecha)<br>'; }
        if (r.dist < 0.005) html += '<b>Ya estás sobre el punto.</b>';
      }
    }
    box.innerHTML = html;
  }

  // Lista: solo las coordenadas de los puntos del dibujo
  function lista() {
    const q = String($('repBuscar').value || '').toLowerCase();
    const vs = R.plano ? R.plano.vertices : [];
    const filtrados = vs.filter(v => !q || (v.capa + ' ' + v.etiqueta).toLowerCase().indexOf(q) >= 0);
    const filas = filtrados.slice(0, 500).map((v, i) => {
      const d = aPlano(v);
      return '<tr data-E="' + d.E + '" data-N="' + d.N + '" style="cursor:pointer"><td>' + (i + 1) + '</td><td>' + f3(d.E) + '</td><td>' + f3(d.N) + '</td></tr>';
    }).join('');
    $('repLista').innerHTML = vs.length
      ? '<div>' + filtrados.length + ' puntos del dibujo</div><table><thead><tr><th>#</th><th>E</th><th>N</th></tr></thead><tbody>' + filas + '</tbody></table>'
      : '<div>Aún no hay plano cargado.</div>';
  }

  function fijarObjetivo(p) {
    R.target = { E: p.E, N: p.N, tipo: p.tipo || null, capa: p.capa || null };
    $('repTE').value = p.E.toFixed(3); $('repTN').value = p.N.toFixed(3);
    dibujar(); info();
  }

  function refrescar() { dibujar(); info(); lista(); }

  // ---------- carga del archivo ----------
  function cargarDesdeBytes(buf, nombre) {
    const cab = new Uint8Array(buf, 0, Math.min(buf.byteLength, 22));
    if (String.fromCharCode.apply(null, cab).indexOf('AutoCAD Binary DXF') === 0) {
      return estado('El archivo ' + nombre + ' es DXF binario. Guárdalo como DXF ASCII (Guardar como → «DXF» en formato ASCII).', false);
    }
    let txt;
    try { txt = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { txt = new TextDecoder('latin1').decode(buf); }
    try {
      R.plano = Core.leerDXF(txt);
      R.target = null; R.hover = null;
      construirSnaps();
      ajustarVista(); lista(); info();
      estado('Plano cargado: ' + nombre + ' (' + R.plano.vertices.length + ' puntos). Lo ves abajo: acércate con la rueda o con + / −.', true);
      const svg = $('repMapa'); if (svg && svg.scrollIntoView) svg.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (err) {
      estado('No pude leer ' + nombre + ': ' + err.message, false);
    }
  }

  // ---------- eventos ----------
  function init() {
    $('repArchivo').addEventListener('change', e => {
      const input = e.target, f = input.files && input.files[0];
      if (!f) return;
      estado('Leyendo ' + f.name + '…', true);
      const fr = new FileReader();
      fr.onload = () => { cargarDesdeBytes(fr.result, f.name); input.value = ''; };
      fr.onerror = () => estado('No se pudo leer ' + f.name + '.', false);
      fr.readAsArrayBuffer(f);
    });
    ['repDE', 'repDN'].forEach(id => $(id).addEventListener('input', () => { construirSnaps(); ajustarVista(); lista(); info(); }));
    ['repEE', 'repEN', 'repVE', 'repVN'].forEach(id => $(id).addEventListener('input', refrescar));
    ['repTE', 'repTN'].forEach(id => $(id).addEventListener('input', () => {
      const E = num('repTE'), N = num('repTN');
      R.target = (E !== null && N !== null) ? { E: E, N: N, tipo: null, capa: null } : null;
      dibujar(); info();
    }));
    $('repBuscar').addEventListener('input', lista);
    $('repLista').addEventListener('click', e => {
      const tr = e.target.closest('tr[data-E]');
      if (tr) fijarObjetivo({ E: Number(tr.getAttribute('data-E')), N: Number(tr.getAttribute('data-N')), tipo: 'Vértice' });
    });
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
    $('repZoomMas').addEventListener('click', () => zoomCentro(1 / 1.5));
    $('repZoomMenos').addEventListener('click', () => zoomCentro(1.5));

    const svg = $('repMapa'), tip = $('repTip');
    const mostrarTip = (clientX, clientY, sn) => {
      const box = svg.parentElement.getBoundingClientRect();
      tip.style.display = 'block';
      tip.style.left = Math.min(clientX - box.left + 14, box.width - 230) + 'px';
      tip.style.top = (clientY - box.top + 14) + 'px';
      tip.textContent = sn.tipo + (sn.capa ? ' · ' + sn.capa : '') + ' · E ' + f3(sn.E) + ' · N ' + f3(sn.N);
    };
    const tolerancia = () => (R.vb ? R.vb[2] / svg.getBoundingClientRect().width * 14 : 1);
    svg.addEventListener('wheel', e => { e.preventDefault(); zoomEn(e.clientX, e.clientY, e.deltaY > 0 ? 1.25 : 1 / 1.25); }, { passive: false });
    svg.addEventListener('pointerdown', e => {
      svg.setPointerCapture && svg.setPointerCapture(e.pointerId);
      R.pts = R.pts || new Map();
      R.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (R.pts.size === 1) R.drag = { x: e.clientX, y: e.clientY, moved: false };
      if (R.pts.size === 2) {
        const [a, b] = [...R.pts.values()];
        R.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) };
        R.drag = null;
      }
    });
    svg.addEventListener('pointermove', e => {
      if (R.pts && R.pts.has(e.pointerId)) R.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (R.pts && R.pts.size === 2 && R.pinch) {
        const [a, b] = [...R.pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d > 0 && R.pinch.d > 0) zoomEn((a.x + b.x) / 2, (a.y + b.y) / 2, R.pinch.d / d);
        R.pinch.d = d;
        return;
      }
      if (R.drag && R.pts && R.pts.size === 1 && R.vb) {
        const dx = e.clientX - R.drag.x, dy = e.clientY - R.drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 6) R.drag.moved = true;
        if (R.drag.moved) {
          const rect = svg.getBoundingClientRect(), [x0, y0, w, h] = R.vb;
          setVB(x0 - dx / rect.width * w, y0 - dy / rect.height * h, w, h);
          R.drag.x = e.clientX; R.drag.y = e.clientY;
          tip.style.display = 'none';
          return;
        }
      }
      const m = pxAMundo(e.clientX, e.clientY);
      const sn = R.plano ? snapEn(m.E, m.N, tolerancia()) : null;
      R.hover = sn;
      dibujar();
      if (sn) mostrarTip(e.clientX, e.clientY, sn);
      else if (R.plano) mostrarTip(e.clientX, e.clientY, { tipo: 'Punto libre', capa: null, E: m.E, N: m.N });
      else tip.style.display = 'none';
    });
    const soltar = e => {
      if (R.pts) R.pts.delete(e.pointerId);
      if (R.pts && R.pts.size === 0) {
        if (R.drag && !R.drag.moved && R.plano) {
          const m = pxAMundo(e.clientX, e.clientY);
          const sn = snapEn(m.E, m.N, tolerancia());
          if (sn) fijarObjetivo({ E: sn.E, N: sn.N, tipo: sn.tipo, capa: sn.capa });
          else fijarObjetivo({ E: m.E, N: m.N, tipo: 'Punto libre', capa: null });
        }
        R.drag = null; R.pinch = null;
      }
      if (R.pts && R.pts.size < 2) R.pinch = null;
    };
    svg.addEventListener('pointerup', soltar);
    svg.addEventListener('pointercancel', soltar);
    svg.addEventListener('pointerleave', () => { R.hover = null; tip.style.display = 'none'; dibujar(); });

    $('repPunto').innerHTML = getPuntos().map((p, i) => '<option value="' + i + '">' + (p.nombre || (i + 1)) + '</option>').join('');
    info(); lista();
  }

  function estado(texto, ok) {
    const e = $('repEstado'); if (e) { e.textContent = texto; e.style.color = ok ? '#86efac' : '#fca5a5'; }
    const m = document.getElementById('mensaje'); if (m) { m.textContent = texto; m.style.color = ok ? '#15803d' : '#b91c1c'; }
  }

  window.Replanteo = { init: init, cargarTexto: t => { R.plano = Core.leerDXF(t); construirSnaps(); ajustarVista(); lista(); info(); return R.plano.vertices.length; }, _estado: R };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { if ($('repMapa')) init(); });
  else if ($('repMapa')) init();
})();
