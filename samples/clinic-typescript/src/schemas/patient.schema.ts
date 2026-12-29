import { z } from 'zod';

export const createPatientSchema = z.object({
  fullName: z.string().min(2).max(120),
  email: z.string().email(),
  phone: z.string().optional(),
  birthDate: z.coerce.date(),
});

export const updatePatientSchema = createPatientSchema.partial();

export const listPatientsQuery = z.object({
  search: z.string().optional(),
  page: z.coerce.number().int().positive().default(1),
});
