"""Export a trusted, precompiled territorial timeline as a portable canvas atlas."""

import base64
import gzip
import hashlib
import html
import json
from pathlib import Path

ROOT = Path(__file__).parent


def encode(data):
    return base64.b64encode(data).decode("ascii")


def pack(obj):
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return gzip.compress(raw.encode(), compresslevel=7, mtime=0)


def export(data, articles, relief, output, *, split=False, terms=None,
           template=None, dark_relief=None, print_relief=None, detail=None, music=None):
    """Write one offline HTML, or defer article download with split=True.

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
    packed apart and fetched with the first year that shows seats.
    Article values are trusted editorial HTML. Shape paths are in thousandths
    of a degree, x east and y south. Positions are [latitude, longitude].
    Periods use Xatra's inclusive start and exclusive end.
    """
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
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
        if split:
            data["seats"] = f"seats-{hashlib.sha256(blob).hexdigest()[:16]}.bin"
            (output.parent / data["seats"]).write_bytes(blob)
        else:
            data["seats"] = "data:application/octet-stream;base64," + encode(blob)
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
    if "@@THEME@@" in template:
        theme = (ROOT / "chronicle-theme.js").read_text()
        def webp(path):
            return "data:image/webp;base64," + encode(Path(path).read_bytes()) if path else ""

        night = webp(dark_relief)
        theme = theme.replace("@@PRINT@@", webp(print_relief)).replace("@@DETAIL@@", webp(detail))
        template = template.replace("@@THEME@@", theme.replace("@@NIGHT@@", night))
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
        .replace("@@DATA@@", encode(pack(data)))
        .replace("@@ARTICLES@@", archive_url)
        .replace("@@TERMS@@", terms_url)
        .replace("@@MUSIC@@", json.dumps(tracks))
    )
    output.write_text(result, encoding="utf-8")
