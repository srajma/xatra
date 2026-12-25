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
            (path,) = tmp_path.glob("*.bin")
            assert path.name in text
            assert json.loads(gzip.decompress(path.read_bytes())) == articles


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
