"""Asset-map snapshot builder.

Produces the `AssetMapSnapshot` document described by
`apps/web/src/lib/assetmap/types.ts`: Japan's power assets (GEM registry),
their live state (JEPX HJKS outage disclosure), area output by fuel (the
nine grid operators' eria_jukyu CSVs) and an LNG view (GEM terminals +
METI weekly stock). Entry point: `python -m assetmap.snapshot --out PATH`.

No database access: the package reads public sources and writes one JSON file.
"""
