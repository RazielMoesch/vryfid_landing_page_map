"""
Convert NYC Borough Boundaries GeoJSON into one extruded .stl per borough.

Install:
    pip install shapely trimesh pyproj mapbox-earcut

Usage:
    python geojson_to_stl.py borough_boundaries.geojson ./out --height 3000

Notes:
- Reprojects from lat/lon (EPSG:4326) to NY State Plane feet (EPSG:2263)
  before extruding, so height and footprint share real-world units.
- Multi-part boroughs (Manhattan/Bronx/Queens islands) are extruded per
  part and merged into one mesh per borough.
- All boroughs are shifted by ONE shared offset (not centered individually)
  so they keep their correct position relative to each other.
"""

import sys
import json
import argparse
from pathlib import Path

import shapely.geometry as sg
from shapely.ops import transform
from pyproj import Transformer
import trimesh


def load_boroughs(geojson_path):
    with open(geojson_path) as f:
        data = json.load(f)

    transformer = Transformer.from_crs("EPSG:4326", "EPSG:2263", always_xy=True)

    boroughs = {}
    for feature in data["features"]:
        # NYC Open Data borough boundary properties usually include
        # boro_name — adjust the key here if your export differs.
        props = feature["properties"]
        name = (props.get("boroname") or props.get("boro_name") or
                props.get("BoroName") or props.get("borough") or "unknown")

        geom = sg.shape(feature["geometry"])
        projected = transform(transformer.transform, geom)
        boroughs[name] = projected

    return boroughs


def extrude_borough(geom, height):
    """Extrude a Polygon or MultiPolygon into one merged Trimesh."""
    polys = list(geom.geoms) if isinstance(geom, sg.MultiPolygon) else [geom]
    meshes = [trimesh.creation.extrude_polygon(p, height=height) for p in polys]
    return trimesh.util.concatenate(meshes) if len(meshes) > 1 else meshes[0]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("geojson_path")
    ap.add_argument("out_dir")
    ap.add_argument("--height", type=float, default=3000.0,
                     help="Extrusion height in feet (default 3000 — a readable, non-realistic block height)")
    args = ap.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    boroughs = load_boroughs(args.geojson_path)

    # one shared offset for the whole city, computed from the combined bounds
    all_geoms = list(boroughs.values())
    combined = sg.MultiPolygon([g for geom in all_geoms
                                 for g in (geom.geoms if isinstance(geom, sg.MultiPolygon) else [geom])])
    minx, miny, maxx, maxy = combined.bounds
    offset_x = (minx + maxx) / 2
    offset_y = (miny + maxy) / 2

    for name, geom in boroughs.items():
        shifted = transform(lambda x, y, z=None: (x - offset_x, y - offset_y), geom)
        mesh = extrude_borough(shifted, args.height)
        safe_name = name.lower().replace(" ", "_")
        out_path = out_dir / f"{safe_name}.stl"
        mesh.export(str(out_path))
        print(f"{name}: {len(mesh.vertices)} verts, {len(mesh.faces)} faces -> {out_path}")


if __name__ == "__main__":
    main()