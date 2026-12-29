import { AppError } from '../lib/app-error.js';
import { prisma } from '../lib/prisma.js';
import type { BookAppointmentInput } from '../schemas/appointment.schema.js';

async function assertSlotIsFree(doctorId: string, startsAt: Date) {
  const clash = await prisma.appointment.findFirst({ where: { doctorId, startsAt, status: 'SCHEDULED' } });
  if (clash) throw new AppError('SLOT_TAKEN', 409, 'The doctor already has an appointment at this time');
}

async function getScheduled(id: string) {
  const appointment = await prisma.appointment.findUnique({ where: { id } });
  if (!appointment) throw new AppError('APPOINTMENT_NOT_FOUND', 404, 'Appointment not found');
  if (appointment.status !== 'SCHEDULED') {
    throw new AppError('APPOINTMENT_CLOSED', 409, 'This appointment can no longer be changed');
  }
  return appointment;
}

export const appointmentService = {
  async book(input: BookAppointmentInput) {
    const doctor = await prisma.doctor.findFirst({ where: { id: input.doctorId, active: true } });
    if (!doctor) throw new AppError('DOCTOR_NOT_FOUND', 404, 'Doctor not found');
    const patient = await prisma.patient.findUnique({ where: { id: input.patientId } });
    if (!patient) throw new AppError('PATIENT_NOT_FOUND', 404, 'Patient not found');
    await assertSlotIsFree(input.doctorId, input.startsAt);
    return prisma.appointment.create({ data: input });
  },

  async reschedule(id: string, startsAt: Date) {
    const appointment = await getScheduled(id);
    await assertSlotIsFree(appointment.doctorId, startsAt);
    return prisma.appointment.update({ where: { id }, data: { startsAt } });
  },

  async cancel(id: string) {
    await getScheduled(id);
    return prisma.appointment.update({ where: { id }, data: { status: 'CANCELLED' } });
  },
};
