# Force Main plan sheets - georeferencing method

How the seven **Force Main** drawings behind the `Force Main (7)` button are
placed on the map, and the numbers needed to place them in another app.

- Generated 2026-12-26 from commit `64ecb34`
- Images: `drawings/forcemain/forcemain-01.png` .. `forcemain-07.png`, in the
  project's Amplify storage bucket (same prefix in the sandbox and in
  production)
- Coordinates below are WGS84 (EPSG:4326) for the corners, and
  **NAD83 / Florida East, US survey feet (EPSG:2236)** for everything measured

---

## 1. What the sheets are

Seven screen captures of the force main plan-and-profile set, covering
roughly station 11+00 to 40+41 along SW 136th Avenue, Miramar FL.

Each capture arrived rotated: the sheet's north is to the **left** in the
raw image. Every one was rotated **90 degrees counter-clockwise** (PIL
`Image.rotate(-90, expand=True)`) before anything else, which puts plan
north at the top and makes the drawing's own grid very nearly the map's.
All pixel numbers in this document refer to the **rotated** PNGs.

### Sheet order

The captures were supplied in an order that did not match their station
range. The survey's station points settle the direction: station 11+90 is at
latitude 25.971012 and station 40+41.74 at 25.978774, so **stations increase
northward**. Sheets were therefore renumbered by station, southernmost first:

| sheet | source capture | pixels | scale (px/ft) | ground size (ft) |
|---|---|---|---|---|
| 01 | 14 | 725x1736 | 3.7313 | 194.3 x 465.2 |
| 02 | 15 | 724x1737 | 3.7314 | 194.0 x 465.5 |
| 03 | 16 | 725x1735 | 3.7314 | 194.3 x 465.0 |
| 04 | 17 | 724x1735 | 3.7314 | 194.0 x 465.0 |
| 05 | 18 | 724x1734 | 3.7313 | 194.0 x 464.7 |
| 06 | 19 | 728x1736 | 3.7313 | 195.1 x 465.2 |
| 07 | 13 | 726x869 | 3.7314 | 194.6 x 232.9 |

The first capture supplied (stations 39+00-40+00) became `forcemain-07`; the
second (11+00-15+00) became `forcemain-01`.

---

## 2. Reference data

Two Mapbox vector tilesets, both derived from the project survey:

| purpose | tileset | source-layer |
|---|---|---|
| alignment | `qiaoxin136.hwda9t` | `miramar-center-2.zip-19dlp5` |
| stationing | `qiaoxin136.vssf6u` | `miramar-station-point.zip-592np0` |

`centerline2` is 3 LineStrings, 12 vertices in all. The station points are
312 features / 287 unique stations, with fields `Station`, `Station_ft`,
`Easting_ft`, `Northing_f`, `Latitude`, `Longitude`.

**These two describe the same line.** Measuring every 20th station point
perpendicular to the centerline2 polyline gives a mean of 0.05 ft and a
maximum of 0.45 ft. So matching a drawing to centerline2 and matching it to
the stationing are the same operation - which is what makes the final check
in section 6 meaningful.

---

## 3. Scale and rotation

Each sheet prints station ticks down the alignment with labels at round
hundreds. Those labels are the only hard scale reference in the images, and
they were read by cropping a narrow strip around the tick column, rotating it
upright, enlarging 2.6x and reading the values against a pixel ruler:

| sheet | labels read (station @ image y) |
|---|---|
| 01 | 14+00 @ 575.4, 15+00 @ 198.8 |
| 02 | 19+00 @ 441.2 |
| 03 | 24+00 @ 308.5 |
| 04 | 28+00 @ 547.7, 29+00 @ 176.5 |
| 05 | 33+00 @ 416.2 |
| 06 | 38+00 @ 286.2 |
| 07 | 39+00 @ 794.2, 40+00 @ 423.1 |

Two labels 100 ft apart on one sheet fix the scale directly: 376.6 px and
371.2 px per 100 ft on sheets 01 and 04, 371.1 px on sheet 07. Fitting all
of them together with the station points' own coordinates gives one set of
values for the whole strip:

- **scale 3.7314 px/ft** (0.26800 ft per pixel), the same on both axes
- **strip rotation -1.794 degrees** from grid north

As an independent check, the eight raw water main sheets of the same corridor
were fitted the same way and gave 3.7338 px/ft and -1.798 degrees - agreement
to 0.06% in scale and 0.004 degrees in rotation.

Residual on the station labels after the fit: **1.35 ft rms**.

---

## 4. Position along the run - the part that needed care

With scale and rotation fixed, each sheet was placed from its own printed
station labels onto the stationed alignment. Per-sheet residuals came out
under a foot, and consecutive sheet edges met within a foot. **That fit was
wrong anyway**, by 47 feet.

