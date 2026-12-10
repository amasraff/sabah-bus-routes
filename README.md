# maps branch

The offline map (one file for all of Sabah), kept off `main` so its history stays small. Each update replaces this whole branch with one new commit.

- `assets/maps/sabah/sabah.pmtiles` is copied into the website by `deploy.yml` (main).
- `maps-info.json` records when the file was last refreshed.

Refreshed by the **Update maps** workflow (Actions tab: run it by hand, or set repository variable `MAPS_UPDATE_FREQUENCY`).
