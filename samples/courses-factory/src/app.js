import express from 'express';
import { API } from './constants.js';
import { errorHandler } from './errors.js';
import { createSchoolsRouter } from './routers/schools.js';

export function createApp({ db, video }) {
  const app = express();

  app.use(express.json());
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.use(`${API}/schools`, createSchoolsRouter({ db, video }));
  app.use(errorHandler);

  return app;
}
