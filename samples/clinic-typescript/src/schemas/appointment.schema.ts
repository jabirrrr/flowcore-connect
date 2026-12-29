import { AppointmentStatus } from '@prisma/client';
import { z } from 'zod';

export const bookAppointmentSchema = z.object({
  patientId: z.string().cuid(),
  doctorId: z.string().cuid(),
  startsAt: z.coerce.date(),
  reason: z.string().max(500).optional(),
});

export const rescheduleSchema = bookAppointmentSchema.pick({ startsAt: true });

export const listAppointmentsQuery = z.object({
  doctorId: z.string().optional(),
  status: z.nativeEnum(AppointmentStatus).optional(),
});

export type BookAppointmentInput = z.infer<typeof bookAppointmentSchema>;
