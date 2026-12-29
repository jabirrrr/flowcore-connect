import { Router } from 'express';
import { AppointmentController } from '../controllers/appointment.controller.js';
import { validate } from '../middleware/validate.js';
import { bookAppointmentSchema, rescheduleSchema } from '../schemas/appointment.schema.js';

const controller = new AppointmentController();

export const appointmentRouter = Router();

appointmentRouter.get('/', controller.list);
appointmentRouter.post('/', validate(bookAppointmentSchema), controller.book);
appointmentRouter.patch('/:id/reschedule', validate(rescheduleSchema), controller.reschedule);
appointmentRouter.delete('/:id', controller.cancel);
