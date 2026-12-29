import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { appointmentRouter } from './appointment.routes.js';
import { patientRouter } from './patient.routes.js';

export const router = Router();

router.use('/patients', patientRouter);
router.use('/appointments', appointmentRouter);

router.get('/doctors', async (_req, res) => {
  const doctors = await prisma.doctor.findMany({ where: { active: true }, orderBy: { name: 'asc' } });
  res.json({ doctors });
});
