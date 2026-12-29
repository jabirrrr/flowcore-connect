import knex from 'knex';
import { createApp } from './app.js';
import { createVideoClient } from './video-client.js';

const db = knex({ client: 'pg', connection: process.env.DATABASE_URL });
const app = createApp({ db, video: createVideoClient() });

app.listen(process.env.PORT ?? 4100);
