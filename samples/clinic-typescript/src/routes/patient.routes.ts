import { Router } from 'express';
import { PatientController } from '../controllers/patient.controller.js';
import { validate } from '../middleware/validate.js';
import { createPatientSchema, updatePatientSchema } from '../schemas/patient.schema.js';

const controller = new PatientController();

export const patientRouter = Router();

patientRouter.get('/', controller.list);
patientRouter.post('/', validate(createPatientSchema), controller.create);
patientRouter.get('/:id', controller.getById);
patientRouter.patch('/:id', validate(updatePatientSchema), controller.update);
