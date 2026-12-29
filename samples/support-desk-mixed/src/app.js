import express from 'express';
import { sendError } from './middleware/sendError.js';
import { billingRoutes, cronRoutes, ticketRoutes } from './routes/index.js';

const app = express();
app.use(express.json());

app.get(['/api/health', '/api/ping'], (req, res) => {
  res.json({ up: true });
});

app.use('/api/tickets', ticketRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/cron', cronRoutes);
// app.use('/api/reports', legacyReports);

app.use(sendError);

export default app;
