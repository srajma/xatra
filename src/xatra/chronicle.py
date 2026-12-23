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


AUDIO_MIME = {
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".m4a": "audio/mp4",
    ".webm": "audio/webm",
    ".wav": "audio/wav",
}


def export(
    data,
    articles,
    relief,
    output,
    *,
    split=False,
    terms=None,
    template=None,
    soundtracks=None,
):
    """Write one offline HTML, or defer article/audio download with split=True.

    A custom template string may use the same @@ placeholders for static atlases.
    Article values are trusted editorial HTML. Shape paths are in thousandths
    of a degree, x east and y south. Positions are [latitude, longitude].
    Periods use Xatra's inclusive start and exclusive end.
    ``soundtracks`` optionally maps numeric speed strings (e.g. "5", "15", "40")
    to audio file paths on disk.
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
    terms_url = ""
    if terms:
        # Already gzip compressed. Fetch separately on the first passage query.
        blob = Path(terms).read_bytes()
        if split:
            terms_url = f"terms-{hashlib.sha256(blob).hexdigest()[:16]}.bin"
            (output.parent / terms_url).write_bytes(blob)
        else:
            terms_url = "data:application/octet-stream;base64," + encode(blob)
    soundtrack_urls = {}
    if soundtracks:
        for speed, path in sorted(
            ((str(k), Path(v)) for k, v in soundtracks.items()),
            key=lambda item: float(item[0]),
        ):
            blob = path.read_bytes()
            ext = path.suffix.lower() or ".mp3"
            if split:
                name = f"soundtrack-{speed}-{hashlib.sha256(blob).hexdigest()[:16]}{ext}"
                (output.parent / name).write_bytes(blob)
                soundtrack_urls[speed] = name
            else:
                mime = AUDIO_MIME.get(ext, "audio/mpeg")
                soundtrack_urls[speed] = f"data:{mime};base64,{encode(blob)}"
    if template is None:
        template = (ROOT / "chronicle.html").read_text()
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
        .replace(
            "@@SOUNDTRACKS@@",
            json.dumps(soundtrack_urls, ensure_ascii=False, separators=(",", ":")),
        )
    )
    output.write_text(result, encoding="utf-8")
