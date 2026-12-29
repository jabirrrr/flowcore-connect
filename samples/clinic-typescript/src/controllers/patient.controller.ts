import type { Request, Response } from 'express';
import { AppError } from '../lib/app-error.js';
import { prisma } from '../lib/prisma.js';
import { listPatientsQuery } from '../schemas/patient.schema.js';

const PAGE_SIZE = 25;

export class PatientController {
  list = async (req: Request, res: Response) => {
    const { search, page } = listPatientsQuery.parse(req.query);
    const where = search ? { fullName: { contains: search } } : {};
    const [data, total] = await Promise.all([
      prisma.patient.findMany({ where, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
      prisma.patient.count({ where }),
    ]);
    res.json({ data, page, total });
  };

  getById = async (req: Request, res: Response) => {
    const patient = await prisma.patient.findUnique({
      where: { id: req.params.id },
      include: { appointments: true },
    });
    if (!patient) throw new AppError('PATIENT_NOT_FOUND', 404, 'Patient not found');
    res.json(patient);
  };

  create = async (req: Request, res: Response) => {
    const existing = await prisma.patient.findUnique({ where: { email: req.body.email } });
    if (existing) throw new AppError('EMAIL_IN_USE', 409, 'A patient with this email already exists');
    const patient = await prisma.patient.create({ data: req.body });
    res.status(201).json(patient);
  };

  update = async (req: Request, res: Response) => {
    const { count } = await prisma.patient.updateMany({ where: { id: req.params.id }, data: req.body });
    if (count === 0) throw new AppError('PATIENT_NOT_FOUND', 404, 'Patient not found');
    res.json({ updated: true });
  };
}
