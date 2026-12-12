# Leaving places out of the walking streets (step by step)

**What this is for.** The trip planner works out walks along streets from OpenStreetMap. Sometimes the street data is wrong for one spot, for example an airport where the bus stop and the road next to it are not joined, so the planner thinks you must walk 700 m round instead of 80 m. You can tell the planner to ignore the street data in that spot. Walks inside it then become a straight line.

Everything is listed in one file: `tools/walk_exclude.json`. Each spot is one block in the list.

## Add a spot (5 steps)

1. **Find the centre of the spot.** On Google Maps, right-click the middle of the problem area. The two numbers at the top of the menu are latitude and longitude, for example `5.9233, 116.0509`. Click them to copy.
2. **Open `tools/walk_exclude.json`** on GitHub and press the pencil (edit) icon.
3. **Copy the last block** (from `{` to `}`) and paste it after it. Put a comma between the two blocks. Change the values:

   | Field | Meaning | Example |
   |---|---|---|
   | `name` | A label for you | `"Sandakan bus terminal"` |
   | `why` | One line saying what was wrong | `"Walk from stop to terminal goes round the block"` |
   | `lat` | Latitude of the centre (first number) | `5.8402` |
   | `lon` | Longitude of the centre (second number) | `118.1179` |
   | `size_m` | How far the square reaches from the centre in every direction, in metres | `250` |

4. **Commit the change** to main.
5. **Wait about 10 minutes.** The workflow "Walking exclusions changed" starts by itself, rebuilds the walking files and redeploys the site. Watch it under Actions if you like. People who saved walking files for offline use must download them again.

## Example with two spots

```json
{
  "areas": [
    {
      "name": "KKIA terminal (S07/S08 stops)",
      "why": "Stops and departure lane are not joined on foot in the map data",
      "lat": 5.9233,
      "lon": 116.0509,
      "size_m": 250
    },
    {
      "name": "Sandakan bus terminal",
      "why": "Walk from stop to terminal goes round the block",
      "lat": 5.8402,
      "lon": 118.1179,
      "size_m": 250
    }
  ]
}
```

(The second spot is only an example, its numbers are made up.) Watch the commas: a comma after every `}` except the last one, and no comma after the last line inside a block. A mistake here stops the site from deploying and GitHub tells you which line.

## Choosing size_m

- The square must cover **both** places the planner confuses (the bus stop and where people walk to), with room to spare. 250 m means a square 500 m wide.
- Make it at least about **250 m**. The planner still uses any street within 150 m of a point, so a smaller square leaves streets nearby that the walk snaps to.
- Keep it from reaching a big road you still want people to walk along. Walks that start or end inside the square are straight lines, which is fine for a short distance but wrong for crossing water or a motorway.
- Anything bigger than about 400 m starts removing real streets people use. Prefer several small spots over one large one.

## Check that it worked

After the rebuild, open the trip planner and put A and B in the area again. The walk should now be short. If it is not, the square is too small or not centred on the spot: raise `size_m` or move `lat` and `lon`.

## Undo

Delete the block (and its comma) from `tools/walk_exclude.json` and commit. The walking files rebuild with the streets back.
