// Imported for its side effect before anything that builds an Amplify client.
// ES modules evaluate in import order, so main.tsx must import this file above
// App.tsx; otherwise generateClient() runs first and Amplify warns that it has
// not been configured.
import { Amplify } from "aws-amplify";
import outputs from "../amplify_outputs.json";

Amplify.configure(outputs);
