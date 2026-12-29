import type { Request, Response } from 'express';
import { prisma } from '../lib/prisma.js';
import { listAppointmentsQuery } from '../schemas/appointment.schema.js';
import { appointmentService } from '../services/appointment.service.js';

export class AppointmentController {
  async list(req: Request, res: Response) {
    const { doctorId, status } = listAppointmentsQuery.parse(req.query);
    const appointments = await prisma.appointment.findMany({
      where: { doctorId, status },
      include: { patient: { select: { fullName: true, phone: true } } },
      orderBy: { startsAt: 'asc' },
    });
    res.json({ appointments });
  }

  async book(req: Request, res: Response) {
    const appointment = await appointmentService.book(req.body);
    res.status(201).json(appointment);
  }

  async reschedule(req: Request, res: Response) {
    const { id, startsAt } = await appointmentService.reschedule(req.params.id, req.body.startsAt);
    res.json({ id, startsAt });
  }

  async cancel(req: Request, res: Response) {
    await appointmentService.cancel(req.params.id);
    res.status(204).send();
  }
}
