import gzip
import json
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


def test_soundtrack_export(tmp_path):
    source = tmp_path / "source.mp3"
    source.write_bytes(b"audio")
    output = tmp_path / "map.html"
    for split in (False, True):
        chronicle.export(
            {"title": "Atlas"}, {}, source, output, split=split, soundtracks={5: source}
        )
        text = output.read_text()
        assert "@@" not in text
        if split:
            (score,) = tmp_path.glob("score-5-*.mp3")
            assert score.read_bytes() == source.read_bytes()
            assert score.name in text and "data:audio/mpeg;base64," not in text
        else:
            assert '"5": "data:audio/mpeg;base64,YXVkaW8="' in text
            assert not list(tmp_path.glob("score-*.mp3"))
