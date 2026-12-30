"""Export a trusted, precompiled territorial timeline as a portable canvas atlas."""

import base64
import gzip
import hashlib
import html
import json
import re
from pathlib import Path

ROOT = Path(__file__).parent
# Preload the plates of the reader's theme, chosen as in chronicle-theme.js.
PLATE_HINT = """try {
  const [day, night, print, detail] = @@PLATES@@;
  for (const href of print && localStorage.getItem("xatra-style") === "print" ? [print, detail]
    : [night && localStorage.getItem("xatra-theme") === "dark" ? night : day])
    if (href) document.head.append(Object.assign(document.createElement("link"), { rel: "preload", as: "image", href }));
} catch {}"""


def encode(data):
    return base64.b64encode(data).decode("ascii")


def pack(obj):
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return gzip.compress(raw.encode(), compresslevel=7, mtime=0)


def export(data, articles, relief, output, *, split=False, terms=None,
           template=None, dark_relief=None, print_relief=None, detail=None, music=None,
           lines=None, tiles=None, glacial=None, shelves=None):
    """Write one offline HTML, or a small page beside its files with split=True.

    split=True writes the map data, relief plates, articles, soundtracks and
    other archives as files with content-hashed names next to the page, which
    names each of them in plain text. The page stays under half a megabyte, so
    search engines read it whole, and starts fetching the first map's files
    from its head.

    A custom template string may use the same @@ placeholders for static atlases.
    Templates with @@THEME@@ include the atlas theme script. Pass a matching
    dark_relief WebP to enable the light/dark switch.
    print_relief enables the Print renderer using data["basemap"] (bounds,
    coast and streams). The optional finer tile covers basemap["detail"].
    music maps years per second to MP3 paths, each edited to the full
    playback duration at that speed. Other modes repeat the longest edit.
    Set data["musicTail"] to the seconds of music after the final map cue
    included in each edit.
    An optional data["pace"] lists [start, end, years per second] stretches
    that every faster speed slows down to (the edits must include them).
    An optional data["seats"] (constituency results, see chronicle.html) is
    packed apart and fetched with the first year that shows seats. data["polls"]
    lists other parliaments of a world atlas: id, name, house, box, cover, from,
    to, ref, and data with shapes, parties and elections in the same form.
    lines holds the shared border lines of a world atlas (data["world"], layout
    in chronicle-world.js); its territories follow the shapes that have paths.
    tiles names a folder of finer relief squares ({day,night,print}-col-row.webp),
    used with split only and fetched as they come into view.
    An optional data["stretch"] of a world atlas lists [from, to, years, grain]
    ages before its recorded years, where one step of the slider is that many
    years. glacial (gzipped JSON) holds the coasts and ice sheets of those ages:
    seas, ices, when and cells, as chronicle-world.js reads them, and shelves
    the pictures of the drowned land, {day, night, print} to WebP paths.
    Article values are trusted editorial HTML. Shape paths are in thousandths
    of a degree, x east and y south. Positions are [latitude, longitude].
    Periods use Xatra's inclusive start and exclusive end.
    """
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)

    def store(name, blob, kind):
        """The address of a file: next to the page, or inside it."""
        if not split:
            return f"data:{kind};base64," + encode(blob)
        stem, ext = name.rsplit(".", 1)
        name = f"{stem}-{hashlib.sha256(blob).hexdigest()[:16]}.{ext}"
        (output.parent / name).write_bytes(blob)
        return name

    archive = pack(articles)
    if split:
        filename = f"articles-{hashlib.sha256(archive).hexdigest()[:16]}.bin"
        (output.parent / filename).write_bytes(archive)
        archive_url = filename
    else:
        archive_url = "data:application/octet-stream;base64," + encode(archive)
    if data.get("seats") is not None:
        data = dict(data)
        blob = pack(data.pop("seats"))
        data["seats"] = store("seats.bin", blob, "application/octet-stream")
    files = {}
    if data.get("polls"):
        # The seats of other parliaments: one file a country, fetched as it comes into view.
        data = dict(data)
        files["polls"] = [
            {**{k: v for k, v in book.items() if k != "data"}, "url": store(f"polls-{book['id']}.bin", pack(book["data"]), "application/octet-stream")}
            for book in data.pop("polls")
        ]
    if (split or lines is not None) and isinstance(data.get("seats"), str) and (template is None or "@@FILES@@" in template):
        data = dict(data)
        files["seats"] = data.pop("seats")
    if lines is not None:
        # A world is large. Keep its parts out of the page, named in plain text.
        files["lines"] = store("lines.bin", gzip.compress(lines, compresslevel=9, mtime=0), "application/octet-stream")
        if tiles and split:
            files["tiles"] = {
                style: {
                    f.stem.split("-", 1)[1]: store("relief.webp", f.read_bytes(), "image/webp")
                    for f in sorted(Path(tiles).glob(f"{style}-*-*.webp"))
                }
                for style in ("day", "night", "print")
            }
        if glacial:
            files["glacial"] = store("glacial.bin", Path(glacial).read_bytes(), "application/octet-stream")
            files["shelves"] = {style: store("relief.webp", Path(path).read_bytes(), "image/webp") for style, path in shelves.items()}
    terms_url = ""
    if terms:
        # Already gzip compressed. Fetch separately on the first passage query.
        blob = Path(terms).read_bytes()
        if split:
            terms_url = f"terms-{hashlib.sha256(blob).hexdigest()[:16]}.bin"
            (output.parent / terms_url).write_bytes(blob)
        else:
            terms_url = "data:application/octet-stream;base64," + encode(blob)
    tracks = {}
    for speed, path in (music or {}).items():
        blob = Path(path).read_bytes()
        if split:
            name = f"music-{hashlib.sha256(blob).hexdigest()[:16]}.mp3"
            (output.parent / name).write_bytes(blob)
            tracks[speed] = name
        else:
            tracks[speed] = "data:audio/mpeg;base64," + encode(blob)
    if template is None:
        template = (ROOT / "chronicle.html").read_text()
        template = template.replace("@@PRINT_CSS@@", (ROOT / "chronicle-print.css").read_text())
        template = template.replace("@@PRINT_JS@@", (ROOT / "chronicle-print.js").read_text())
        template = template.replace("@@MUSIC_JS@@", (ROOT / "chronicle-music.js").read_text())
        template = template.replace("@@WORLD_JS@@", (ROOT / "chronicle-world.js").read_text() if lines is not None else "")
    people = lines is not None  # a world names peoples without a state
    ways = [("archaic", "Other humans"), ("foragers", "Foragers"), ("farmers", "Farmers and herders" if data.get("stretch") else "People")]
    template = template.replace("@@WORLD_KEY@@", "".join(f'<div data-way="{way}">{name} <span></span></div>' for way, name in ways) if people else "")
    template = template.replace("@@WORLD_KEY_PRINT@@", "".join(f'<p data-way="{way}"><i></i>{name}</p>' for way, name in ways) if people else "")
    data_url = store("data.bin", pack(data), "application/octet-stream")
    plates = []
    if "@@THEME@@" in template:
        theme = (ROOT / "chronicle-theme.js").read_text()
        plates = [store("relief.webp", Path(path).read_bytes(), "image/webp") if path else ""
                  for path in (relief, dark_relief, print_relief, detail)]
        for mark, url in zip(("data:image/webp;base64,@@RELIEF@@", "@@NIGHT@@", "@@PRINT@@", "@@DETAIL@@"), plates):
            theme = theme.replace(mark, url)
        template = template.replace("@@THEME@@", theme)
    if split:
        # Fetch the first map's files while the rest of the page is still arriving.
        hints = "".join(f'<link rel="preload" href="{url}" as="fetch" crossorigin />\n'
                        for url in (data_url, files.get("lines")) if url)
        if plates:
            hints += "<script>" + PLATE_HINT.replace("@@PLATES@@", json.dumps(plates)) + "</script>\n"
        template = re.sub(r'<meta name="viewport"[^>]*>\n?', lambda m: m[0] + hints, template, count=1)
    result = (
        template.replace("@@TITLE@@", html.escape(data["title"]))
        .replace(
            "@@FONT@@", encode((ROOT / "lora-latin-wght-normal.woff2").read_bytes())
        )
        .replace(
            "@@EXT@@", encode((ROOT / "lora-latin-ext-wght-normal.woff2").read_bytes())
        )
        .replace("@@LICENSE@@", (ROOT / "Lora-OFL.txt").read_text())
        .replace("@@RELIEF@@", encode(Path(relief).read_bytes()))
        .replace("data:application/octet-stream;base64,@@DATA@@", data_url)
        .replace("@@FILES@@", json.dumps(files, separators=(",", ":")))
        .replace("@@ARTICLES@@", archive_url)
        .replace("@@TERMS@@", terms_url)
        .replace("@@MUSIC@@", json.dumps(tracks))
    )
    output.write_text(result, encoding="utf-8")