The reason is a trap worth stating plainly: the alignment is almost perfectly
straight over this corridor. A sheet can slide a long way **along** it and
the perpendicular residuals barely change. A good residual therefore proves
the sheet is on the right line, and says almost nothing about where along
that line it sits.

What it hid: **this drawing series carries its own stationing**, offset from
the raw water main series by about 47 ft. Station 14+00 on a force main sheet
is not the same ground as station 14+00 on a raw water main sheet.

The error was caught by comparing against the eight raw water main sheets,
which were already registered and verified: N. Blue Gill Road appeared 46 ft
apart between the two sets at the same place on the map.

### The correction

Both series are screen captures of the same aerial base, so they can be
registered to each other by image correlation rather than by any label:

1. Resample both sets onto one north-up ground grid at 0.75 ft per sample,
   over the stretch both cover (N 595,900-596,900 ft, E 877,080-877,240 ft).
2. Convert to grayscale, mean-subtract, and cross-correlate over a search
   window of +/- 90 ft north-south and +/- 15 ft east-west.
3. Take the peak.

Result: **+47.2 ft north, -0.8 ft east**, correlation 0.461. The modest
correlation is expected - the two series carry different annotation over the
same photograph - but the peak is unambiguous and it matches the 46 ft read
off the map by eye.

The small east component confirms the across-corridor fit was already right;
essentially all of the correction is along the run.

---

## 5. Position across the run - snapping to centerline2

After step 4 the drawn force main line still ran beside centerline2 rather
than along it: about 0.6 ft on the middle sheets, 2.4 ft on sheet 01 and
3.9 ft on sheet 07.

Measuring it:

1. Extract the drawing's green FM line from each PNG. Its colour is about
   RGB (22, 113, 46); the mask used was
   `(g > r+25) & (g > b+25) & (g > 70) & (g < 190) & (r < 120) & (b < 130)`,
   keeping connected components of 60 px or more. For each image row, take
   the mean x of the surviving pixels - 8,583 rows across the seven sheets.
2. Map each of those row centres to ground through the sheet's current
   placement.
3. For each, find the nearest point on the centerline2 polyline, and take the
   **vector** from the drawn point to it. Working with the vector rather than
   a signed distance avoids any left/right convention.
4. Per sheet, take the component-wise **median** of those vectors. The median
   rather than the mean, because sheet 01 contains the 28 ft westward jog at
   stations 11+90-12+20, which would drag a mean.

Corrections applied, and the result:

| sheet | dE (ft) | dN (ft) | distance moved | mean gap before | mean gap after | worst after |
|---|---|---|---|---|---|---|
| 01 | -2.43 | -0.16 | 2.43 | 2.37 | **0.14** | 2.05 |
| 02 | -0.73 | -0.02 | 0.73 | 0.82 | **0.16** | 0.65 |
| 03 | -0.82 | -0.03 | 0.82 | 0.79 | **0.06** | 0.68 |
| 04 | -0.69 | -0.02 | 0.69 | 0.73 | **0.13** | 0.28 |
| 05 | -0.60 | -0.02 | 0.60 | 0.57 | **0.08** | 0.28 |
| 06 | -0.51 | -0.02 | 0.51 | 0.62 | **0.21** | 1.45 |
| 07 | -3.94 | -0.13 | 3.95 | 3.95 | **0.08** | 2.66 |

Every correction is sideways: the along-run component is 0.16 ft or less, so
the aerial registration from step 4 survives untouched. The middle sheets
moved about 0.6 ft, which is below the 0.75 ft sampling grid used for the
correlation - which is exactly why that step could not have found it.

---

## 6. Final corner coordinates

Corner order is **top-left, top-right, bottom-right, bottom-left** of the
rotated PNG - the order Mapbox GL's `ImageSource` expects.

| sheet | corner | longitude | latitude |
|---|---|---|---|
| 01 | TL | -80.32770085 | 25.97206338 |
| 01 | TR | -80.32710966 | 25.97207737 |
| 01 | BR | -80.32707262 | 25.97079781 |
| 01 | BL | -80.32766380 | 25.97078383 |
| 02 | TL | -80.32773681 | 25.97334070 |
| 02 | TR | -80.32714644 | 25.97335466 |
| 02 | BR | -80.32710938 | 25.97207437 |
| 02 | BL | -80.32769975 | 25.97206041 |
| 03 | TL | -80.32777287 | 25.97461807 |
| 03 | TR | -80.32718167 | 25.97463205 |
| 03 | BR | -80.32714465 | 25.97335323 |
| 03 | BL | -80.32773584 | 25.97333925 |
| 04 | TL | -80.32780895 | 25.97589520 |
| 04 | TR | -80.32721856 | 25.97590917 |
| 04 | BR | -80.32718154 | 25.97463035 |
| 04 | BL | -80.32777192 | 25.97461639 |
| 05 | TL | -80.32784503 | 25.97717278 |
| 05 | TR | -80.32725463 | 25.97718674 |
| 05 | BR | -80.32721764 | 25.97590866 |
| 05 | BL | -80.32780803 | 25.97589470 |
| 06 | TL | -80.32788282 | 25.97845208 |
| 06 | TR | -80.32728915 | 25.97846612 |
| 06 | BR | -80.32725211 | 25.97718657 |
| 06 | BL | -80.32784577 | 25.97717253 |
| 07 | TL | -80.32790018 | 25.97909689 |
| 07 | TR | -80.32730814 | 25.97911089 |
| 07 | BR | -80.32728960 | 25.97847038 |
| 07 | BL | -80.32788164 | 25.97845637 |

