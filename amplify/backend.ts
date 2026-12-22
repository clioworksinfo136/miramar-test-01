import { defineBackend } from '@aws-amplify/backend';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { storage } from './storage/resource';
import { computeTracks } from './functions/compute-tracks/resource';

const backend = defineBackend({
  auth,
  data,
  storage,
  computeTracks,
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
