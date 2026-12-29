import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import legacyReports from '../src/routes/legacyReports.js';

test('sends the weekly report', async () => {
  const app = express();
  app.use(express.json());
  app.use('/reports', legacyReports);
  const response = await request(app).post('/reports/weekly/send').send({ email: 'team@helpdesk.example' });
  assert.equal(response.body.sentTo, 'team@helpdesk.example');
});