### As an affine transform

For code that would rather not interpolate corners. Pixel (x, y) with the
origin at the image's top-left maps to EPSG:2236 feet as:

```
E = E0 + x * exE + y * eyE
N = N0 + x * exN + y * eyN
```

| sheet | W | H | E0 (ft) | N0 (ft) | exE | exN | eyE | eyN |
|---|---|---|---|---|---|---|---|---|
| 01 | 725 | 1736 | 877038.82 | 596104.35 | +0.267868 | +0.008391 | +0.008389 | -0.267866 |
| 02 | 724 | 1737 | 877024.62 | 596568.56 | +0.267863 | +0.008386 | +0.008386 | -0.267866 |
| 03 | 725 | 1735 | 877010.38 | 597032.78 | +0.267867 | +0.008386 | +0.008389 | -0.267867 |
| 04 | 724 | 1735 | 876996.14 | 597496.92 | +0.267867 | +0.008391 | +0.008389 | -0.267865 |
| 05 | 724 | 1734 | 876981.90 | 597961.22 | +0.267868 | +0.008386 | +0.008387 | -0.267867 |
| 06 | 728 | 1736 | 876967.10 | 598426.14 | +0.267869 | +0.008387 | +0.008388 | -0.267866 |
| 07 | 726 | 869 | 876960.19 | 598660.48 | +0.267868 | +0.008386 | +0.008386 | -0.267869 |

`ex` is the ground displacement of one pixel to the right, `ey` of one pixel
**down**. Both are about 0.268 ft long; `eyN` is negative because image y
grows southward. Reproject to WGS84 afterwards if the target needs degrees.

---

## 7. Accuracy, and what to distrust

- **Sheets 02-06**: the drawn FM line is within 0.06-0.21 ft of centerline2
  on average. Treat these as good to roughly a quarter of a foot.
- **Sheet 01**: 0.14 ft mean, but 2.05 ft worst. The worst case is at the
  28 ft westward jog near station 12+00, where the drawing's geometry and
  centerline2's own vertices disagree slightly. Away from the jog it is as
  good as the others.
- **Sheet 07**: 0.08 ft to centerline2 on average, but 2.66 ft at worst, and
  it is the weakest sheet for a further reason - the force main leaves the
  stationed line at its tie-out
  near station 38+80 (the FM ends about 39+96 while stationing continues to
  40+41.74). It was placed from its own labels and meets sheet 06 about 3 ft
  out, against under a foot for the rest.
- **Rotation is global**, not per sheet. Any sheet-specific skew from the
  screen capture is absorbed into its position rather than corrected.
- **The scale rests on printed station labels read by eye.** The rms of
  1.35 ft is the honest bound on that reading.
- The corners describe a parallelogram, not a general quadrilateral; there is
  no perspective term, which is correct for a scanned plan sheet.

### How to verify a placement

Draw centerline2 over the sheets as a solid, bright, 1.5 px line and zoom to
19 or higher. It should run down the middle of the drawn green FM line. This
was checked at stations 12+50, 30+00 and 39+50, covering sheets 01, 05 and
07.

A second, independent check: toggle the raw water main sheets on and off
against the force main sheets. N. Blue Gill Road, S.W. 41st Street and
S.W. 136th Avenue must land in the same place in both sets.

---

## 8. If you redo this from new captures

1. Rotate 90 degrees counter-clockwise first.
2. Do **not** trust the supplied order. Read a station label off each sheet
   and sort by it, after confirming which way stations run.
3. Do **not** assume the series shares stationing with any other series.
4. Get scale and rotation from two station labels 100 ft or more apart on the
   same sheet.
5. Fix the position **along** the run by image correlation against something
   already registered, never by perpendicular residuals on a straight line.
6. Fix the position **across** the run against centerline2.
7. Verify by eye at zoom 19+, with centerline2 drawn on top.
