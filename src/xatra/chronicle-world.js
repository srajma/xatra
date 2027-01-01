// Included inside start(D). A world atlas (D.world) adds three things to the
// player: the Equal Earth projection, territories drawn from shared border lines
// (D.lines, see the "XWA1" layout below), and a reading panel, labels and
// markers that follow the part of the world in view.
//
// XWA1: uint32 units per degree, lines, territories, rivers, and the byte
// lengths of four blocks of zigzag varints or bytes:
//   points   per line: count, first point as a step from the last line's, steps
//   levels   two bits a point: how many of the three coarser zooms drop it
//   flags    per line: 1 coast, 2 edge of the outlined land, 10 and up a river
//   shapes   per territory: how far back its base is, count, lines to toggle

// Equal Earth (Šavrič, Patterson and Jenny 2018) in degrees at true area, centred on 10° E: a realm
// covers as much paper as it covers ground. Parallels are straight, meridians curve.
function equalEarth() {
  const RAD = Math.PI / 180, MIDDLE = 10, A = [1.340264, -0.081106, 0.000893, 0.003796];
  const theta = (lat) => Math.asin((Math.sqrt(3) / 2) * Math.sin(clamp(lat, -90, 90) * RAD));
  const Y = (lat) => {
    const t = theta(lat), q = t * t, r = q * q * q;
    return (t * (A[0] + A[1] * q + r * (A[2] + A[3] * q))) / RAD;
  };
  // The length of a degree of longitude.
  const wide = (lat) => {
    const t = theta(lat), q = t * t, r = q * q * q;
    return (2 * Math.sqrt(3) * Math.cos(t)) / (3 * (A[0] + 3 * A[1] * q + r * (7 * A[2] + 9 * A[3] * q)));
  };
  const invY = (y) => {
    let a = -90, b = 90;
    for (let i = 0; i < 46; i++) {
      const m = (a + b) / 2;
      if (Y(m) < y) a = m;
      else b = m;
    }
    return (a + b) / 2;
  };
  return { Y, invY, wide, X: (lon, lat) => (lon - MIDDLE) * wide(lat), invX: (x, lat) => MIDDLE + x / wide(lat) };
}

