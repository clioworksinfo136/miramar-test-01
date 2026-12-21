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
const BOUNDARY_LAYER = "miramar-boundary-line";

type Location = Schema["Location01"]["type"];
type TypeDetailRow = Schema["TypeDetail"]["type"];
type CategoryRow = Schema["Category"]["type"];

/** Fields the form collects; lat/lng come from the clicked point. */
type FormState = {
  length: string;
  station: string;
  diameter: string;
  width: string;
  username: string;
  description: string;
};

const emptyForm = (): FormState => ({
  length: "",
  station: "",
  diameter: "",
  width: "",
  username: "",
  description: "",
});

/** A label for a record that has no single name field. */
function labelOf(location: Location): string {
  return location.station || location.type || `Track ${location.track}`;
}

/** How a TypeDetail row reads in the dropdown and on a saved record. */
function typeLabel(row: TypeDetailRow): string {
  return `${(row.taskNumber ?? "").trim()} ${(row.task ?? "").trim()}`.trim();
}

/** AWSTime wants HH:MM:SS; <input type="time"> gives HH:MM. */
function toAwsTime(value: string): string | undefined {
  if (!value) return undefined;
  return value.length === 5 ? `${value}:00` : value;
}

function optionalNumber(value: string): number | undefined {
  if (value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const markersRef = useRef<mapboxgl.Marker[]>([]);
  const armedRef = useRef(false);

  const [locations, setLocations] = useState<Location[]>([]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [mapReady, setMapReady] = useState(false);
  const [armed, setArmed] = useState(false);
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [logoMissing, setLogoMissing] = useState(false);
  const [typeDetails, setTypeDetails] = useState<TypeDetailRow[]>([]);
  const [entry, setEntry] = useState({
    date: new Date().toISOString().slice(0, 10),
    time: "",
    track: "0",
    category: "",
    typeId: "",
  });
  const [error, setError] = useState<string | null>(null);

  // Keep the click handler's view of "armed" current without rebuilding the map.
  useEffect(() => {
    armedRef.current = armed;
  }, [armed]);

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
      setMapReady(true);
    });

    map.on("click", (event) => {
      if (!armedRef.current) return;
      setPoint({ lat: event.lngLat.lat, lng: event.lngLat.lng });
      setForm(emptyForm());
      setError(null);
      setArmed(false);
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

  // Mirror records onto the map as markers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    markersRef.current.forEach((marker) => marker.remove());
    markersRef.current = locations.map((location) =>
      new mapboxgl.Marker({ color: "#7551c2" })
        .setLngLat([location.lng, location.lat])
        .setPopup(
          new mapboxgl.Popup({ offset: 16 }).setText(
            location.description
              ? `${labelOf(location)} — ${location.description}`
              : labelOf(location)
          )
        )
        .addTo(map)
    );
  }, [locations, mapReady]);

  async function saveLocation(event: React.FormEvent) {
    event.preventDefault();
    if (!point) return;

    const track = Number(entry.track);
    const length = Number(form.length);
    const selectedType = typeDetails.find((row) => row.id === entry.typeId);
    if (
      !entry.date ||
      !entry.category.trim() ||
      !selectedType ||
      !Number.isFinite(track) ||
      !Number.isFinite(length)
    ) {
      setError(
        "Date, Track, Category and Type come from the row at the top of the page; Length is required here."
      );
      return;
    }

    setSaving(true);
    setError(null);
    const { errors } = await client.models.Location01.create({
      date: entry.date,
      time: toAwsTime(entry.time),
      track,
      length,
      lat: point.lat,
      lng: point.lng,
      category: entry.category.trim(),
      type: typeLabel(selectedType),
      station: form.station || undefined,
      diameter: optionalNumber(form.diameter),
      width: optionalNumber(form.width),
      username: form.username || undefined,
      description: form.description || undefined,
    });
    setSaving(false);

    if (errors?.length) {
      setError(errors.map((item) => item.message).join("; "));
      return;
    }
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
          <button key={label} type="button" className="is-toolbar">
            {label}
          </button>
        ))}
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

      <div className="page__spacer" aria-hidden="true" />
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

  const field = (key: keyof FormState) => ({
    value: form[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
      setForm((current) => ({ ...current, [key]: event.target.value })),
  });

  return (
    <div className="page">
      {header}
      <div className="map-root">
        <div ref={containerRef} className="map-container" />

        <div className="panel">
          <h2>Locations</h2>
          <p className="panel__count">{locations.length} mapped</p>
          <button
            className={armed ? "is-active" : undefined}
            onClick={() => setArmed((value) => !value)}
            disabled={point !== null}
          >
            {armed ? "Click the map…" : "+ add location"}
          </button>
        </div>

        {point && (
          <form className="panel panel--form" onSubmit={saveLocation}>
          <h2>New location</h2>
          <p className="panel__count">
            {point.lat.toFixed(5)}, {point.lng.toFixed(5)}
          </p>
          <p className="panel__count">
            Date, Time, Track, Category and Type come from the top row.
          </p>

          <label>
            Length<span aria-hidden>*</span>
            <input type="number" step="any" required {...field("length")} />
          </label>
          <label>
            Diameter
            <input type="number" step="any" {...field("diameter")} />
          </label>
          <label>
            Width
            <input type="number" step="any" {...field("width")} />
          </label>
          <label>
            Station
            <input {...field("station")} />
          </label>
          <label>
            Username
            <input {...field("username")} />
          </label>
          <label>
            Description
            <input {...field("description")} />
          </label>

          {error && <p className="panel__error">{error}</p>}

          <div className="panel__actions">
            <button type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              className="is-secondary"
              onClick={() => setPoint(null)}
              disabled={saving}
            >
              Cancel
            </button>
          </div>
          </form>
        )}
      </div>
    </div>
  );
}

export default App;
