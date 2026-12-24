import { defineBackend } from '@aws-amplify/backend';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { storage } from './storage/resource';
import { computeTracks } from './functions/compute-tracks/resource';
import { nearestStation } from './functions/nearest-station/resource';

const backend = defineBackend({
  auth,
  data,
  storage,
  computeTracks,
  nearestStation,
});

const computeLambda = backend.computeTracks.resources.lambda;
backend.data.resources.tables['Location01'].grantReadWriteData(computeLambda);
backend.data.resources.tables['TypeDetail'].grantReadData(computeLambda);
backend.data.resources.tables['Track'].grantReadWriteData(computeLambda);
backend.storage.resources.bucket.grantReadWrite(computeLambda);

backend.computeTracks.addEnvironment(
  'LOCATION_TABLE',
  backend.data.resources.tables['Location01'].tableName
);
backend.computeTracks.addEnvironment(
  'TYPE_DETAIL_TABLE',
  backend.data.resources.tables['TypeDetail'].tableName
);
backend.computeTracks.addEnvironment(
  'TRACK_TABLE',
  backend.data.resources.tables['Track'].tableName
);
backend.computeTracks.addEnvironment(
  'BUCKET_NAME',
  backend.storage.resources.bucket.bucketName
);

// nearest-station carries the stations in its own bundle, so Location01 is
// the only thing it touches, and only to write the station it picked.
const nearestStationLambda = backend.nearestStation.resources.lambda;
backend.data.resources.tables['Location01'].grantWriteData(nearestStationLambda);

backend.nearestStation.addEnvironment(
  'LOCATION_TABLE',
  backend.data.resources.tables['Location01'].tableName
);
