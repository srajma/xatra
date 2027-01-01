// Included inside start(D) to share the timeline, projection, layers, and
// hit testing with Relief. Allocate the plate canvases only on first use.
function createPrintRenderer() {
  // Campaigns sweep from a fine tail to a broad head. Other movements are
  // even lines. A broken stroke marks low confidence.
  function arrow(c, run, ink, girth, head, broken) {
    const length = (run.length - 1) * 2,
      neck = Math.max(1, run.length - 1 - Math.round((head * 1.5) / 2));
    const side = (i, dir, reach) => {
      const [x, y] = run[i],
        [a, b] = run[Math.max(0, i - 1)],
        [u, v] = run[Math.min(run.length - 1, i + 1)],
        n = Math.hypot(u - a, v - b) || 1;
      return [x - (dir * reach * (v - b)) / n, y + (dir * reach * (u - a)) / n];
    };
    const girthAt = (i) => (girth[0] + (girth[1] - girth[0]) * (i / neck) ** 0.8) / 2;
    const shape = new Path2D(),
      dash = broken ? 5 : neck,
      gap = broken ? 3 : 0;
    for (let i = 0; i < neck; i += dash + gap) {
      const end = Math.min(neck, i + dash);
      for (let k = i; k <= end; k++) shape[k === i ? "moveTo" : "lineTo"](...side(k, 1, girthAt(k)));
      for (let k = end; k >= i; k--) shape.lineTo(...side(k, -1, girthAt(k)));
      shape.closePath();
    }
    const tip = run.at(-1),
      barb = Math.max(0, neck - Math.round(head * 0.16));
    shape.moveTo(...tip);
    shape.lineTo(...side(barb, 1, head * 0.56));
    shape.lineTo(...run[neck]);
    shape.lineTo(...side(barb, -1, head * 0.56));
    shape.closePath();
    c.lineJoin = "round";
    c.lineWidth = length < 40 ? 1.6 : 2.4;
    c.strokeStyle = P.halo + "cc";
    c.stroke(shape);
    c.fillStyle = ink;
    c.fill(shape);
  }
  function drawRoutes(c) {
    let svg = "";
    tracks = [];
    for (const [e, points] of (world ? world.paths() : routes).flatMap(e => (e.legs || [e.points]).map(leg => [e, leg]))) {
      const pts = points.map(point);
      const bold = e.kind === "Campaigns",
        uncertain = e.confidence === "low";
      let d = "M" + pts[0].join(",");
      const fine = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        const [x, y] = pts[i - 1],
          [u, v] = pts[i];
        const bend = Math.min(
          0.15,
          44 / Math.max(1, Math.hypot(u - x, v - y)),
        );
        const a = (x + u) / 2 + (v - y) * bend,
          b = (v + y) / 2 - (u - x) * bend;
        d += " Q" + a + "," + b + " " + u + "," + v;
        for (let k = 1; k <= 24; k++) {
          const t = k / 24, r = 1 - t;
          fine.push([r * r * x + 2 * r * t * a + t * t * u, r * r * y + 2 * r * t * b + t * t * v]);
        }
      }
      tracks.push([new Path2D(d), e]);
      // Resample at even steps of two pixels.
      const run = [fine[0]];
      let rest = 2;
      for (let i = 1; i < fine.length; i++) {
        let [x, y] = fine[i - 1];
        const [u, v] = fine[i];
        let left = Math.hypot(u - x, v - y);
        while (left >= rest && run.length < 4000) {
          x += ((u - x) * rest) / left;
          y += ((v - y) * rest) / left;
          left -= rest;
          rest = 2;
          run.push([x, y]);
        }
        rest -= left;
      }
      if (run.length < 4) continue;
      const weight = clamp(scale / 24, world ? 0.45 : 0.85, 1.5) * (hover === e ? 1.25 : 1);
      c.save();
      c.globalAlpha = bold || hover === e ? 1 : 0.85;
      arrow(c, run, routeInk(e),
        bold ? [1.1 * weight, 4.6 * weight] : [1.35, 1.35],
        Math.min(run.length, bold ? 15 * weight : 9), uncertain);
      c.restore();
      if (!uncertain)
        svg +=
          '<path d="' +
          d +
          '" stroke="#fffdf4" stroke-dasharray="1 47" stroke-width="' +
          (bold ? 2.2 : 1.8) +
          '"/>';
    }
    $("paths").innerHTML = svg;
  }
  for (const palette of Object.values(inks)) {
    const stipple = document.createElement("canvas");
    stipple.width = stipple.height = 10;
    const pen = stipple.getContext("2d");
    pen.fillStyle = palette.grain;
    for (const [x, y] of [[2.5, 2.5], [7.5, 7.5]]) {
      pen.beginPath();
      pen.arc(x, y, 1.15, 0, Math.PI * 2);
      pen.fill();
    }
    palette.grain = ctx.createPattern(stipple, "repeat");
  }

  // The territories are painted opaque on a plate of their own, then
  // printed over the relief with a multiply blend, so that the terrain
  // shades through every wash. The plate is kept between frames.
  const sheet = (options) => {
    const canvas = document.createElement("canvas");
    return { canvas, c: canvas.getContext("2d", options) };
  };
  const ground = sheet(),
    plate = sheet(),
    rim = sheet(),
    ident = sheet({ willReadFrequently: true }),
    limits = sheet(),
    bloom = sheet();
  let owner = null, // which realm holds each pixel of the plate
    depth, // and how far that pixel is from the realm's edge, in thirds
    owners; // realm to the number that marks it
  const basemap = D.basemap || {};
  const coast = basemap.coast && new Path2D(basemap.coast);
  const streams = (basemap.streams || []).map((d) => new Path2D(d));
  const solid = (x) =>
    !x.culture && !x.members && !x.reach && !contested(x) &&
    x.status !== "revenue" && x.status !== "ascendancy";
  const realm = (x) =>
    guide(x) || x.status === "people" || !layers["Group vassals by overlord"] ? x.id : head(x);

  // Hatch the clipped area in screen space. The lines keep their place
  // on the ground while the map is dragged.
  function hatch(c, step, weight, ink, level = false) {
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.beginPath();
    if (level)
      for (let y = ((top % step) + step) % step; y < height; y += step) {
        c.moveTo(0, y);
        c.lineTo(width, y);
      }
    else
      for (let i = (((left + top) % step) + step) % step; i < width + height; i += step) {
        c.moveTo(i, 0);
        c.lineTo(i - height, height);
      }
    c.lineWidth = weight;
    c.strokeStyle = ink;
    c.stroke();
  }

  function paintTerritories(materialMap) {
    const c = plate.c,
      s = scale / 1000;
    for (const { canvas, c: g } of [plate, rim]) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.save();
      enter(g);
      g.lineJoin = "round";
    }
    paintEdges();
    // By night the bare ground is a dark wash too, printed like the rest.
    if (P.ground) {
      c.fillStyle = P.ground;
      c.save();
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      c.fillRect(0, 0, width, height);
      c.restore();
    }
    // Without internal borders, outlines go to a sheet of their own. Only
    // the stretches along the limit of a whole realm are kept.
    const whole = !layers["Internal borders"];
    if (coast) {
      c.lineWidth = 0.8 / s;
      c.strokeStyle = P.coast;
      c.stroke(coast);
    }
    // Dim the background first so a claim or enclave cannot darken
    // the selected ruler again on top of an already painted territory.
    const paint = traceId
      ? [...areas].sort((a, b) => Number(head(a) === traceId) - Number(head(b) === traceId))
      : areas;
    world?.printTides(c, (g, x) => {
      const t = tone(realmColor(x));
      g.globalAlpha = x.life ? 0.5 : 0.42 + 0.5 * world.tilled(x);
      g.fillStyle = x.life ? t.ghost : t.faint;
    });
    let under = !!world;
    for (const x of paint) {
      if (!area(x) || (world && !world.onView(x))) continue;
      if (under && !world.arc(x)) {
        // The outlined land's own territories lie over its peoples.
        world.printLines(c, s, true);
        under = false;
      }
      const shared = world?.arc(x) && solid(x); // its border lines are drawn once, below
      const p = path(x.shape),
        t = tone(realmColor(x));
      if (traceId && head(x) !== traceId) {
        if (!solid(x)) continue;
        c.fillStyle = t.ghost;
        c.fill(p, "evenodd");
        if (shared) continue;
        const l = whole ? rim.c : c;
        l.lineWidth = 0.6 / s;
        l.strokeStyle = t.faint;
        l.stroke(p);
        continue;
      }
      // A reach-only locator shares its group's continuous fill.
      if (x.members || x.reach) continue;
      if (x.culture) {
        c.globalAlpha = materialMap ? 0.9 : 0.4;
        c.fillStyle = materialMap ? t.pale : t.faint;
        c.fill(p, "evenodd");
        c.globalAlpha = 0.85;
        c.setLineDash([5 / s, 3.5 / s]);
        c.strokeStyle = t.edge;
        c.lineWidth = 1.1 / s;
        c.stroke(p);
        c.setLineDash([]);
        c.globalAlpha = 1;
        continue;
      }
      const disputed = contested(x) || x.status === "revenue",
        vassal = x.status.startsWith("vassal"),
        low = grade(x) === "low",
        wash = x.status === "people" ? (x.life ? t.ghost : t.faint)
          : x.status === "region" || x.status === "hegemony" ? t.faint
          : low ? t.faint : grade(x) === "medium" ? t.pale : t.wash;
      c.fillStyle = disputed ? t.wash : wash;
      const people = x.status === "people";
      if (people && !shared) {
        c.fillStyle = "#fff";
        c.fill(p, "evenodd");
        c.fillStyle = wash;
      }
      c.globalAlpha = people ? (x.life ? 0.5 : 0.42 + 0.5 * (world?.tilled(x) || 0)) : x.status === "ascendancy" ? 0.78 : disputed ? 0.2 : 1;
      c.fill(p, "evenodd");
      c.globalAlpha = 1;
      const dotted = x.status === "ascendancy" ||
        (low && !disputed && x.status !== "region" && x.status !== "people" && !x.context);
      if (dotted || disputed || x.stripe) {
        c.save();
        c.clip(p, "evenodd");
        if (dotted) {
          c.setTransform(ratio * 0.62, 0, 0, ratio * 0.62, ratio * (left % 6.2), ratio * (top % 6.2));
          c.fillStyle = P.grain;
          c.fillRect(-20, -20, width / 0.62 + 40, height / 0.62 + 40);
        }
        if (x.stripe && !disputed)
          hatch(c, 13, 4.6, low ? tone(color(x.stripe)).pale : tone(color(x.stripe)).wash);
        if (disputed) {
          c.globalAlpha = low ? 0.5 : 0.8;
          if (x.status === "revenue") hatch(c, 5, 1.1, t.edge, true);
          else hatch(c, 8, x.status === "influence" ? 2.6 : 1.9, t.edge);
        }
        c.restore();
      }
      if (shared) continue;
      // The limits of outer powers are schematic. Give them no drawn line.
      if (x.context && x.status !== "ascendancy" && !disputed) continue;
      const l = whole && solid(x) ? rim.c : c;
      // A grouped vassal shares the outline of the whole realm.
      const dashed = vassal && (x.setting || realm(x) === x.id || !whole);
      l.setLineDash(
        x.status === "ascendancy" ? [7 / s, 4 / s]
          : guide(x) ? [1.2 / s, 2.8 / s]
          : disputed ? [4 / s, 3 / s]
          : dashed ? [3.4 / s, 2.4 / s]
          : [],
      );
      l.globalAlpha = guide(x) ? 0.65 : 0.8;
      l.lineWidth = (x.status === "ascendancy" ? 1.5 : dashed ? 0.85 : 0.9) / s;
      l.strokeStyle = vassal && l === c ? tone(color(x.color || x.id)).edge : t.edge;
      l.stroke(p);
      l.setLineDash([]);
      l.globalAlpha = 1;
    }
    rim.c.restore();
    if (whole) {
      rim.c.globalCompositeOperation = "destination-in";
      rim.c.drawImage(limits.canvas, 0, 0, width, height);
      c.save();
      c.resetTransform();
      c.drawImage(rim.canvas, 0, 0);
      c.restore();
    }
    for (const x of areas) {
      if (!x.members || (traceId && traceId !== x.id)) continue;
      // Keep the local colours and boundaries visible through the wash.
      const reach = x.status === "ascendancy",
        t = tone(color(x.id));
      c.fillStyle = t.wash;
      c.globalAlpha = reach ? 0.42 : 0.3;
      c.fill(path(x.shape), "evenodd");
      c.globalAlpha = 1;
      c.setLineDash([]);
      c.lineWidth = (reach ? 5 : 4.4) / s;
      c.strokeStyle = P.band;
      c.stroke(path(x.shape));
      c.setLineDash([8 / s, 5 / s]);
      c.lineWidth = (reach ? 2.4 : 1.9) / s;
      c.strokeStyle = t.line;
      c.stroke(path(x.shape));
    }
    c.setLineDash([]);
    world?.printLines(c, s);
    c.lineCap = "round";
    streams.forEach((p, i) => {
      if (i && scale < 17) return;
      c.globalAlpha = i ? 0.42 : 0.62;
      c.lineWidth = (i ? 0.7 : 1.05) * clamp(scale / 30, 0.8, 1.7) / s;
      c.strokeStyle = P.stream;
      c.stroke(p);
    });
    c.restore();
    c.drawImage(bloom.canvas, 0, 0, width, height);
  }

  // Pigment gathers at the border of a wash. Deepen each realm towards its
  // own outer limit, passing over the boundaries of its vassals.
  function paintEdges() {
    const W = Math.round(width), H = Math.round(height), q = ident.c;
    for (const { canvas } of [ident, bloom, limits]) {
      canvas.width = W;
      canvas.height = H;
    }
    q.save();
    enter(q);
    q.lineWidth = 1100 / scale;
    const index = new Map(), pigment = [0], strength = [0];
    // Marks are spaced so that a rounding error in blending cannot turn one
    // into another. The blue level guards against a mix of two marks.
    // A world has more realms than ten bits can number: it lends two of the guard's.
    const guard = world ? (k) => (k >> 10) | (((k * 13) & 7) << 2) : (k) => (k * 13) & 31;
    const mark = (k) => [k & 31, (k >> 5) & 31, guard(k)].map((v) => v * 8 + 4);
    for (const x of areas) {
      if (!area(x) || !solid(x) || x.status === "people" || (world && !world.onView(x))) continue;
      const id = realm(x);
      let k = index.get(id);
      if (!k) {
        k = pigment.length;
        index.set(id, k);
        const [r, g, b] = tone(realmColor(x)).rgb;
        pigment.push(r | (g << 8) | (b << 16));
        strength.push(traceId && head(x) !== traceId ? 0 : guide(x) || x.context || x.status === "people" ? 1 : 2);
      }
      // A hairline closes the seam between a ruler and a vassal.
      q.strokeStyle = q.fillStyle = "rgb(" + mark(k) + ")";
      q.fill(path(x.shape), "evenodd");
      q.stroke(path(x.shape));
    }
    q.restore();
    const seen = new Uint32Array(q.getImageData(0, 0, W, H).data.buffer);
    const who = new Uint16Array(W * H), away = new Uint8Array(W * H).fill(255);
    for (let y = 0, i = 0; y < H; y++)
      for (let x = 0; x < W; x++, i++) {
        const v = seen[i];
        let k = 0;
        if (v >>> 24) {
          k = ((v >> 3) & 31) | (((v >> 11) & 31) << 5);
          if (world) k |= ((v >> 19) & 3) << 10;
          // A blended pixel lies on a border. Lend it to a neighbour.
          if (v >>> 24 < 255 || k >= pigment.length || guard(k) !== ((v >> 19) & 31))
            k = (x && who[i - 1]) || (y && who[i - W]) || 0;
        }
        who[i] = k;
        if (x && who[i - 1] !== k) away[i] = away[i - 1] = 0;
        if (y && who[i - W] !== k) away[i] = away[i - W] = 0;
      }
    const near = (i, j, d) => {
      const v = away[j] + d;
      if (v < away[i]) away[i] = v;
    };
    for (let y = 1, i = W; y < H; y++)
      for (let x = 0; x < W; x++, i++) {
        near(i, i - W, 3);
        if (x) near(i, i - 1, 3), near(i, i - W - 1, 4);
      }
    for (let y = H - 2, i = W * (H - 1) - 1; y >= 0; y--)
      for (let x = W - 1; x >= 0; x--, i--) {
        near(i, i + W, 3);
        if (x < W - 1) near(i, i + 1, 3), near(i, i + W + 1, 4);
      }
    const reach = clamp(scale * 0.3, 5, 17) * 3;
    const curve = [0, 0.5, 1].map((k) =>
      Uint8Array.from({ length: 256 }, (_, d) =>
        d >= reach ? 0 : 255 * k * (0.4 * (1 - d / reach) ** 1.8 + 0.16 * Math.exp(-((d / 4) ** 2)))));
    const out = new ImageData(W, H), ink = new Uint32Array(out.data.buffer);
    for (let i = 0; i < ink.length; i++) {
      const k = who[i];
      if (k && away[i] < reach) ink[i] = ((curve[strength[k]][away[i]] << 24) | pigment[k]) >>> 0;
    }
    bloom.c.putImageData(out, 0, 0);
    for (let i = 0; i < ink.length; i++)
      ink[i] = away[i] < 7 ? 0xff000000 : away[i] < 10 ? 0x80000000 : 0;
    limits.c.putImageData(out, 0, 0);
    owner = who;
    depth = away;
    owners = index;
  }
  const spot = (x, y) => {
    // The plate may lag behind the view for a moment during a gesture.
    const k = plate.scale / scale;
    const u = Math.round(plate.left + (x - left) * k),
      v = Math.round(plate.top + (y - top) * k);
    return u < 0 || v < 0 || u >= Math.round(width) || v >= Math.round(height)
      ? -1 : v * Math.round(width) + u;
  };
  const holder = (x, y) => owner[spot(x, y)] || 0;
  // The roomiest place to letter a realm whose middle is out of view.
  function clearing(e, w, h, [x0, y0, x1, y1]) {
    const k = owners.get(realm(e)), step = 8, found = [];
    if (!k) return;
    // Keep the grid fixed to the land, so a name stays put while panning.
    const from = (edge, origin) => edge + (((origin - edge) % step) + step) % step;
    for (let y = from(y0 + h, top); y < y1 - h; y += step)
      for (let x = from(x0 + w / 2 + 6, left); x < x1 - w / 2 - 6; x += step) {
        const i = spot(x, y);
        if (owner[i] === k && depth[i] > h * 2.4)
          found.push([Math.min(depth[i], (x - x0 - w / 2) * 2, (x1 - x - w / 2) * 2, (y - y0) * 3), x, y]);
      }
    found.sort((a, b) => b[0] - a[0]);
    return found.slice(0, 40).find(([, x, y]) => at(x, y).includes(e))?.slice(1);
  }

  // Sea, relief and graticule. Kept while the view stays put, and drawn
  // straight to the map, less finely, while it moves.
  function printGround(c) {
    const key = [scale, lean, left, top, width, height, ratio, theme, world?.fresh, world?.shore()];
    const lay = (g, quality) => {
      g.imageSmoothingQuality = quality;
      g.fillStyle = P.sea;
      g.fillRect(0, 0, width, height);
      const place = (image, [w, s, e, n]) =>
        g.drawImage(image, left + w * across, top - n * scale, (e - w) * across, (n - s) * scale);
      // The finer tile is opaque three degrees inside its edge.
      const [w, so, e, n] = basemap.detail || [];
      const fine = atlasTheme.detail && basemap.detail && scale * ratio > 24;
      const enough = fine && left + (w + 3) * across < 0 && left + (e - 3) * across > width &&
        top - (n - 3) * scale < 0 && top - (so + 3) * scale > height;
      if (world) world.ground(g, P.sea);
      else if (!enough) place(atlasTheme.image, (basemap.bounds || D.bounds));
      if (fine) place(atlasTheme.detail, basemap.detail);
      if (P.ground) {
        // Printed twice, the relief keeps its contrast under a dark wash.
        g.globalCompositeOperation = "multiply";
        g.globalAlpha = 0.6;
        g.drawImage(g.canvas, 0, 0, width, height);
        g.globalAlpha = 1;
        g.globalCompositeOperation = "source-over";
      }
      if (world) return world.graticule(g, "#ffffff4d");
      const [west, south, east, north] = (basemap.bounds || D.bounds);
      g.beginPath();
      for (let x = west; x <= east; x += 5) {
        g.moveTo(left + x * across, top - north * scale);
        g.lineTo(left + x * across, top - south * scale);
      }
      for (let y = -10; y <= north; y += 5) {
        g.moveTo(left + west * across, top - y * scale);
        g.lineTo(left + east * across, top - y * scale);
      }
      g.lineWidth = 0.6;
      g.strokeStyle = "#ffffff4d";
      g.stroke();
    };
    if (!ground.key?.every((v, i) => v === key[i])) {
      if (performance.now() - moving < 160) {
        clearTimeout(settle);
        settle = setTimeout(redraw, 180);
        return lay(c, "low");
      }
      ground.canvas.width = Math.round(width * ratio);
      ground.canvas.height = Math.round(height * ratio);
      ground.c.setTransform(ratio, 0, 0, ratio, 0, 0);
      lay(ground.c, "high");
      ground.key = key;
    }
    c.drawImage(ground.canvas, 0, 0, width, height);
  }

  let settle;
  function printTerritories(c, materialMap) {
    const key = [areas, traceId, width, height, ratio, layers["Group vassals by overlord"], layers["Internal borders"], materialMap, theme, world?.shore()];
    const same = plate.key?.every((v, i) => v === key[i]);
    const still = same && plate.scale === scale && plate.lean === lean && plate.left === left && plate.top === top;
    const now = performance.now();
    // During a gesture, move the finished plate and repaint as often as
    // this device can afford. Repaint sharply once the map comes to rest.
    const wait = plate.cost < 11 ? 0 : clamp(plate.cost * 3, 60, 220);
    if (!still && same && now - moving < 160 && now - plate.time < wait) {
      clearTimeout(settle);
      settle = setTimeout(redraw, 180);
    } else if (!still) {
      paintTerritories(materialMap);
      Object.assign(plate, { key, scale, lean, left, top, time: performance.now() });
      plate.cost = performance.now() - now;
    }
    const k = scale / plate.scale;
    c.globalCompositeOperation = "multiply";
    const frame = [left - plate.left * k, top - plate.top * k, width * k, height * k];
    c.drawImage(plate.canvas, ...frame);
    if (P.ground && !still) {
      // Shade the land a moving plate has not reached yet.
      c.beginPath();
      c.rect(0, 0, width, height);
      c.rect(...frame);
      c.fillStyle = P.ground;
      c.fill("evenodd");
    }
    c.globalCompositeOperation = "source-over";
  }
  function draw(c, s, materialMap) {
    printGround(c);
    printTerritories(c, materialMap);
    c.save();
    enter(c);
    world?.glaciers(c);
    c.lineJoin = "round";
    for (const x of areas)
      if (area(x) && (hover === x || selected === x.id || quarter?.places.includes(x.id))) {
        const marked = quarter?.places.includes(x.id);
        c.fillStyle = marked ? "#ffffff38" : "#ffffff2e";
        c.fill(path(x.shape), "evenodd");
        c.lineWidth = (marked ? 2.6 : 1.9) / s;
        c.strokeStyle = marked ? P.accent : tone(realmColor(x)).ink;
        c.stroke(path(x.shape));
      }
    c.restore();
    drawSeats(c);
    geoLayer(c);
    drawRoutes(c);
    hits = [];
    const labelLeft = width <= 760
      ? 0 : $("narrative").getBoundingClientRect().right;
    // Keep lettering clear of the panels that float over the map.
    const occupied = ["key", "tools", "zoom", "trace"]
      .map((id) => $(id).getBoundingClientRect())
      .filter((r) => r.width)
      .map((r) => [(r.left + r.right) / 2, (r.top + r.bottom) / 2, r.width, r.height]);
    const labelTop = width <= 760 ? $("chapter").getBoundingClientRect().bottom + 4 : 4;
    const labelBottom = (width <= 760 ? $("narrative") : document.querySelector("footer"))
      .getBoundingClientRect().top;
    const marching = new Set();
    for (const [, e] of tracks) {
      if (!e.proposed) continue;
      marching.add(e.id);
      const tip = scale < 34 ? 10 : 18;
      occupied.push([...point(e.points.at(-1)), tip, tip]);
    }
    function fits(x, y, w, h) {
      if (x - w / 2 < labelLeft || x + w / 2 > width || y - h / 2 < labelTop || y + h / 2 > labelBottom)
        return false;
      if (
        occupied.some(
          ([a, b, u, v]) =>
            Math.abs(a - x) < (w + u) / 2 + 4 &&
            Math.abs(b - y) < (h + v) / 2 + 4,
        )
      )
        return false;
      occupied.push([x, y, w, h]);
      return true;
    }
    c.textAlign = "center";
    c.textBaseline = "middle";
    for (const [lat, lon, name] of world ? world.seas() : D.seas) {
      const [x, y] = point([lat, lon]);
      const size = clamp(scale * 0.82, 12, 24);
      c.font = "italic 500 " + size + "px Lora,serif";
      c.fillStyle = P.seaInk + "d9";
      c.letterSpacing = size * 0.15 + "px";
      if (fits(x, y, c.measureText(name).width, size)) c.fillText(name, x, y);
    }
    c.letterSpacing = "0px";
    function dot(e, size, fill, stroke) {
      const [x, y] = point(pos(e));
      c.beginPath();
      if (e.symbol === "Fort") {
        for (const [dx, dy] of [[-1,1],[-1,-1],[-.5,-1],[-.5,-.4],[0,-.4],[0,-1],[.5,-1],[.5,-.4],[1,-.4],[1,1]])
          c.lineTo(x + size * dx, y + size * dy);
        c.closePath();
      } else if (e.symbol === "Archaeological site") {
        c.moveTo(x, y - size);
        c.lineTo(x + size, y);
        c.lineTo(x, y + size);
        c.lineTo(x - size, y);
        c.closePath();
      } else c.arc(x, y, size, 0, Math.PI * 2);
      c.fillStyle = fill;
      c.fill();
      if (e.model) {
        c.strokeStyle = P.ring;
        c.lineWidth = 4;
        c.stroke();
      }
      c.strokeStyle = stroke;
      c.lineWidth = e.model ? 1.7 : 1;
      c.stroke();
      hits.push([x, y, Math.max(size + 4, 7), e]);
    }
    const towns = world ? world.towns() : outstanding(cities),
      shrines = outstanding(monuments),
      courts = world ? world.capitals() : seats,
      lettered = world ? world.outlined() : areas;
    explain(towns, shrines, courts);
    for (const e of [...shrines].reverse()) sign(c, e, P.ring);
    for (const e of towns) {
      if (materialMap && e.material) occupied.push([...point(pos(e)), 9, 9]);
      if (budding(e)) {
        c.globalAlpha = 0.62;
        dot(e, scale > 36 ? 3 : 2.3, P.ring, P.town);
        c.globalAlpha = 1;
      } else if (harbour(e)) anchor(c, e, P.ring, e.port ? P.town : P.port);
      else if (e.tier && !e.symbol) dot(e, (scale > 36 ? 3 : 2.3) + (e.tier > 3 ? 0.5 : 0), P.town, P.ring);
      else dot(e, e.symbol === "Fort" ? (scale > 55 ? 6 : 3) : e.symbol && e.symbol !== "Urban continuity" ? 4.2 : scale > 36 ? 2.7 : 2.1,
        e.symbol === "Fort" ? P.fort
          : e.symbol === "Archaeological site" || e.material ? P.site : P.town, P.ring);
    }
    if (layers.Capitals)
      for (const e of courts) {
        if (e.model) {
          dot(e, scale < 34 ? 3.5 : 5.5, "transparent", P.accent);
          const [x, y] = point(pos(e));
          occupied.push([x, y, 10, scale < 34 ? 5 : 10]);
        } else if (harbour(e)) anchor(c, e, P.ring, P.ink);
        else {
          // The seat of a minor court is a plain point until enlarged.
          const land = areas.find((a) => a.id === e.id && area(a));
          const minor = scale < 34 && (!land || Math.sqrt(area(land)) * scale < (land.status === "control" ? 30 : 62));
          if (minor) dot(e, 1.5, P.ink + "c4", P.ring + "80");
          else dot(e, scale > 34 ? 3 : 2.2, P.seat, P.seatLine);
        }
      }
    for (const e of lettered)
      if (!area(e)) dot(e, scale > 34 ? 4 : 3.2, tone(realmColor(e)).line, P.ring);
    if (layers.Events)
      for (const e of events)
        if (e.year === year && e.pos && (!world || world.inFrame(e))) {
          dot(e, 9.5, P.accent + "18", P.accent);
          dot(e, 3.4, P.accent, P.ring);
          const [x, y] = point(e.pos);
          occupied.push([x, y, 18, 18]);
        }
    const seen = new Set();
    function label(e, text, fontSize, capital = false, anchor = e) {
      let [x, y] = point(pos(anchor));
      if (capital || !area(e)) y += 12;
      const large = fontSize >= 18 && !capital;
      c.letterSpacing = large ? fontSize * 0.1 + "px" : "0.2px";
      c.font =
        (e.status === "region" || e.status === "people" || budding(e)
          ? "italic 500 "
          : capital || large
            ? "500 "
            : "600 ") +
        fontSize +
        "px Lora,serif";
      if (large) {
        // Centre a great realm's name and open its letters across the land.
        // Look past small enclaves on the way.
        const k = holder(x, y);
        const extent = (dir) => {
          let end = x;
          for (let u = x, gap = 0; k && gap < 7 && u > labelLeft && u < width; u += 4 * dir)
            if (holder(u, y) === k) (end = u), (gap = 0);
            else gap++;
          return end;
        };
        const a = extent(-1), b = extent(1);
        const bare = c.measureText(text).width;
        if (k && b - a < bare) {
          // Keep a long name on its own land.
          fontSize = Math.round(Math.max(15, fontSize * 0.7, (fontSize * (b - a)) / bare));
          c.font = "500 " + fontSize + "px Lora,serif";
          c.letterSpacing = fontSize * 0.06 + "px";
        } else if (k) {
          x += clamp((a + b) / 2 - x, -0.2 * (b - a), 0.2 * (b - a));
          const extra = (0.62 * (b - a) - bare) / text.length;
          c.letterSpacing = clamp(fontSize * 0.1 + extra, fontSize * 0.1, fontSize * 0.42) + "px";
        }
      }
      if (!capital && area(e) && solid(e) && !guide(e) &&
          (x < labelLeft || x > width || y < labelTop || y > labelBottom)) {
        const place = clearing(e, c.measureText(text).width, fontSize, [labelLeft, labelTop, width, labelBottom]);
        if (place) [x, y] = place;
      }
      // Reserve the two lines together for a proposed identification.
      const stacked = e.setting && e.subtitle;
      let w = c.measureText(text).width;
      const h = stacked ? fontSize + 14 : fontSize;
      if (stacked) {
        c.save();
        c.font = "500 " + Math.max(10, fontSize * 0.7) + "px Lora,serif";
        w = Math.max(w, c.measureText(e.subtitle).width);
        c.restore();
      }
      if (!fits(x, y, w, h)) {
        if ((e.material || (e.culture && materialMap)) && e.status) {
          // A small settlement area can have both a seat and an excavation.
          // Offer short offsets, favouring the centre line of the area.
          const dy = h + 4, dx = clamp(w / 3, 14, 22);
          const shifts = [[0, -dy], [0, dy], [dx, -dy], [-dx, -dy],
            [dx, dy], [-dx, dy], [0, -dy * 1.5], [0, dy * 1.5],
            [dx + 10, 0], [-dx - 10, 0]];
          // Prefer the local territory. An adjacent kingdom's colour
          // would make the displaced label read as its neighbour's.
          const ground = ([u, v]) => at(x + u, y + v).find(vedicPolity);
          const free = ([u, v]) => fits(x + u, y + v, w, h);
          let offset = vedicPolity(e)
            ? shifts.find(d => ground(d) === e && free(d)) ||
              shifts.find(d => !ground(d) && free(d))
            : shifts.find(free);
          if (!offset && marching.has(e.id)) {
            // Try farther along the tract, clear of its seat and the arrowhead.
            const step = Math.min(w / 2 + 25, scale * 0.85);
            offset = [[-step, dy / 2], [step, dy / 2]].find(([u, v]) =>
              at(x + u, y + v).includes(e) && fits(x + u, y + v, w, h));
          }
          if (offset) {
            x += offset[0];
            y += offset[1];
          } else {
            if (scale >= 34 && !vedicPolity(e)) return false;
            // Use outside space with a leader back to the area.
            const outer = x > width / 2 ? 1 : -1;
            const sides = marching.has(e.id) ? [outer, -outer] : [outer];
            const rises = [0, -dy, dy, -2 * dy, 2 * dy];
            const placement = sides.flatMap(side => rises.map(rise =>
              [side, (w / 2 + 24) * side, rise]
            )).find(([, u, v]) => !ground([u, v]) && fits(x + u, y + v, w, h));
            if (!placement) return false;
            const [side, step, rise] = placement;
            c.beginPath();
            c.moveTo(x, y);
            c.lineTo(x + 20 * side, y + rise);
            c.strokeStyle = P.minor + "99";
            c.lineWidth = 1;
            c.stroke();
            x += step;
            y += rise;
          }
        } else if (materialMap && e.material && e.kind === "Cities") {
          // In a dense group, tuck the name beside its own diamond.
          const dx = w / 2 + 10;
          const offset = [[0, -27], [dx, -12], [-dx, -12], [dx, 0], [-dx, 0]]
            .find(([u, v]) => fits(x + u, y + v, w, h));
          if (!offset) return false;
          x += offset[0];
          y += offset[1];
        } else if (capital) {
          // A capital often shares its anchor with a polity name.
          const beside = e.tier ? [14, 22, -14, -22].flatMap((dx) => [-12, -22, -2].map((dy) => [dx + Math.sign(dx) * w / 2, dy])) : [];
          const other = [[0, -25], [0, 14], [0, -40], ...beside].find(([dx, dy]) => fits(x + dx, y + dy, w, fontSize));
          if (!other) return false;
          x += other[0];
          y += other[1];
        } else {
        if (!area(e) || (fontSize < 16 && !["occupation", "region"].includes(e.status))) return false;
        // Keep a large realm's name on its main extent when a marker
        // occupies the anchor. Only shift to another interior point.
        const offsets = [-1, 1, -2, 2].map((n) => n * fontSize);
        c.save();
        c.resetTransform();
        const dy = offsets.find(
          (offset) =>
            c.isPointInPath(
              path(anchor.shape),
              ...back(x, y + offset),
              "evenodd",
            ) && fits(x, y + offset, w, fontSize),
        );
        c.restore();
        if (!dy) return false;
        y += dy;
        }
      }
      if (stacked) y -= 7;
      c.lineJoin = "round";
      c.lineWidth = capital ? 2.4 : large ? 3.4 : 2.8;
      const t = capital || !e.status ? null : tone(realmColor(e));
      c.strokeStyle = t && !guide(e) ? t.halo : P.halo;
      c.fillStyle =
        e.kind === "Monuments" ? monumentInk(e)
          : e.kind === "Cities"
          ? budding(e) ? P.minor + "b0" : (e.material ? P.siteInk : P.minor)
          : (e.status === "region" || e.status === "people") && !e.culture
            ? P.region
            : t ? t.ink : P.ink;
      c.globalAlpha = capital ? 0.72 : 0.6;
      c.strokeText(text, x, y);
      c.globalAlpha = 1;
      c.fillText(text, x, y);
      if (e.subtitle) {
        const small = world ? clamp(Math.round(fontSize * 0.55), 10, 13) : Math.max(10, fontSize * 0.7);
        c.font = "500 " + small + "px Lora,serif";
        c.letterSpacing = "0px";
        const sy = y + fontSize / 2 + 8;
        const sw = c.measureText(e.subtitle).width;
        if (stacked || fits(x, sy, sw, 10)) {
          c.strokeText(e.subtitle, x, sy);
          c.fillText(e.subtitle, x, sy);
          hits.push([x, sy, 7, e, sw / 2]);
        }
      }
      hits.push([x, y, fontSize / 2 + 2, e, w / 2]);
      return true;
    }
    // Composed empires need a label over the centre of their holdings.
    // Snap the weighted centre to an actual member, never to an empty gap.
    const imperial = layers["Group vassals by overlord"] && scale < 34;
    // The great sites of the long ages are named before their peoples.
    if (year < recorded) for (const e of towns) if (e.rank > 3) label(e, e.name, 12, true);
    if (world && layers.Names) world.letter(label, [labelLeft, labelTop, width, labelBottom], seen, true);
    if (layers.Names && imperial) {
      const groups = new Map();
      for (const e of lettered) {
        if (!area(e) || guide(e) || contested(e) || ["revenue","ascendancy"].includes(e.status)) continue;
        const id = head(e);
        if (traceId && id !== traceId) continue;
        if (!groups.has(id)) groups.set(id, { mass: 0, lat: 0, lon: 0, parts: [] });
        const g = groups.get(id);
        const [lat, lon] = pos(e);
        g.lat += lat * area(e);
        g.lon += lon * area(e);
        g.mass += area(e);
        g.parts.push(e);
      }
      for (const [id, g] of [...groups].sort((a,b) => b[1].mass - a[1].mass)) {
        const span = Math.sqrt(g.mass) * scale;
        if (span < 115 || !g.parts.some(e => e.id !== id)) continue;
        const ruler = g.parts.find(e => e.id === id);
        if (!ruler || seen.has(id)) continue;
        const dist = e => Math.hypot(pos(e)[0]-g.lat/g.mass, pos(e)[1]-g.lon/g.mass);
        const name = ruler.name.split(" (")[0].toUpperCase();
        const size = clamp(Math.round(11 + span * 0.06), 15, name.length > 12 ? 21 : 28);
        for (const member of g.parts.sort((a,b) => dist(a)-dist(b))) {
          if (label(ruler, name, size, false, member)) {
            seen.add(id);
            break;
          }
        }
      }
    }
    // Prefer the selected people and current generation on crowded early maps.
    const focus = new Set(figures.filter(f => f.year === year).map(f => f.id));
    const featured = new Set(quarters.flatMap(q => q.places));
    const labelPriority = e => e.culture ? 4 :
      e.setting && (e.id === selected || quarter?.places.includes(e.id)) ? 0 :
      featured.has(e.id) ? 0.5 :
      e.setting && (marching.has(e.id) || focus.has(e.id) || e.subtitle) ? 1 : guide(e) ? 3 : 2;
    if (layers.Names)
      for (const e of [...lettered].sort((a, b) => labelPriority(a) - labelPriority(b))) {
        if (e.members) continue;
        if (traceId && head(e) !== traceId) continue;
        if (e.context && e.status !== "occupation" &&
            areas.some((a) => a.status === "occupation" && a.context) &&
            at(...point(pos(e))).some((a) => a.status === "occupation")) continue;
        if (guide(e)) {
          const [x, y] = point(pos(e));
          if (
            x < 0 ||
            x > width ||
            y < 0 ||
            y > height ||
            at(x, y).some((a) => !guide(a) && !contested(a))
          )
            continue;
        }
        if (e.status === "ascendancy" || contested(e) || e.status === "revenue" || seen.has(e.id)) continue;
        const span = Math.sqrt(area(e)) * scale;
        if (!e.setting && imperial && !traceId && e.id !== selected && span < (head(e) !== e.id ? 55 : 29) && e.status !== "occupation") continue;
        if (!e.setting && span < (e.context ? 14 : 17) && scale < 32 && e.id !== selected && e.status !== "occupation")
          continue;
        const size =
          e.culture && materialMap ? clamp(Math.round(10 + span * 0.032), 12, 18) :
          e.setting && e.subtitle ? 13 :
          e.material && scale < 34 ? 10 :
          e.status === "region" ? (e.material && scale >= 38 ? 13 : 11)
            : clamp(Math.round(9 + span * 0.065), 11, 30);
        const name = e.setting && (e.subtitle || e.fullName) ? e.name :
          e.setting && scale < 72 && !(selected === e.id || (scale >= 34 && focus.has(e.id))) ? e.name.split(" (")[0] : e.context && e.status === "occupation"
          ? (called(e.id) || e.name)
          : scale >= 34 && !e.subtitle ? e.name : e.name.split(" (")[0];
        const text = size >= 18 ? name.toUpperCase() : name;
        if (label(e, text, size) ||
            (!(e.setting && e.subtitle) && name.includes(" (") && label(e, name.split(" (")[0], size)))
          seen.add(e.id);
      }
    if (world && layers.Names) world.letter(label, [labelLeft, labelTop, width, labelBottom], seen);
    // The place looked for comes first, then what was destroyed.
    const first = (e) => ruined(e) || (e.tier && e.id === selected);
    for (const e of [...towns, ...shrines]) if (first(e)) label(e, e.name, 11, true);
    if (layers.Capitals)
      for (const e of courts)
        if (
          (!e.model || (scale >= 86 && !cities.some((x) => near(x, e))) || selected === e.id) &&
          (!traceId || head(e) === traceId) &&
          (scale >= 32 || (e.tier && scale >= TIERS.Cities[e.tier]) || areas.some((a) => a.id === e.id && area(a) > 40))
        )
          label(e, e.label || e.name.split(" (")[0], 12, true);
    for (const e of towns)
      if (!first(e) && (e.tier || scale > 13 || year < recorded || (!world && e.confidence === "high"))) label(e, e.name, e.tier > 4 ? 12 : 11, true);
    for (const e of shrines) if (!first(e)) label(e, e.name, 11, true);
    geoLabels(c, fits, labelLeft);
    c.letterSpacing = "0px";
  }
  return draw;
}
