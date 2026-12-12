# Adding a town (or new routes)

Short guide for the owner. Most of it is automatic.

## What you do

1. **Put the GPX files in the folder**, for example `Data/gpx/<network>/`.
2. **Link each GPX in the network's JSON** (the route's `gpx` field, for example in `Data/kk_basmy.json`). The automation finds GPX files through these links, not by looking inside folders. A GPX that is not linked is ignored.
3. **If the town is new, add it to `Data/city.json`** under `"city"`, with its networks (`label` and `fileName`). A network that spans many towns, like Intercity, gets `"global": true` so it does not stretch one town's area.
4. Commit/push (or let the route forms do it).

## What happens by itself

After you push, these run on their own, in this order of effect: **Sync Stops** (updates each route's stop list from its GPX), **Update regions** (sizes the town's area, see below), **Update maps** in walking-only mode (builds the town's walking file) and **Validate JSON and Deploy** (publishes the site). You start none of them.

The **Update regions** workflow starts when anything under `Data/gpx/` or `Data/*.json` changes:

1. For each town it reads all GPX files of the town's own networks (skipping `"global"` ones).
2. It takes the box around every route point and stop, adds a 3 km margin (rounded outwards to 0.01 degree).
3. It widens the town's walking-streets box in `assets/maps/maps.json` (`walk`) and its map view in `Data/city.json` (`views`). A town with GPX but no entry gets a new one (id = town name in lowercase with dashes, file `Data/walk/<id>.json`).
4. If something changed it commits that and starts **Update maps** in walking-only mode, which builds the walking-streets files from a fresh OpenStreetMap download and redeploys the site.

Boxes only grow, never shrink, so a box set by hand is kept. A town with no GPX yet keeps whatever box it has.

## The Region dropdown

The dropdown on the route list page lists **Whole Sabah** plus every town that is in `Data/city.json` **or** in the walking-streets list in `assets/maps/maps.json`. So a town appears in the dropdown as soon as it has a walking entry, even before it has any bus routes: picking it zooms the map to its area (and shows a short "no bus routes yet" note). Once its networks are in `Data/city.json` they show up under it. Networks marked `"global"` (Intercity) show in every town. The route list and the trip planner each have their own Region dropdown and each remembers its own last choice per phone (Whole Sabah on the first visit). In the planner, picking a town zooms to where its routes are (or to the town's area when it has none yet). Nothing in the code needs changing for a new town.

## Things to know

- Walking paths only exist inside a town's box. Pins in two different towns, or outside every box, use straight lines.
- The map is one file for all of Sabah (`maps` branch). It is not split per town.
- After a walking or map update, people who saved them offline must download them again.
- To run things by hand: GitHub > Actions > **Update regions** or **Update maps** > Run workflow. In Update maps, "Dry run" builds and reports sizes without publishing, and "Only rebuild the walking-streets files" skips the map.
- The map is updated by hand (Actions > Update maps > Run workflow) unless you set the repository variable `MAPS_UPDATE_FREQUENCY` to `1year`, `2years`, `3years`, `4years` or `5years`. Not set or `off` = manual only. Settings > Secrets and variables > Actions > Variables.
- Check the result on the live site: Region dropdown, a trip in the new town (a dotted real walking path), Offline resources (the town's walking streets are listed).

## Files involved

| File | What it holds |
|---|---|
| `Data/city.json` | towns, their networks, map view per town |
| `assets/maps/maps.json` | the map, and the walking-streets box per town |
| `Data/walk/<town>.json` | walking streets of one town (built by the workflow) |
| `tools/update_regions.py` | works out the boxes from the GPX |
| `tools/build_walk.py` | builds a walking file from OpenStreetMap data |
| `.github/workflows/update-regions.yml`, `update-maps.yml` | the automation |

## Leaving an area out of the walking streets

If the street data in one spot gives silly walks (for example a walk between two bus stops that sends people 700 m round because a private corridor is not counted), add a box to `tools/walk_exclude.json`. Walks inside the box are then straight lines. The monthly map update uses the same file, so the fix stays. Push the change to main and the walking files are rebuilt automatically (workflow "Walking exclusions changed"; you can also run it from the Actions tab). The box should be at least about 300 m across on every side of the spot, because a street within 150 m of a point is still used.

## All the workflows, in one place

| Workflow | What it does | When it runs |
|---|---|---|
| Validate JSON and Deploy | Checks the data files and publishes the site | Every push to main |
| Sync Stops | Keeps each route's stop list in step with its GPX | When a GPX file changes |
| Update regions | Fits each town's area to its routes | When GPX or town data changes |
| Walking exclusions changed | Rebuilds the walking files after an exclusion edit | When `tools/walk_exclude.json` changes |
| Update maps | Rebuilds the map and walking files | By hand, or on the weekly check if `MAPS_UPDATE_FREQUENCY` is set |
| Sync Wiki | Copies `wiki/` to the GitHub wiki | When `wiki/` changes |
| Build Android app | Builds the app | Only by hand |
| Route Handler, Tag Handler | Process route issues and labels | When issues are opened or labelled |

All except the two issue handlers can also be started by hand: Actions > pick the workflow > Run workflow. Running **Update maps** by hand updates right away and ignores the frequency setting.

## When a spot gives silly walking detours

See "Leaving an area out of the walking streets" above (`tools/walk_exclude.json`). Push the change and the walking files rebuild by themselves.
