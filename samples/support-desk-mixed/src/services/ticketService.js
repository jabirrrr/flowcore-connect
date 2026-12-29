import { Ticket } from '../models/index.js';
import { fail } from '../utils/index.js';

const STATUSES = ['open', 'waiting', 'closed'];

export async function changeTicket(id, { status, assignee }) {
  if (status && !STATUSES.includes(status)) fail('UNKNOWN_STATUS');
  const ticket = await Ticket.findById(id);
  if (!ticket) fail('TICKET_NOT_FOUND');
  if (status) ticket.status = status;
  if (assignee) ticket.assignee = assignee;
  ticket.updatedAt = new Date();
  await ticket.save();
  return ticket;
}

export async function closeStaleTickets(days = 14) {
  const before = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const result = await Ticket.updateMany(
    { status: 'waiting', updatedAt: { $lt: before } },
    { $set: { status: 'closed' } },
  );
  return result.modifiedCount;
}
