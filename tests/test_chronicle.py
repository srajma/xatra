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


def test_chronicle_export_with_soundtracks(tmp_path):
    articles = {"a": "Maurya"}
    relief = tmp_path / "relief.webp"
    relief.write_bytes(b"image")
    tracks = {}
    for spd in ("5", "15", "40"):
        p = tmp_path / f"track-{spd}.mp3"
        p.write_bytes(f"ID3-fake-{spd}".encode())
        tracks[spd] = p
    offline = tmp_path / "offline.html"
    chronicle.export(
        {"title": "India"}, articles, relief, offline, split=False, soundtracks=tracks
    )
    offline_text = offline.read_text()
    assert "@@" not in offline_text
    assert offline_text.count("data:audio/mpeg;base64,") == 3
    # Keep application/octet-stream strictly for gzipped JSON blobs.
    assert offline_text.count("data:application/octet-stream;base64,") == 2

    hosted_dir = tmp_path / "hosted"
    hosted = hosted_dir / "index.html"
    chronicle.export(
        {"title": "India"}, articles, relief, hosted, split=True, soundtracks=tracks
    )
    hosted_text = hosted.read_text()
    assert "@@" not in hosted_text
    mp3s = sorted(hosted_dir.glob("soundtrack-*.mp3"))
    assert len(mp3s) == 3
    for mp3 in mp3s:
        assert f'"{mp3.name}"' in hosted_text
