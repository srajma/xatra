import base64
import gzip
import json
import re
from shapely.geometry import Polygon, mapping

from xatra import chronicle, loaders, paxmax


def test_gadm_index_boundaries_cache_and_clear():
    features = [
        {"properties": {"GID_1": gid}}
        for gid in ("IND.1", "IND.1_2", "IND.1.2", "IND.10")
    ]
    collection = {"features": features}
    assert loaders._gadm_features("a", collection, 1, "IND.1") == features[:3]
    assert loaders._gadm_features("b", collection, 1, "IND.10") == features[3:]
    assert loaders._gadm_features("a", {"features": []}, 1, "IND.1") == []
    loaders.clear_file_cache()
    assert not loaders._gadm_indices


def test_label_location_without_geojson_roundtrip(monkeypatch):
    for coords in [
        [(0, 0), (2, 0), (2, 2), (0, 2)],
        [(0, 0), (0, 6), (1, 6), (1, 1), (8, 1), (8, 0)],
    ]:
        poly = Polygon(coords)
        expected = paxmax._compute_centroid_for_geometry(mapping(poly))
        with monkeypatch.context() as patch:
            patch.setattr(paxmax, "shape", lambda _: None)
            assert (
                paxmax._compute_centroid_for_geometry(mapping(poly), geom=poly)
                == expected
            )


def test_chronicle_export(tmp_path):
    articles = {"a": "Mahājanapadas"}
    relief = tmp_path / "relief.webp"
    relief.write_bytes(b"image")
    output = tmp_path / "atlas.html"
    for split in (False, True):
        chronicle.export({"title": "A & B"}, articles, relief, output, split=split)
        text = output.read_text()
        assert "@@" not in text
        assert "A &amp; B" in text
        if split:
            (path,) = tmp_path.glob("articles-*.bin")
            assert path.name in text
            assert json.loads(gzip.decompress(path.read_bytes())) == articles


def test_split_page_stays_small(tmp_path):
    """Search engines read the first 2 MB of a page: data and plates go beside it, whatever the template."""
    plates = {}
    for name in ("relief", "dark_relief", "print_relief", "detail"):
        plates[name] = tmp_path / f"{name}.webp"
        plates[name].write_bytes(name.encode() * 200_000)
    relief = plates.pop("relief")
    data = {"title": "Atlas", "regions": [str(i) for i in range(300_000)], "seats": {"elections": []}}
    custom = """<html><meta name="viewport" content="width=device-width" /><title>@@TITLE@@</title>
<script>const dataURL="data:application/octet-stream;base64,@@DATA@@", articlesURL="@@ARTICLES@@";
@@THEME@@</script></html>"""
    for name, template in (("chronicle", None), ("custom", custom)):
        output = tmp_path / name / "index.html"
        chronicle.export(data, {}, relief, output, split=True, template=template, **plates)
        text = output.read_text()
        assert len(text.encode()) < 600_000 and "@@" not in text
        assert "data:application/octet-stream" not in text and "data:image/webp" not in text
        files = {f.name for f in output.parent.iterdir()} - {"index.html"}
        assert len([f for f in files if f.startswith("relief-")]) == 4
        (packed,) = output.parent.glob("data-*.bin")
        apart = json.loads(gzip.decompress(packed.read_bytes()))
        assert all(f'"{f}"' in text or f == apart.get("seats") for f in files)
        assert ("seats" in apart) == (template is not None)  # a template without @@FILES@@ finds them in the data
        assert f'<link rel="preload" href="{packed.name}" as="fetch" crossorigin />' in text
        assert text.index('rel="preload"') < text.index("<title>")


def test_embedded_map_styles(tmp_path):
    relief = tmp_path / "plate.webp"
    relief.write_bytes(b"image")
    output = tmp_path / "map.html"
    chronicle.export(
        {"title": "Atlas"}, {}, relief, output,
        dark_relief=relief, print_relief=relief, detail=relief,
    )
    text = output.read_text()
    assert "@@" not in text
    assert text.count("data:image/webp;base64,aW1hZ2U=") == 4
    assert "function createPrintRenderer()" in text
    assert 'id="print-style"' in text
    assert "riverPhase" in text and 'id="riversKey"' in text and "geoJump" in text


def test_seats_packed_apart(tmp_path):
    seats = {"parties": [["Party", "P", "#8fd16a", "inc", ""]], "stripes": [], "shapes": [], "elections": []}
    relief = tmp_path / "relief.webp"
    relief.write_bytes(b"image")
    output = tmp_path / "atlas.html"
    data = {"title": "Atlas", "seats": seats}
    chronicle.export(data, {}, relief, output, split=True)
    assert data["seats"] is seats  # the caller's dataset is left alone
    (path,) = tmp_path.glob("seats-*.bin")
    assert json.loads(gzip.decompress(path.read_bytes())) == seats
    chronicle.export(data, {}, relief, output)
    blob = re.search(r'unpack\("data:application/octet-stream;base64,([^"]+)', output.read_text())[1]
    packed = json.loads(gzip.decompress(base64.b64decode(blob)))["seats"]
    assert packed.startswith("data:application/octet-stream;base64,")
    assert json.loads(gzip.decompress(base64.b64decode(packed.split(",", 1)[1]))) == seats


def test_world_atlas_files(tmp_path):
    plate = tmp_path / "relief.webp"
    plate.write_bytes(b"image")
    squares = tmp_path / "squares"
    squares.mkdir()
    (squares / "day-0-1.webp").write_bytes(b"square")
    data = {"title": "World", "world": True, "regions": []}
    output = tmp_path / "world" / "index.html"
    chronicle.export(
        data, {"a": "Essay"}, plate, output, split=True,
        dark_relief=plate, print_relief=plate, lines=b"XWA1", tiles=squares,
        glacial=plate, shelves={"day": plate, "night": plate, "print": plate},
    )
    assert data == {"title": "World", "world": True, "regions": []}
    text = output.read_text()
    assert "@@" not in text and "function createWorld" in text
    names = {f.name for f in output.parent.iterdir()} - {"index.html"}
    assert all(name in text for name in names)  # a site's checks read them there
    (lines,) = output.parent.glob("lines-*.bin")
    assert gzip.decompress(lines.read_bytes()) == b"XWA1"
    assert any((output.parent / name).read_bytes() == b"square" for name in names)

    chronicle.export(data, {}, plate, tmp_path / "one.html", lines=b"XWA1", tiles=squares)
    assert len(list(tmp_path.glob("*.bin"))) == 0
    chronicle.export({"title": "India"}, {}, plate, tmp_path / "india.html")
    assert "function createWorld" not in (tmp_path / "india.html").read_text()
