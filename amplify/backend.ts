import { defineBackend } from '@aws-amplify/backend';
import { Cors, LambdaIntegration, RestApi } from 'aws-cdk-lib/aws-apigateway';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { storage } from './storage/resource';
import { computeTracks } from './functions/compute-tracks/resource';
import { nearestStation } from './functions/nearest-station/resource';
import { tripPath } from './functions/trip-path/resource';

const backend = defineBackend({
  auth,
  data,
  storage,
  computeTracks,
  nearestStation,
  tripPath,
});

const computeLambda = backend.computeTracks.resources.lambda;
backend.data.resources.tables['Location01'].grantReadWriteData(computeLambda);
backend.data.resources.tables['TypeDetail'].grantReadWriteData(computeLambda);
backend.data.resources.tables['Track'].grantReadWriteData(computeLambda);
backend.data.resources.tables['Date'].grantReadWriteData(computeLambda);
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
  'DATE_TABLE',
  backend.data.resources.tables['Date'].tableName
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

// trip-path: line tracks as deck.gl TripsLayer records, served over a public
// REST endpoint (GET /trips) for the animation app. Read-only, so it is
// granted reads on the two tables it scans and nothing else.
const tripLambda = backend.tripPath.resources.lambda;
backend.data.resources.tables['Location01'].grantReadData(tripLambda);
backend.data.resources.tables['TypeDetail'].grantReadData(tripLambda);
backend.tripPath.addEnvironment(
  'LOCATION_TABLE',
  backend.data.resources.tables['Location01'].tableName
);
backend.tripPath.addEnvironment(
  'TYPE_DETAIL_TABLE',
  backend.data.resources.tables['TypeDetail'].tableName
);

const tripApiStack = backend.createStack('trip-api-stack');
const tripApi = new RestApi(tripApiStack, 'TripPathApi', {
  restApiName: 'miramar-trip-path',
  description: 'Line tracks as deck.gl TripsLayer data.',
  deployOptions: {
    stageName: 'prod',
    // No sign-in on this endpoint, so it is rate-limited instead.
    throttlingRateLimit: 20,
    throttlingBurstLimit: 40,
  },
  defaultCorsPreflightOptions: {
    allowOrigins: Cors.ALL_ORIGINS,
    allowMethods: ['GET', 'OPTIONS'],
    allowHeaders: ['Content-Type'],
  },
});
tripApi.root
  .addResource('trips')
  .addMethod('GET', new LambdaIntegration(tripLambda));

backend.addOutput({
  custom: {
    tripPathApi: {
      url: tripApi.url,
      tripsEndpoint: `${tripApi.url}trips`,
      region: tripApiStack.region,
    },
  },
});
