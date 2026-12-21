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

function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const markersRef = useRef<mapboxgl.Marker[]>([]);
  const addingRef = useRef(false);

  const [locations, setLocations] = useState<
    Array<Schema["Location01"]["type"]>
  >([]);
  const [mapReady, setMapReady] = useState(false);
  const [adding, setAdding] = useState(false);

  // Keep the click handler's view of "adding" current without re-creating the map.
  useEffect(() => {
    addingRef.current = adding;
  }, [adding]);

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
      if (!addingRef.current) return;
      const name = window.prompt("Location name");
      if (!name) return;
      client.models.Location01.create({
        name,
        latitude: event.lngLat.lat,
        longitude: event.lngLat.lng,
      });
      setAdding(false);
    });

    // The canvas is sized when the map is built; without this it keeps that
    // first size and leaves the rest of the container blank.
    const resizeObserver = new ResizeObserver(() => map.resize());
    resizeObserver.observe(container);

    mapRef.current = map;

    return () => {
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  // Live Location01 records.
  useEffect(() => {
    const sub = client.models.Location01.observeQuery().subscribe({
      next: (data) => setLocations([...data.items]),
    });
    return () => sub.unsubscribe();
  }, []);

  // Mirror records onto the map as markers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    markersRef.current.forEach((marker) => marker.remove());
    markersRef.current = locations
      .filter(
        (location) =>
          typeof location.latitude === "number" &&
          typeof location.longitude === "number"
      )
      .map((location) =>
        new mapboxgl.Marker({ color: "#7551c2" })
          .setLngLat([location.longitude as number, location.latitude as number])
          .setPopup(
            new mapboxgl.Popup({ offset: 16 }).setText(
              location.description
                ? `${location.name} — ${location.description}`
                : location.name
            )
          )
          .addTo(map)
      );
  }, [locations, mapReady]);

  if (!MAPBOX_TOKEN) {
    return (
      <div className="map-root">
        <div className="panel panel--notice">
          <h1>Map unavailable</h1>
          <p>
            Set <code>VITE_MAPBOX_TOKEN</code> to a Mapbox <strong>public</strong>{" "}
            token (<code>pk.*</code>) in <code>.env.local</code>, then restart the
            dev server.
          </p>
        </div>
      </div>
    );
  }

  const mapped = locations.filter(
    (location) => location.latitude != null && location.longitude != null
  ).length;

  return (
    <div className="map-root">
      <div ref={containerRef} className="map-container" />
      <div className="panel">
        <h1>Locations</h1>
        <p className="panel__count">
          {mapped} of {locations.length} mapped
        </p>
        <button
          className={adding ? "is-active" : undefined}
          onClick={() => setAdding((value) => !value)}
        >
          {adding ? "Click the map…" : "+ add location"}
        </button>
      </div>
    </div>
  );
}

export default App;
