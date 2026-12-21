import { useEffect, useRef, useState } from "react";
import mapboxgl, { type GeoJSONSourceSpecification } from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import type { Schema } from "../amplify/data/resource";
import { generateClient } from "aws-amplify/data";
import miramarBoundary from "./miramar-boundary.json";
import "./App.css";

const client = generateClient<Schema>();

const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_TOKEN;
const MAP_STYLE = "mapbox://styles/mapbox/streets-v12";

// Municipal limits of the City of Miramar, FL, taken from the OpenStreetMap
// administrative boundary in miramar-boundary.json. The city is a long
// east-west strip, so framing it by bounds beats a centre point plus zoom.
const MIRAMAR_BOUNDS: [[number, number], [number, number]] = [
  [-80.440633, 25.956844], // south-west
  [-80.206119, 25.995410], // north-east
];

const BOUNDARY_SOURCE = "miramar-boundary";
/** The point the user just clicked, before it is saved. */
const PICKED_COLOR = "#c2185b";
const SAVED_COLOR = "#7551c2";

const BOUNDARY_LAYER = "miramar-boundary-line";
const LOCATION_SOURCE = "location01";
const LOCATION_LAYER = "location01-points";

type Location = Schema["Location01"]["type"];
type TypeDetailRow = Schema["TypeDetail"]["type"];
type CategoryRow = Schema["Category"]["type"];

/** A label for a record that has no single name field. */
function labelOf(location: Location): string {
  return location.station || location.type || `Track ${location.track}`;
}

/** AWSTime wants HH:MM:SS; <input type="time"> gives HH:MM. */
function toAwsTime(value: string): string | undefined {
  if (!value) return undefined;
  return value.length === 5 ? `${value}:00` : value;
}

/** How a TypeDetail row reads in the dropdown and on a saved record. */
function typeLabel(row: TypeDetailRow): string {
  return `${(row.taskNumber ?? "").trim()} ${(row.task ?? "").trim()}`.trim();
}

