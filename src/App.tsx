import { useEffect, useState } from "react";
import type { Schema } from "../amplify/data/resource";
import { generateClient } from "aws-amplify/data";

const client = generateClient<Schema>();

function App() {
  const [locations, setLocations] = useState<
    Array<Schema["Location01"]["type"]>
  >([]);

  useEffect(() => {
    const sub = client.models.Location01.observeQuery().subscribe({
      next: (data) => setLocations([...data.items]),
    });
    return () => sub.unsubscribe();
  }, []);

  function createLocation() {
    const name = window.prompt("Location name");
    if (!name) return;
    client.models.Location01.create({ name });
  }

  function deleteLocation(id: string) {
    client.models.Location01.delete({ id });
  }

  return (
    <main>
      <h1>Locations</h1>
      <button onClick={createLocation}>+ new</button>
      <ul>
        {locations.map((location) => (
          <li key={location.id} onClick={() => deleteLocation(location.id)}>
            {location.name}
          </li>
        ))}
      </ul>
    </main>
  );
}

export default App;