function createWorld() {
  const layoutNow = () => world.relayout();
  const NORTH = 84, SOUTH = -57, WEST = -170, EAST = 190, MIDDLE = 10;
  const { wide: breadth } = equalEarth();
  const head32 = new Uint32Array(D.lines.slice(4, 36));
  const [unit, lineCount, shapeCount, riverCount, ...blocks] = head32;
  const bytes = new Uint8Array(D.lines);
  const first = D.shapes.length - shapeCount, // territories before it have paths of their own
    grid = 1000 / unit;
  let at = 36;
  const [pointsAt, levelsAt, flagsAt, shapesAt] = blocks.map((n) => (at += n) - n);
  const flags = bytes.subarray(flagsAt, flagsAt + lineCount);
  function read() {
    let v = 0, k = 1, b;
    do {
      b = bytes[at++];
      v += (b & 127) * k;
      k *= 128;
    } while (b > 127);
    return v;
  }
  const signed = (v) => (v & 1 ? -(v + 1) / 2 : v / 2);

  // -- lines: x and y in thousandths of a projected degree, y south
  const rows = new Float32Array((NORTH - SOUTH + 40) * unit + 2), breadths = new Float32Array(rows.length);
  const lowest = (SOUTH - 20) * unit;
  for (let i = 0; i < rows.length; i++) {
    rows[i] = -1000 * Y((lowest + i) / unit);
    breadths[i] = breadth((lowest + i) / unit);
  }
  const start = new Uint32Array(lineCount + 1),
    xs = new Float32Array(blocks[1] * 4),
    ys = new Float32Array(blocks[1] * 4),
    box = new Float32Array(lineCount * 4),
    ends = new Uint32Array(lineCount * 2),
    corners = new Map();
  at = pointsAt;
  for (let i = 0, n = 0, x0 = 0, y0 = 0; i < lineCount; i++) {
    const count = read();
    let x = (x0 += signed(read())), y = (y0 += signed(read()));
    let a = Infinity, b = Infinity, u = -Infinity, v = -Infinity;
    for (let k = 0; k < count; k++, n++) {
      if (k) (x += signed(read())), (y += signed(read()));
      const px = (x * grid - 1000 * MIDDLE) * breadths[y - lowest], py = rows[y - lowest];
      xs[n] = px;
      ys[n] = py;
      if (px < a) a = px;
      if (px > u) u = px;
      if (py < b) b = py;
      if (py > v) v = py;
      if (k === 0 || k === count - 1) {
        const key = (x + 60000) * 131072 + (y + 60000);
        let node = corners.get(key);
        if (node === undefined) corners.set(key, (node = corners.size));
        ends[2 * i + (k ? 1 : 0)] = node;
      }
    }
    start[i + 1] = n;
    box.set([a, b, u, v], 4 * i);
  }
  const level = (n) => (bytes[levelsAt + (n >> 2)] >> (2 * (n & 3))) & 3;

  // -- territories: sorted lists of line numbers
  const outline = new Array(shapeCount);
  at = shapesAt;
  for (let i = 0; i < shapeCount; i++) {
    const back = read(), count = read();
    const diff = new Uint32Array(count);
    for (let k = 0, v = 0; k < count; k++) diff[k] = v += read();
    if (!back) {
      outline[i] = diff;
      continue;
    }
    const base = outline[i - back], out = new Uint32Array(base.length + count);
    let n = 0, p = 0, q = 0;
    while (p < base.length || q < count) {
      const v = p < base.length ? base[p] : Infinity, w = q < count ? diff[q] : Infinity;
      if (v < w) (out[n++] = v), p++;
      else if (w < v) (out[n++] = w), q++;
      else p++, q++;
    }
    outline[i] = out.slice(0, n);
  }

  // -- zoom levels. Corners move to a grid finer than a pixel, the same for
  // every territory, so neighbours still meet exactly.
  const snap = [0, 18, 55, 150];
  const depth = () => {
    const s = scale * Math.sqrt(ratio);
    return s < 4.2 ? 3 : s < 13 ? 2 : s < 38 ? 1 : 0;
  };
  const coarse = [{ start, xs, ys }];
  function detail(L) {
    if (coarse[L]) return coarse[L];
    const g = snap[L], from = new Uint32Array(lineCount + 1), px = [], py = [];
    for (let i = 0; i < lineCount; i++) {
      const a = start[i], b = start[i + 1] - 1;
      let lx, ly;
      for (let n = a; n <= b; n++) {
        const end = n === a || n === b;
        if (!end && level(n) < L) continue;
        const x = end ? Math.round(xs[n] / g) * g : xs[n],
          y = end ? Math.round(ys[n] / g) * g : ys[n];
        if (n > a && x === lx && y === ly) continue;
        px.push((lx = x));
        py.push((ly = y));
      }
      from[i + 1] = px.length;
    }
    return (coarse[L] = { start: from, xs: Float32Array.from(px), ys: Float32Array.from(py) });
  }

  // Join lines end to end into closed rings. Filled even-odd, any pairing of
  // lines that touch in one corner gives the same picture.
  const slot = new Int32Array(corners.size).fill(-1),
    link = new Int32Array(lineCount * 2),
    done = new Uint8Array(lineCount);
  function rings(lines, L) {
    const { start: from, xs: px, ys: py } = detail(L), p = new Path2D();
    for (const i of lines)
      for (const e of [2 * i, 2 * i + 1]) {
        link[e] = slot[ends[e]];
        slot[ends[e]] = e;
      }
    for (const i of lines) {
      if (done[i]) continue;
      const home = ends[2 * i];
      let line = i, forward = true, open = false, lx, ly;
      for (;;) {
        done[line] = 1;
        const a = from[line], b = from[line + 1];
        for (let k = 0; k < b - a; k++) {
          const n = forward ? a + k : b - 1 - k, x = px[n], y = py[n];
          if (x === lx && y === ly) continue;
          open ? p.lineTo(x, y) : p.moveTo(x, y);
          open = true;
          lx = x;
          ly = y;
        }
        const node = ends[2 * line + (forward ? 1 : 0)];
        if (node === home) break;
        let e = slot[node];
        while (e >= 0 && done[e >> 1]) e = link[e];
        slot[node] = e < 0 ? -1 : link[e];
        if (e < 0) break;
        line = e >> 1;
        forward = !(e & 1);
      }
      p.closePath();
    }
    for (const i of lines) {
      done[i] = 0;
      slot[ends[2 * i]] = slot[ends[2 * i + 1]] = -1;
    }
    return p;
  }
  function strands(lines, L) {
    const { start: from, xs: px, ys: py } = detail(L), p = new Path2D();
    for (const i of lines) {
      const a = from[i], b = from[i + 1];
      if (b - a < 2) continue;
      p.moveTo(px[a], py[a]);
      for (let n = a + 1; n < b; n++) p.lineTo(px[n], py[n]);
    }
    return p;
  }
  let kept = 0;
  function path(i) {
    const shape = D.shapes[i], L = depth();
    shape.paths ??= [];
    if (!shape.paths[L]) {
      if (++kept > 6000) {
        for (let k = first; k < D.shapes.length; k++) D.shapes[k].paths = undefined;
        shape.paths = [];
        kept = 1;
      }
      shape.paths[L] = rings(outline[i - first], L);
    }
    return shape.paths[L];
  }
  function bounds(i) {
    const shape = D.shapes[i];
    if (!shape.bounds) {
      const b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const l of outline[i - first]) {
        b[0] = Math.min(b[0], box[4 * l]);
        b[1] = Math.min(b[1], box[4 * l + 1]);
        b[2] = Math.max(b[2], box[4 * l + 2]);
        b[3] = Math.max(b[3], box[4 * l + 3]);
      }
      shape.bounds = b;
    }
    return shape.bounds;
  }
  const seen = (b, pad = 4) => {
    const [x0, y0, x1, y1] = windowBox(b);
    return x1 > -pad && x0 < width + pad && y1 > -pad && y0 < height + pad;
  };
  const arc = (x) => x.shape != null && x.shape >= first;
  const overlay = (x) => contested(x) || x.status === "revenue" || x.status === "ascendancy" || !!x.members || !!x.reach;
  const onView = (x) => seen(shapeBounds(x.shape));

  // -- one year's picture: fills by colour, border lines by what they part
  const sideA = new Int32Array(lineCount).fill(-1), sideB = new Int32Array(lineCount).fill(-1);
  const folk = (x) => x.status === "people";
  // Peoples and cultures are a breath of colour, so that states stand out: farmers and herders darker than
  // those who lived by hunting and gathering (x.life).
  const ways = { archaic: "Other humans", foragers: "Foragers" };
  // How strongly farmland stands out, 0 to 1: fully while it is new, so that its first patches can be seen on
  // the whole world, and no longer once there are states. Less where it is argued over.
  const tilled = (x) => (x.life ? 0 : clamp((recorded - year) / 3700, 0, 1) * (grade(x) === "low" ? 0.4 : 1));
  // A patch of a few pixels needs more contrast than a country to be seen at all.
  const small = (x) => clamp(1 - (area(x) * scale * scale) / 1200, 0, 1);
  const shade = (x) => ({ archaic: 0.17, foragers: 0.12 })[x.life] ?? 0.2 + 0.12 * clamp((-2000 - year) / 1500, 0, 1) + tilled(x) * (0.24 + 0.34 * small(x));
  // Is any land of this way of life large enough to see here, for the key?
  const lived = (way) => areas.some((x) => folk(x) && (x.life || "farmers") === way && area(x) * scale * scale > 40 && onView(x));
  // Peoples and cultures are named small, so that states stand out.
  const folkSize = (span) => clamp(Math.round(9 + span * 0.011), 11, 13);
  const realm = (x) => (layers["Group vassals by overlord"] && !folk(x) ? head(x) : x.id);
  let scene = null;
  function compose() {
    const L = depth();
    const key = [areas, L, traceId, polled, layers["Group vassals by overlord"], layers["Internal borders"]];
    if (scene?.key.every((v, i) => v === key[i])) return scene;
    const list = areas.filter((x) => arc(x) && !overlay(x)), touched = [];
    const fills = new Map();
    list.forEach((x, k) => {
      const dim = traceId && head(x) !== traceId;
      const look = [realmColor(x), dim ? "dim" : folk(x) ? "people" + x.life + (grade(x) === "low") : grade(x), x.beneath || 0, polled.has(x.id)].join();
      if (!fills.has(look)) fills.set(look, { x, dim, beneath: x.beneath, seated: polled.has(x.id), parts: [] });
      fills.get(look).parts.push(x);
      for (const l of outline[x.shape - first]) {
        if (sideA[l] < 0) (sideA[l] = k), touched.push(l);
        else sideB[l] = k;
      }
    });
    const lines = { outer: [], inner: [], folk: [], coast: [], seam: [] }, under = { outer: [], inner: [], folk: [], coast: [] };
    const part = (a, b) =>
      folk(a) && folk(b) ? (a.name === b.name ? null : "folk")
        : realm(a) !== realm(b) ? "outer" : a.id !== b.id || a.status !== b.status || !arc(b) ? "inner" : null;
    for (const l of touched) {
      const a = list[sideA[l]], b = list[sideB[l]], set = a.beneath ? under : lines;
      if (flags[l] === 2) {
        // On the edge of the outlined land: a territory of the India Atlas there, or a people beneath it.
        const out = a.beneath ? b : a, other = beyond(l) || (a.beneath ? a : b);
        lines.seam.push(l);
        const kind = out && (other ? part(out, other) : "outer");
        if (kind) lines[kind].push(l);
      } else if (b) {
        const kind = part(a, b);
        if (kind) set[kind].push(l);
      } else if (flags[l] === 1) set.coast.push(l);
      else if (flags[l] !== 3 && !a.beneath) (folk(a) ? lines.folk : lines.outer).push(l);
      sideA[l] = sideB[l] = -1;
    }
    for (const f of fills.values()) {
      // Pieces of one colour are filled as one, without seams between them.
      const odd = new Map();
      for (const x of f.parts) for (const l of outline[x.shape - first]) odd.set(l, !odd.get(l));
      f.path = f.parts.length === 1 ? path(f.x.shape) : rings([...odd].filter(([, v]) => v).map(([l]) => l), L);
    }
    scene = { key, list, fills: [...fills.values()], under: {} };
    for (const [k, v] of Object.entries(lines)) scene[k] = strands(v, L);
    for (const [k, v] of Object.entries(under)) scene.under[k] = strands(v, L);
    return scene;
  }
  // Who holds the outlined side of a line on the edge of that land.
  const probes = new Map();
  function beyond(l) {
    let p = probes.get(l);
    if (!p) {
      const m = (start[l] + start[l + 1]) >> 1, n = m > start[l] ? m - 1 : m + 1;
      const dx = xs[m] - xs[n], dy = ys[m] - ys[n], r = 70 / (Math.hypot(dx, dy) || 1);
      const x = (xs[m] + xs[n]) / 2, y = (ys[m] + ys[n]) / 2;
      probes.set(l, (p = { spots: [[x - dy * r, y + dx * r], [x + dy * r, y - dx * r]], hit: new Map() }));
    }
    let holder = null;
    ctx.save();
    ctx.resetTransform();
    for (const x of areas) {
      if (arc(x) || !area(x) || overlay(x) || guide(x)) continue;
      let hit = p.hit.get(x.shape);
      if (hit === undefined) {
        const b = shapeBounds(x.shape);
        hit = p.spots.some(([u, v]) => u > b[0] && u < b[2] && v > b[1] && v < b[3] &&
          ctx.isPointInPath(shapePath(x.shape), u, v, "evenodd"));
        p.hit.set(x.shape, hit);
      }
      if (hit) holder = x;
    }
    ctx.restore();
    return holder;
  }

  const rivers = Array.from({ length: riverCount }, (_, i) => lineCount - riverCount + i);
  let streams = null;
  function drawRivers(c, s, ink, alpha) {
    const L = depth();
    if (streams?.L !== L) {
      const most = L === 3 ? 1 : L === 2 ? 2 : L === 1 ? 3 : 4;
      streams = { L, ranks: [1, 2, 3, 4].slice(0, most).map((r) => strands(rivers.filter((i) => flags[i] === 9 + r), L)) };
    }
    c.lineCap = "round";
    c.strokeStyle = ink;
    streams.ranks.forEach((p, i) => {
      c.globalAlpha = alpha * [1, 0.85, 0.7, 0.6][i];
      c.lineWidth = ([1.15, 0.85, 0.65, 0.5][i] * clamp(scale / 18, 0.6, 2.2)) / s;
      c.stroke(p);
    });
    c.globalAlpha = 1;
  }

  // -- the globe: its sea and relief, one picture of the world and finer squares as the map is enlarged
  const tiles = new Map(), side = 26, half = 6 * side, crown = 3 * side;
  const rim = new Path2D(), net = new Map();
  for (let lat = -90; lat <= 90; lat += 1.5) rim.lineTo(1000 * X(EAST, lat), -1000 * Y(lat));
  for (let lat = 90; lat >= -90; lat -= 1.5) rim.lineTo(1000 * X(WEST, lat), -1000 * Y(lat));
  rim.closePath();
  function ground(c, sea = themed("#a1ced2", "#0a2233"), beyondIt = themed("#e4e0d1", "#050f18"), ink = themed("#41626433", "#9fc7d133")) {
    c.fillStyle = beyondIt;
    c.fillRect(0, 0, width, height);
    c.save();
    enter(c);
    c.save();
    c.clip(rim);
    c.fillStyle = sea;
    c.fill(rim);
    c.scale(1000, 1000);
    c.imageSmoothingQuality = "high";
    c.drawImage(atlasTheme.image, -half, -crown, 2 * half, 2 * crown);
    const style = atlasTheme.print ? "print" : atlasTheme.dark ? "night" : "day", set = D.tiles?.[style];
    if (set && scale * ratio >= 17)
      for (const [k, url] of Object.entries(set)) {
        const [col, row] = k.split("-").map(Number);
        const x = -half + col * side, y = -crown + row * side;
        if (!seen([x * 1000, y * 1000, (x + side) * 1000, (y + side) * 1000], 0)) continue;
        let tile = tiles.get(url);
        if (!tile) {
          tile = new Image();
          tile.src = new URL(url, new URL(articleUrl, document.baseURI)).href;
          tiles.set(url, tile);
          tile.decode().then(() => {
            tile.ready = true;
            world.fresh++;
            redraw();
          }, () => tiles.delete(url));
        }
        // A hair wider than its square, so no seam shows between two.
        if (tile.ready) c.drawImage(tile, x, y, side + 0.6 / scale, side + 0.6 / scale);
      }
    c.restore();
    if (shore()?.[1]) {
      c.save();
      c.resetTransform();
      c.drawImage(drown(), 0, 0);
      c.restore();
    }
    c.lineJoin = "round";
    c.lineWidth = 1200 / scale;
    c.strokeStyle = ink;
    c.stroke(rim);
    c.restore();
  }
  // -- the ice ages: land that the sea has drowned since, and the ice sheets. Outlines are
  // steps in thousandths of a projected degree, fetched with the first year that needs them.
  let ages = null;
  const shelves = new Map(), flood = document.createElement("canvas");
  const apart = (url) => (/^data:/.test(url) ? url : new URL(url, new URL(articleUrl, document.baseURI)).href);
  // [year, how far the sea stands down, ice sheets] of the year shown.
  function shore() {
    if (year >= recorded || !D.glacial) return null;
    if (!ages) {
      ages = { when: [] };
      unpack(apart(D.glacial)).then((got) => {
        ages = got;
        for (const [y] of got.when) changes.add(y);
        world.fresh++;
        redraw();
      }, () => (ages = null));
    }
    return ages.when.findLast(([y]) => y <= year) || ages.when[0];
  }
  function traced(list, i) {
    if (Array.isArray(list[i])) {
      const p = new Path2D();
      for (const ring of list[i]) {
        let x = 0, y = 0;
        for (let k = 0; k < ring.length; k += 2) p[k ? "lineTo" : "moveTo"]((x += ring[k]), (y += ring[k + 1]));
        p.closePath();
      }
      list[i] = p;
    }
    return list[i];
  }
  const cell = (i) => {
    const p = new Path2D();
    ages.cells[i][2].forEach(([x, y], k) => p[k ? "lineTo" : "moveTo"](x, y));
    p.closePath();
    return p;
  };
  // Who holds the drowned land: whoever holds the coast nearest to it.
  const tidal = (x) => (x.tidal ??= x.shelf.reduce((p, i) => (p.addPath(cell(i)), p), new Path2D()));
  // The drowned land that lay dry, in its peoples' colours.
  function drown() {
    const style = atlasTheme.print ? "print" : atlasTheme.dark ? "night" : "day", url = D.shelves[style];
    flood.width = map.width;
    flood.height = map.height;
    let picture = shelves.get(url);
    if (!picture) {
      shelves.set(url, (picture = new Image()));
      picture.src = apart(url);
      picture.decode().then(() => {
        picture.ready = true;
        world.fresh++;
        redraw();
      }, () => shelves.delete(url));
    }
    if (!picture.ready) return flood;
    const g = flood.getContext("2d"), dry = traced(ages.seas, shore()[1] - 1);
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    enter(g);
    g.save();
    g.clip(dry, "evenodd");
    g.imageSmoothingQuality = "high";
    g.drawImage(picture, -1000 * half, -1000 * crown, 2000 * half, 2000 * crown);
    g.globalCompositeOperation = "source-atop";
    if (!atlasTheme.print)
      for (const x of areas) {
        if (!x.shelf || !folk(x)) continue;
        const dim = traceId && head(x) !== traceId;
        g.globalAlpha = dim ? 1 : shade(x);
        g.fillStyle = dim ? themed("#f6f3e5a8", "#051726ab") : realmColor(x);
        g.fill(tidal(x));
      }
    g.globalAlpha = 1;
    g.lineWidth = 1500 / scale;
    g.strokeStyle = atlasTheme.print ? P.coast : themed("#2f4a4d8c", "#cfe8ea52");
    g.stroke(dry);
    g.restore();
    return flood;
  }
  // The same colours for Print, whose territories lie on a plate of their own.
  function printTides(c, ink) {
    if (!shore()?.[1]) return;
    drown();
    const g = flood.getContext("2d");
    g.globalCompositeOperation = "source-atop";
    g.fillStyle = P.ground || "#fff";
    g.fillRect(-1e7, -1e7, 2e7, 2e7);
    for (const x of areas) {
      if (!x.shelf || !folk(x)) continue;
      ink(g, x);
      g.fill(tidal(x));
    }
    g.globalCompositeOperation = "source-over";
    c.save();
    c.globalAlpha = 1;
    c.resetTransform();
    c.drawImage(flood, 0, 0);
    c.restore();
  }
  function glaciers(c) {
    const now = shore();
    if (!now) return;
    const p = traced(ages.ices, now[2]);
    c.save();
    // What ice is left when the seas have risen fades from the map: it is part of the relief from then on.
    c.globalAlpha = clamp((recorded - year) / 2200, 0, 1);
    c.fillStyle = atlasTheme.print ? (atlasTheme.dark ? "#c9d6dfd9" : "#fbfdfeec") : themed("#f7fbfcea", "#c7d9e4d9");
    c.fill(p, "evenodd");
    c.lineWidth = 900 / scale;
    c.strokeStyle = themed("#7fa3b38c", "#eaf6fb80");
    c.stroke(p);
    c.restore();
  }
  const under = (p, lat, lon) => {
    ctx.save();
    ctx.resetTransform();
    const hit = ctx.isPointInPath(p, 1000 * X(lon, lat), -1000 * Y(lat), "evenodd");
    ctx.restore();
    return hit;
  };
  // Seas that lay dry go unnamed. The lands in their place, and the ice, have names of their own.
  function seas() {
    const now = shore(), fits = ([, , , from = 0, to = 99]) => scale >= from && scale < to;
    if (!now?.length) return D.seas.filter(fits);
    const dry = now[1] ? traced(ages.seas, now[1] - 1) : null, ice = traced(ages.ices, now[2]);
    const names = [...(D.iceage || []).filter(([lat, lon, , , , kind]) =>
      kind === "ice" ? under(ice, lat, lon) : dry && under(dry, lat, lon) && !under(ice, lat, lon)),
      ...D.seas.filter(([lat, lon]) => !(dry && under(dry, lat, lon)) && !under(ice, lat, lon))];
    return names.filter(fits);
  }
  // The people on drowned land under the pointer.
  function ashore(x, y) {
    const now = shore();
    if (!now?.[1]) return null;
    const [u, v] = back(x, y);
    ctx.save();
    ctx.resetTransform();
    const found = ctx.isPointInPath(traced(ages.seas, now[1] - 1), u, v, "evenodd") &&
      areas.find((e) => e.shelf && ctx.isPointInPath(tidal(e), u, v));
    ctx.restore();
    return found || null;
  }
  function graticule(c, ink) {
    const step = scale < 9 ? 30 : scale < 26 ? 10 : 5;
    if (!net.has(step)) {
      const p = new Path2D();
      for (let lon = -150; lon < EAST; lon += step)
        for (let lat = -90; lat <= 90; lat += 3) p[lat > -90 ? "lineTo" : "moveTo"](1000 * X(lon, lat), -1000 * Y(lat));
      for (let lat = step - 90; lat < 90; lat += step) {
        p.moveTo(1000 * X(WEST, lat), -1000 * Y(lat));
        p.lineTo(1000 * X(EAST, lat), -1000 * Y(lat));
      }
      net.set(step, p);
    }
    c.save();
    enter(c);
    c.lineWidth = 550 / scale;
    c.strokeStyle = ink;
    c.stroke(net.get(step));
    c.restore();
  }

  const folkInk = () => themed("#5b49351c", "#f4e2c016");
  // -- Relief theme
  const edges = document.createElement("canvas");
  function paint(c, s, materialMap) {
    const { fills, outer, inner, folk: between, coast, seam, under } = compose();
    ground(c);
    graticule(c, themed("#415c5822", "#fff2cf19"));
    c.save();
    enter(c);
    const fine = clamp(scale / 12, 0.55, 1);
    const line = (p, ink, w) => {
      c.strokeStyle = ink;
      c.lineWidth = (w * fine) / s;
      c.stroke(p);
    };
    const wash = ({ x, dim, seated, path: p }) => {
      const faint = grade(x) === "low", people = folk(x);
      c.globalAlpha = dim ? 1 : seated ? 0.2 : people ? shade(x) : faint || x.status === "hegemony" ? 0.61 : grade(x) === "medium" ? 0.7 : 0.82;
      c.fillStyle = dim ? themed("#f6f3e5a8", "#051726ab") : realmColor(x);
      c.fill(p, "evenodd");
      if (!dim && !people && faint) {
        grain.setTransform(c.getTransform().inverse().scale(ratio));
        c.globalAlpha = 0.65;
        c.fillStyle = grain;
        c.fill(p, "evenodd");
        grain.setTransform(new DOMMatrix());
      }
      c.globalAlpha = 1;
    };
    for (const f of fills) if (!f.beneath) wash(f);
    drawRivers(c, s, themed("#3b88b0", "#76bddf"), 0.55);
    c.lineJoin = c.lineCap = "round";
    // Peoples of the outlined land show where it has no state. Its territories lie on the bare relief.
    const bare = c.createPattern(map, "no-repeat");
    bare.setTransform(c.getTransform().inverse());
    for (const f of fills) if (f.beneath) wash(f);
    line(under.folk, folkInk(), 0.8);
    line(under.coast, themed("#2f4a4d8c", "#cfe8ea52"), 0.8);
    if (layers["Internal borders"]) line(under.inner, themed("#4a362870", "#1a120c99"), 0.8);
    line(under.outer, "#4a3628bc", 1.5);
    line(under.outer, "#fff1c475", 0.5);
    // The outlined land keeps its own pictures. Its border along the shared
    // lines is wiped, since those lines already say what they part.
    const land = areas.filter((x) => area(x) && (!arc(x) || overlay(x)) && onView(x));
    let seated = false;
    if (land.some((x) => !arc(x))) {
      edges.width = map.width;
      edges.height = map.height;
      const e = edges.getContext("2d");
      e.setTransform(c.getTransform());
      e.lineJoin = e.lineCap = "round";
      c.save();
      seated = paintAreas(c, s, materialMap, land, e, bare);
      if (!seated) drawSeats(c);
      c.restore();
      e.globalCompositeOperation = "destination-out";
      e.setLineDash([]);
      e.globalAlpha = 1;
      e.lineWidth = 3.4 / s;
      e.stroke(seam);
      c.save();
      c.resetTransform();
      c.drawImage(edges, 0, 0);
      c.restore();
    } else if (!paintAreas(c, s, materialMap, land, c, bare)) drawSeats(c);
    c.setLineDash([]);
    c.globalAlpha = 1;
    c.lineJoin = c.lineCap = "round";
    line(between, folkInk(), 0.8);
    line(coast, themed("#2f4a4d8c", "#cfe8ea52"), 0.8);
    if (layers["Internal borders"]) line(inner, themed("#4a362870", "#1a120c99"), 0.8);
    line(outer, "#4a3628bc", 1.5);
    line(outer, "#fff1c475", 0.5);
    glaciers(c);
    c.lineCap = "butt";
    return true;
  }

  // -- Print theme: the same lines on its plate
  function printLines(c, s, beneath) {
    const { outer, inner, folk, coast } = beneath ? compose().under : compose(), fine = clamp(scale / 12, 0.55, 1);
    c.save();
    c.setLineDash([]);
    c.lineJoin = c.lineCap = "round";
    for (const [p, ink, w, alpha] of [
      [folk, P.minor, 0.7, 0.2],
      [coast, P.coast, 0.8, 0.9],
      layers["Internal borders"] ? [inner, P.minor, 0.7, 0.55] : [],
      [outer, P.minor, 1.05, 0.9],
    ]) {
      if (!p) continue;
      c.globalAlpha = alpha;
      c.lineWidth = (w * fine) / s;
      c.strokeStyle = ink;
      c.stroke(p);
    }
    if (!beneath) drawRivers(c, s, P.stream, 0.7);
    c.restore();
  }

  // -- the part of the world in view, clear of the panels
  function frame() {
    const mobile = width <= 760;
    return { x0: mobile ? 0 : $("narrative").getBoundingClientRect().right, x1: width, y0: 0, y1: height - (mobile ? 218 : 88) };
  }
  const inFrame = (x, f = now) => {
    const [u, v] = point(pos(x));
    return u > f.x0 && u < f.x1 && v > f.y0 && v < f.y1;
  };
  let now = null, place = "world";
  // The region being read: the one whose land best fits the frame.
  function locate() {
    now = frame();
    const [lat, lon] = placeAt((now.x0 + now.x1) / 2, (now.y0 + now.y1) / 2), wide = (now.x1 - now.x0) / (across * breadth(lat));
    if (view === views[0] && zoom === 1 && !panX && !panY) return (place = "world");
    let best = null, score = 1;
    for (const [key, , y, x, w, h] of D.places) {
      if (wide > 2.6 * w) continue;
      const d = Math.max(Math.abs(lon - x) / w, Math.abs(lat - y) / h) + 0.1 * Math.abs(Math.log(wide / w));
      if (d < score) (score = d), (best = key);
    }
    place = best || "world";
    return place;
  }
  // An event told by two polities is shown once.
  const timeline = D.events.filter((e) => !e.twin).sort((a, b) => a.year - b.year || b.rank - a.rank);
  // Events worth naming at this zoom, nearest in time first.
  function events() {
    const rank = place === "world" ? (year < recorded ? 3 : 4) : scale < 14 ? 3 : scale < 30 ? 2 : 1;
    // Of an event told twice, once with an approximate date, each view names its own.
    const away = (e) => e.view && e.view !== (early ? "early" : "late");
    const wanted = (e) => (!e.approx || early) && !away(e) &&
      (e.rank >= rank && (place === "world" || !e.pos ? place === "world" || e.region === place : inFrame(e)));
    let i = timeline.findIndex((e) => e.year >= year), j;
    if (i < 0) i = timeline.length;
    j = i;
    const found = [];
    // Both neighbours in time and a page of others.
    for (let n = 0; i > 0 && n < 40; ) if (wanted(timeline[--i])) found.push(timeline[i]), n++;
    for (let n = 0; j < timeline.length && n < 60; j++)
      if (wanted(timeline[j]) || (timeline[j].year === year && !away(timeline[j]) && timeline[j].rank >= rank - 1 && timeline[j].pos && inFrame(timeline[j])))
        found.push(timeline[j]), n++;
    return found.sort((a, b) => Math.abs(a.year - year) - Math.abs(b.year - year) || b.rank - a.rank);
  }
  function rulers() {
    const land = new Map();
    for (const x of areas) {
      if (!area(x) || overlay(x) || guide(x)) continue;
      const [x0, y0, x1, y1] = windowBox(shapeBounds(x.shape));
      const u = (Math.min(x1, now.x1) - Math.max(x0, now.x0)) / scale, v = (Math.min(y1, now.y1) - Math.max(y0, now.y0)) / scale;
      if (u > 0 && v > 0) land.set(x.id, Math.max(land.get(x.id) || 0, Math.min(area(x), u * v)));
    }
    const held = D.rulers.filter((r) => active(r) && land.has(r.id));
    const weight = (r) => r.rank * 1.2 + Math.log(land.get(r.id) + 0.02) * 0.5;
    held.sort((a, b) => weight(b) - weight(a));
    // One ruler of each realm first.
    const met = new Set(), rest = [];
    return held.filter((r) => (met.has(r.id) ? (rest.push(r), false) : met.add(r.id))).concat(rest);
  }

  // -- lettering
  const homes = new Map();
  // Where to write a name whose middle is out of view.
  function spot(x, [x0, y0, x1, y1]) {
    const [u, v] = point(pos(x));
    if (u > x0 && u < x1 && v > y0 && v < y1) return x;
    if (x.beneath) return null; // only its own place is sure to be in sight
    const b = windowBox(shapeBounds(x.shape));
    const l = Math.max(x0, b[0]), r = Math.min(x1, b[2]), t = Math.max(y0, b[1]), d = Math.min(y1, b[3]);
    if (r - l < 90 || d - t < 40) return null;
    const key = x.shape + "/" + zoom;
    const old = homes.get(key);
    if (old) {
      const [a, z] = point(old.pos);
      if (a > x0 + 40 && a < x1 - 40 && z > y0 + 12 && z < y1 - 12) return old;
    }
    if (performance.now() - moving < 160) return null;
    const W = 13, H = 9, inside = [];
    ctx.save();
    ctx.resetTransform();
    const p = shapePath(x.shape);
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        const a = l + ((i + 0.5) * (r - l)) / W, z = t + ((j + 0.5) * (d - t)) / H;
        inside.push(ctx.isPointInPath(p, ...back(a, z), "evenodd"));
      }
    ctx.restore();
    let best = 0, where = null;
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        if (!inside[j * W + i]) continue;
        let k = 0;
        while (i - k > 0 && i + k < W - 1 && inside[j * W + i - k - 1] && inside[j * W + i + k + 1]) k++;
        const room = k * 2 + (j > 0 && inside[(j - 1) * W + i]) + (j < H - 1 && inside[(j + 1) * W + i]) - Math.abs(j - H / 2) * 0.2;
        if (room > best) (best = room), (where = [i, j]);
      }
    if (!where) return null;
    const a = l + ((where[0] + 0.5) * (r - l)) / W, z = t + ((where[1] + 0.5) * (d - t)) / H;
    const found = { pos: placeAt(a, z), shape: x.shape };
    if (homes.size > 400) homes.clear();
    homes.set(key, found);
    return found;
  }
  const gloss = (x) => (x && D.english?.[x.id] && !x.setting && !(x.period?.[0] >= D.modern?.from) ? D.english[x.id] : "");
  // Far out, the outlined land is named like the rest, vassals under their overlord. Nearer, it follows the
  // India Atlas's own rules.
  const far = () => scale < 12;
  // Great realms are named first, the rest after the outlined land.
  function letter(label, room, done, great) {
    const realms = new Map(), outlined = new Map(), whole = far();
    for (const x of areas) {
      if (!area(x) || overlay(x) || (traceId && head(x) !== traceId)) continue;
      const own = arc(x);
      if (!own && !whole) {
        outlined.set(x.id, (outlined.get(x.id) || 0) + area(x));
        continue;
      }
      if (!own && guide(x)) continue;
      const id = own ? x.id : realm(x);
      let g = realms.get(id);
      if (!g) realms.set(id, (g = { id, x, mass: 0, all: 0, inner: [], best: 0 }));
      g.all += area(x);
      if (!own) g.inner.push(x);
      g.mass = own ? Math.max(g.mass, area(x)) : g.mass + area(x);
      const weight = area(x) * (x.id === id ? 100 : 1);
      if (weight > g.best) (g.x = x), (g.best = weight);
    }
    const order = [...realms.values()].map((g) => {
      const people = folk(g.x);
      const span = Math.sqrt(0.75 * g.mass + 0.25 * g.all) * scale * (g.x.prominent ? 1.6 : 1) * (people ? 0.55 * (1 + 2 * tilled(g.x)) : 1);
      return { ...g, people, span: g.x.isle && scale > 30 ? Math.max(span, 16) : span };
    }).filter((g) => g.x.id === selected || (g.span > (!g.people ? 15 : year < recorded ? 11 : 26) && (g.inner.length || onView(g.x))));
    order.sort((a, b) => (b.x.id === selected) - (a.x.id === selected) || b.span - a.span);
    for (const { id, x, people, span, all, inner } of order) {
      if (done.has(id) || (great && (people || span < (whole ? 44 : 110)))) continue;
      if ((outlined.get(id) || 0) > all && scale < 24) continue;
      const size = people ? folkSize(span / 0.55 / (1 + 2 * tilled(x))) : clamp(Math.round(9.5 + span * 0.052), 11, 28);
      const full = x.id === id ? x.name : called(id) || x.name;
      // The bracket goes, unless it tells two halves of one realm apart.
      const name = /\((West|East|North|South)\)$/.test(full) ? full : full.split(" (")[0], text = size >= 18 ? name.toUpperCase() : name;
      // A realm of many parts is named on the one nearest its middle.
      let anchors = [x];
      if (inner.length > 1) {
        const sum = inner.reduce(([a, b, m], y) => [a + pos(y)[0] * area(y), b + pos(y)[1] * area(y), m + area(y)], [0, 0, 0]);
        const off = (y) => Math.hypot(pos(y)[0] - sum[0] / sum[2], pos(y)[1] - sum[1] / sum[2]);
        anchors = [...inner].sort((a, b) => off(a) - off(b)).slice(0, 8);
      }
      if (x.isle) {
        const [u, v] = point(pos(x));
        anchors = [14, -14].map((j) => ({ pos: placeAt(u, v + j), shape: x.shape })).concat(x);
      }
      if (whole && (!people || tilled(x) > 0.5) && span > 20) {
        // Among crowded marks a small realm's name may stand a little off its middle.
        const [u, v] = point(pos(anchors[0]));
        for (const [i, j] of [[0, -13], [0, 13], [0, -22], [0, 22], [-24, 0], [24, 0]]) anchors.push({ pos: placeAt(u + i, v + j), shape: x.shape });
      }
      for (const a of anchors) {
        const anchor = spot(a, room);
        if (!anchor) continue;
        x.subtitle = size >= 13 && normalize(gloss(x)) !== normalize(name) ? gloss(x) : "";
        const put = label(x, text, size, false, anchor) ||
          (size > 12 && !people && label(x, name, clamp(Math.round(size * 0.7), 11, 15), false, anchor));
        x.subtitle = "";
        if (put) {
          done.add(id).add(x.id);
          break;
        }
      }
    }
  }
  // Dots by size of realm and place, so that the whole world stays readable.
  function capitals() {
    const big = new Map(), isles = new Set(areas.filter((x) => x.isle).map((x) => x.id));
    for (const x of areas) if (area(x) && !overlay(x)) big.set(x.id, Math.max(big.get(x.id) || 0, area(x) * (x.prominent ? 3 : head(x) !== x.id ? 0.35 : 1)));
    return seats.filter((e) => inFrame(e, wide()) && (e.id === selected || Math.sqrt(big.get(e.id) || 0) * scale > 22 || (scale > 60 && isles.has(e.id))));
  }
  const wide = () => ({ x0: -scale, x1: width + scale, y0: -scale, y1: height + scale });
  // Movements long enough to follow on the screen.
  const paths = () => routes.filter((e) => {
    const p = e.points.map(point), run = p.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - p[i][0], y - p[i][1]), 0);
    return e === hover || (run > (scale < 7 ? 70 : 34) && (scale > 7 || e.confidence !== "low") &&
      p.some(([x, y]) => x > -50 && x < width + 50 && y > -50 && y < height + 50));
  });
  const towns = () => {
    const f = wide(), least = scale < 12 ? (year < recorded ? 3 : 9) : scale < 20 ? 3 : scale < 42 ? 2 : 1;
    const weight = (e) => (e.tier ? e.tier - 1 : e.rank || 0);
    return cities.filter((e) => (e.tier ? revealed(e) : (e.rank ?? (e.confidence === "high" ? 2 : 1)) >= least) && inFrame(e, f))
      .sort((a, b) => weight(b) - weight(a) || b.period[0] - a.period[0]);
  };

  // Every territory that ever covered a point: count the lines crossed on the way east.
  function covering(lat, lon) {
    const x = X(lon, lat) * 1000 + 0.013, y = -1000 * Y(lat) + 0.017, odd = new Uint8Array(lineCount);
    for (let i = 0; i < lineCount - riverCount; i++) {
      if (box[4 * i + 1] > y || box[4 * i + 3] < y || box[4 * i + 2] < x) continue;
      for (let n = start[i]; n < start[i + 1] - 1; n++)
        if (ys[n] > y !== ys[n + 1] > y && x < ((xs[n + 1] - xs[n]) * (y - ys[n])) / (ys[n + 1] - ys[n]) + xs[n]) odd[i] ^= 1;
    }
    const out = [];
    outline.forEach((lines, k) => {
      let inside = 0;
      for (const l of lines) inside ^= odd[l];
      if (inside) out.push(first + k);
    });
    return out;
  }

  // Could shape i cover this spot of the window?
  function near(i, x, y) {
    const b = shapeBounds(i), [u, v] = back(x, y);
    return u >= b[0] && u <= b[2] && v >= b[1] && v <= b[3];
  }
  // Search results: whole names before parts, great realms and rulers first.
  function rank(matches, q) {
    const weigh = (entry) => {
      const [name, x] = entry;
      const own = normalize(x.name), word = own === q || normalize(gloss(x)) === q ? 0 : own.startsWith(q) || (" " + normalize(x.aka || "")).includes(" " + q) ? 1 : name.startsWith(q) || name.includes(" " + q) ? 2 : 4;
      const kind = x.shape != null ? (x.status === "people" ? 0.3 : 0) : x.year ? 0.5 - (x.rank || 0) * 0.06 : x.realm ? 0.6 - (x.rank || 0) * 0.06 : 0.7;
      return word + kind - Math.min(0.25, Math.sqrt(area(x)) * 0.006) - (x.period && active(x) ? 0.4 : 0);
    };
    const scores = new Map(matches.map((m) => [m, weigh(m)]));
    matches.sort((a, b) => scores.get(a) - scores.get(b));
  }

  // Where each view looks: the middle of the window, in the projection.
  const middle = (v) =>
    v === views[0] ? [width <= 760 ? X(48, 22) : 0, (Y(NORTH) + Y(SOUTH)) / 2] : [X(v[2], v[1]), Y(v[1])];
  const slope = (f, lat) => (f(lat + 0.05) - f(lat - 0.05)) / 0.1;
  const ease = (t) => t * t * (3 - 2 * t);
  // The whole world shows as Equal Earth draws it. Nearer, the picture is turned and stretched, always at
  // true area, until north is up and shapes are true in the middle of the window.
  function layout(mobile, margin, h) {
    const W = width - margin, H = Math.max(150, h), whole = Math.min(W / 284, H / 140); // all land but for some islands
    scale = zoom * (view === views[0] ? (mobile ? W / 108 : whole) : Math.min(W / (view[3] * Math.cos((view[1] * Math.PI) / 180)), H / view[4]));
    const [x0, y0] = middle(view);
    const y = clamp(y0 + panY / scale, Y(SOUTH), Y(NORTH)), lat = invY(y), k = breadth(lat);
    const x = clamp(x0 - panX / scale, -175 * k, 175 * k);
    panX = (x0 - x) * scale;
    panY = (y - y0) * scale;
    const near = ease(clamp((scale / whole - 1.2) / 2.4, 0, 1)), stretch = (Math.cos((lat * Math.PI) / 180) / k) ** near;
    across = scale * stretch;
    down = scale / stretch;
    lean = (near * across * (x / k) * slope(breadth, lat)) / slope(Y, lat);
    left = (width + margin) / 2 - across * x + lean * y;
    top = (mobile ? height / 2 - 23 : h / 2) + down * y;
  }

  // Fill the window with a territory or a stretch of land.
  function visit(w, s, e, n, most = 60) {
    view = views[0];
    zoom = 1;
    panX = panY = 0;
    layoutNow();
    const mobile = width <= 760, x0 = mobile ? 0 : $("narrative").getBoundingClientRect().right;
    const lat = (n + s) / 2, across_ = Math.max((e - w) * Math.max(breadth(lat) * 0.92, Math.cos((lat * Math.PI) / 180)), 1.5), tall = Math.max(n - s, 1.2);
    const want = Math.min((0.62 * (width - x0)) / across_, (0.62 * (height - (mobile ? 218 : 88))) / tall, most);
    zoom = clamp(want / scale, ...limits());
    layoutNow();
    aim(lat, (w + e) / 2);
    layoutNow();
  }
  function find(x) {
    if (x.shape != null && area(x)) {
      const b = shapeBounds(x.shape), s = invY(-b[3] / 1000), n = invY(-b[1] / 1000), lat = (s + n) / 2;
      return visit(invX(b[0] / 1000, lat), s, invX(b[2] / 1000, lat), n);
    }
    const pts = x.points || [pos(x)], pad = x.points ? 2 : 7;
    visit(Math.min(...pts.map((p) => p[1])) - pad, Math.min(...pts.map((p) => p[0])) - pad,
      Math.max(...pts.map((p) => p[1])) + pad, Math.max(...pts.map((p) => p[0])) + pad);
  }
  const limits = () => {
    const base = scale / zoom;
    return [width <= 760 ? 0.36 : 0.92, 210 / base];
  };
  // Refresh the panel once the map has come to rest.
  let resting;
  function rest() {
    clearTimeout(resting);
    resting = setTimeout(() => {
      if (playing || panel.open) return;
      const chosen = selected;
      showYear(year, focusEvent);
      if (chosen) (selected = chosen), draw();
    }, 260);
  }

  const world = {
    fresh: 0, first, arc, path, bounds, onView, ground, graticule, paint, printLines, drawRivers, locate, events, rulers, letter, folk, folkSize, capitals, towns, paths,
    covering, near, rank, find, visit, limits, rest, gloss, layout, middle, folkInk,
    // Outlined land, whose names follow the India Atlas's own rules.
    outlined: () => areas.filter((x) => !arc(x) && (!area(x) || (!far() && onView(x)))),
    seas, shore, glaciers, printTides, ashore, ways, shade, tilled, lived,
    inFrame: (x) => inFrame(x),
    get place() { return place; },
    get opening() { return zoom === 1 && year === D.year; },
  };
  return world;
}