function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const pickedMarkerRef = useRef<mapboxgl.Marker | null>(null);

  const [locations, setLocations] = useState<Location[]>([]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [mapReady, setMapReady] = useState(false);
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [logoMissing, setLogoMissing] = useState(false);
  const [typeDetails, setTypeDetails] = useState<TypeDetailRow[]>([]);
  const [entry, setEntry] = useState({
    date: new Date().toISOString().slice(0, 10),
    time: "",
    track: "0",
    category: "",
    typeId: "",
  });
  const [notice, setNotice] = useState<
    { kind: "warn" | "ok"; text: string } | null
  >(null);
  const [saving, setSaving] = useState(false);

  // Create the map once.
  useEffect(() => {
    if (!MAPBOX_TOKEN || !containerRef.current || mapRef.current) return;

    mapboxgl.accessToken = MAPBOX_TOKEN;
    const container = containerRef.current;
    const map = new mapboxgl.Map({
      container,
      style: MAP_STYLE,
      bounds: MIRAMAR_BOUNDS,
      fitBoundsOptions: { padding: 24 },
    });

    map.addControl(new mapboxgl.NavigationControl(), "top-right");
    map.addControl(new mapboxgl.ScaleControl({ unit: "imperial" }), "bottom-right");

    map.on("load", () => {
      if (!map.getSource(BOUNDARY_SOURCE)) {
        map.addSource(BOUNDARY_SOURCE, {
          type: "geojson",
          data: miramarBoundary as GeoJSONSourceSpecification["data"],
        });
        map.addLayer({
          id: BOUNDARY_LAYER,
          type: "line",
          source: BOUNDARY_SOURCE,
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#7551c2",
            "line-width": 2.5,
            "line-dasharray": [3, 2],
          },
        });
      }
      // Location01 rows, placed by their lat/lng.
      if (!map.getSource(LOCATION_SOURCE)) {
        map.addSource(LOCATION_SOURCE, {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: LOCATION_LAYER,
          type: "circle",
          source: LOCATION_SOURCE,
          paint: {
            "circle-radius": 5,
            "circle-color": SAVED_COLOR,
            "circle-stroke-width": 1.5,
            "circle-stroke-color": "#fff",
          },
        });

        map.on("mouseenter", LOCATION_LAYER, () => {
          map.getCanvas().style.cursor = "pointer";
        });
        map.on("mouseleave", LOCATION_LAYER, () => {
          map.getCanvas().style.cursor = "";
        });
        map.on("click", LOCATION_LAYER, (event) => {
          const feature = event.features?.[0] as
            | { properties?: Record<string, unknown> }
            | undefined;
          if (!feature) return;
          new mapboxgl.Popup({ offset: 10 })
            .setLngLat(event.lngLat)
            .setText(String(feature.properties?.label ?? ""))
            .addTo(map);
        });
      }

      setMapReady(true);
    });

    map.on("click", (event) => {
      const onExisting = map
        .queryRenderedFeatures(event.point, { layers: [LOCATION_LAYER] })
        .length;
      if (onExisting) return;
      setPoint({ lat: event.lngLat.lat, lng: event.lngLat.lng });
    });

    // Once the user moves the map, its view is theirs to keep.
    let userMoved = false;
    const markMoved = (event: { originalEvent?: unknown }) => {
      if (event.originalEvent) userMoved = true;
    };
    map.on("dragstart", markMoved);
    map.on("zoomstart", markMoved);
    map.on("rotatestart", markMoved);

    // The canvas is sized when the map is built; without this it keeps that
    // first size and leaves the rest of the container blank. Re-fitting after
    // a resize keeps Miramar framed while the layout settles.
    const resizeObserver = new ResizeObserver(() => {
      map.resize();
      if (!userMoved) {
        map.fitBounds(MIRAMAR_BOUNDS, { padding: 24, duration: 0 });
      }
    });
    resizeObserver.observe(container);

    mapRef.current = map;

    return () => {
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  // Live Location01 records. observeQuery() is the shorter call, but its
  // message ingestion throws "Cannot read properties of null (reading 'id')"
  // on every create, so list once and track the three events directly.
  useEffect(() => {
    let active = true;

    const upsert = (item: Location) =>
      setLocations((current) => {
        const index = current.findIndex((entry) => entry.id === item.id);
        if (index === -1) return [...current, item];
        const next = current.slice();
        next[index] = item;
        return next;
      });

    client.models.Location01.list().then(({ data }) => {
      if (!active || !data) return;
      setLocations((current) => {
        const byId = new Map(current.map((entry) => [entry.id, entry]));
        data.forEach((entry) => byId.set(entry.id, entry));
        return [...byId.values()];
      });
    });

    const subscriptions = [
      client.models.Location01.onCreate().subscribe({ next: upsert }),
      client.models.Location01.onUpdate().subscribe({ next: upsert }),
      client.models.Location01.onDelete().subscribe({
        next: (item) =>
          setLocations((current) =>
            current.filter((entry) => entry.id !== item.id)
          ),
      }),
    ];

    return () => {
      active = false;
      subscriptions.forEach((subscription) => subscription.unsubscribe());
    };
  }, []);

  // Category rows suggest values for the required category field.
  useEffect(() => {
    let active = true;
    const load = () =>
      client.models.Category.list({ limit: 1000 }).then(({ data }) => {
        if (!active || !data) return;
        const seen = new Set<string>();
        const rows = data
          .filter((row) => {
            const name = (row.category ?? "").trim();
            if (!name || seen.has(name)) return false;
            seen.add(name);
            return true;
          })
          .sort((a, b) =>
            (a.category ?? "").trim().localeCompare((b.category ?? "").trim())
          );
        setCategories(rows);
      });

    load();

    // A row added in the console should appear without reloading the page.
    const subscriptions = [
      client.models.Category.onCreate().subscribe({ next: () => load() }),
      client.models.Category.onUpdate().subscribe({ next: () => load() }),
      client.models.Category.onDelete().subscribe({ next: () => load() }),
    ];

    return () => {
      active = false;
      subscriptions.forEach((item) => item.unsubscribe());
    };
  }, []);

  // TypeDetail rows fill the Type dropdown.
  useEffect(() => {
    let active = true;
    const load = () =>
      client.models.TypeDetail.list({ limit: 1000 }).then(({ data }) => {
        if (!active || !data) return;
        const rows = [...data].sort((a, b) =>
          (a.taskNumber ?? "")
            .trim()
            .localeCompare((b.taskNumber ?? "").trim(), undefined, { numeric: true })
        );
        setTypeDetails(rows);
      });

    load();

    const subscriptions = [
      client.models.TypeDetail.onCreate().subscribe({ next: () => load() }),
      client.models.TypeDetail.onUpdate().subscribe({ next: () => load() }),
      client.models.TypeDetail.onDelete().subscribe({ next: () => load() }),
    ];

    return () => {
      active = false;
      subscriptions.forEach((item) => item.unsubscribe());
    };
  }, []);

  // Feed the Location01 layer. Rows without coordinates are left out rather
  // than drawn at (0, 0) in the Gulf of Guinea.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const source = map.getSource(LOCATION_SOURCE) as
      | mapboxgl.GeoJSONSource
      | undefined;
    if (!source) return;

    source.setData({
      type: "FeatureCollection",
      features: locations
        .filter(
          (location) =>
            Number.isFinite(location.lng) && Number.isFinite(location.lat)
        )
        .map((location) => ({
          type: "Feature" as const,
          geometry: {
            type: "Point" as const,
            coordinates: [location.lng, location.lat],
          },
          properties: {
            label: location.description
              ? `${labelOf(location)} — ${location.description}`
              : labelOf(location),
          },
        })),
    });
  }, [locations, mapReady]);

  // Mark the spot the user clicked until it is saved or dismissed.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    pickedMarkerRef.current?.remove();
    pickedMarkerRef.current = null;

    if (!point) return;

    pickedMarkerRef.current = new mapboxgl.Marker({ color: PICKED_COLOR })
      .setLngLat([point.lng, point.lat])
      .addTo(map);

    return () => {
      pickedMarkerRef.current?.remove();
      pickedMarkerRef.current = null;
    };
  }, [point, mapReady]);


  async function addLocation() {
    if (!point) {
      setNotice({ kind: "warn", text: "Click a point on the map first." });
      return;
    }

    const track = Number(entry.track);
    const selectedType = typeDetails.find((row) => row.id === entry.typeId);
    const missing = [
      !entry.date && "Date",
      !Number.isFinite(track) && "Track",
      !entry.category.trim() && "Category",
      !selectedType && "Type",
    ].filter(Boolean) as string[];

    if (missing.length) {
      setNotice({ kind: "warn", text: `Fill in ${missing.join(", ")} first.` });
      return;
    }

    setSaving(true);
    setNotice(null);
    const { errors } = await client.models.Location01.create({
      date: entry.date,
      time: toAwsTime(entry.time),
      track,
      category: entry.category.trim(),
      type: typeLabel(selectedType!),
      // The top row has no Length box, so records are saved with 0.
      length: 0,
      lat: point.lat,
      lng: point.lng,
    });
    setSaving(false);

    if (errors?.length) {
      setNotice({ kind: "warn", text: errors.map((e) => e.message).join("; ") });
      return;
    }

    setNotice({
      kind: "ok",
      text: `Saved at ${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}.`,
    });
    setPoint(null);
  }

  // Category -> TypeDetail. categoryId is the real link; the plain category
  // string is also accepted so rows loaded before the link existed still show.
  const selectedCategoryId = categories.find(
    (row) => (row.category ?? "").trim() === entry.category
  )?.id;

  const visibleTypes = entry.category
    ? typeDetails.filter(
        (row) =>
          (!!row.categoryId && row.categoryId === selectedCategoryId) ||
          (row.category ?? "").trim() === entry.category
      )
    : typeDetails;

  const header = (
    <>
      <header className="page__header">
        <h1 className="page__title">City of Miramar - Project</h1>
        {logoMissing ? (
          <span className="page__logo page__logo--missing">
            add public/miramar-logo.png
          </span>
        ) : (
          <img
            className="page__logo"
            src="/miramar-logo.png"
            alt="City of Miramar"
            onError={() => setLogoMissing(true)}
          />
        )}
      </header>
      <hr className="page__rule" />
      <nav className="page__actions">
        {["QC", "+New", "Station", "Computer"].map((label) => (
          <button
            key={label}
            type="button"
            className="is-toolbar"
            disabled={label === "+New" && saving}
            onClick={label === "+New" ? addLocation : undefined}
          >
            {label === "+New" && saving ? "Saving…" : label}
          </button>
        ))}
        {notice && (
          <p className={`page__notice page__notice--${notice.kind}`}>
            {notice.text}
          </p>
        )}
      </nav>

      <div className="page__fields">
        <label className="field field--date">
          Date
          <input
            type="date"
            value={entry.date}
            onChange={(event) =>
              setEntry((current) => ({ ...current, date: event.target.value }))
            }
          />
        </label>
        <label className="field field--time">
          Time
          <input
            type="time"
            value={entry.time}
            onChange={(event) =>
              setEntry((current) => ({ ...current, time: event.target.value }))
            }
          />
        </label>
        <label className="field field--num">
          Track
          <input
            type="number"
            step="1"
            value={entry.track}
            onChange={(event) =>
              setEntry((current) => ({ ...current, track: event.target.value }))
            }
          />
        </label>
        <label className="field field--category">
          Category
          <select
            value={entry.category}
            onChange={(event) => {
              const category = event.target.value;
              setEntry((current) => {
                const stillValid = typeDetails.some(
                  (row) =>
                    row.id === current.typeId &&
                    (!category ||
                      (row.category ?? "").trim() === category ||
                      (!!row.categoryId &&
                        row.categoryId ===
                          categories.find(
                            (c) => (c.category ?? "").trim() === category
                          )?.id))
                );
                return {
                  ...current,
                  category,
                  typeId: stillValid ? current.typeId : "",
                };
              });
            }}
          >
            <option value="">
              {categories.length ? "Select a category…" : "No Category rows"}
            </option>
            {categories.map((row) => (
              <option key={row.id} value={(row.category ?? "").trim()}>
                {(row.category ?? "").trim()}
              </option>
            ))}
          </select>
        </label>
        <label className="field field--type">
          Type
          <select
            value={entry.typeId}
            onChange={(event) =>
              setEntry((current) => ({ ...current, typeId: event.target.value }))
            }
          >
            <option value="">
              {!typeDetails.length
                ? "No TypeDetail rows"
                : visibleTypes.length
                  ? "Select a type…"
                  : "No types in this category"}
            </option>
            {visibleTypes.map((row) => (
              <option key={row.id} value={row.id}>
                {typeLabel(row)}
              </option>
            ))}
          </select>
        </label>
      </div>
    </>
  );

  if (!MAPBOX_TOKEN) {
    return (
      <div className="page">
        {header}
        <div className="map-root">
          <div className="panel panel--notice">
            <h2>Map unavailable</h2>
            <p>
              Set <code>VITE_MAPBOX_TOKEN</code> to a Mapbox{" "}
              <strong>public</strong> token (<code>pk.*</code>) in{" "}
              <code>.env.local</code>, then restart the dev server.
            </p>
          </div>
        </div>
      </div>
    );
  }


  return (
    <div className="page">
      {header}
      <div className="map-root">
        <div ref={containerRef} className="map-container" />

      </div>
    </div>
  );
}

export default App;
