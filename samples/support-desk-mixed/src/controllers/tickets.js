import { Customer, Ticket } from '../models/index.js';
import { fail } from '../utils/index.js';

const PAGE_SIZE = 20;

export const listTickets = async (req, res) => {
  const { status, assignee } = req.query;
  const page = Number(req.query.page) || 1;
  const filter = {};
  if (status) filter.status = status;
  if (assignee) filter.assignee = assignee;
  const tickets = await Ticket.find(filter)
    .sort({ updatedAt: -1 })
    .skip((page - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE);
  res.json({ page, tickets });
};

export async function openTicket(req, res) {
  const { email, name, subject, text } = req.body;
  if (!email || !subject || !text) fail('MISSING_FIELDS');
  let customer = await Customer.findOne({ email });
  if (!customer) customer = await Customer.create({ email, name: name || email });
  const ticket = await Ticket.create({
    subject,
    customer: customer._id,
    replies: [{ author: 'customer', text, at: new Date() }],
  });
  res.status(201).json({ id: ticket.id, status: ticket.status });
}

export const getTicket = async (req, res) => {
  const ticket = await Ticket.findById(req.params.id).populate('customer');
  if (!ticket) fail('TICKET_NOT_FOUND');
  res.json({ ticket });
};

export const getAttachment = (req, res) => res.redirect(`${process.env.FILES_URL}/${req.params[0]}`);

export const addReply = async (req, res) => {
  const text = (req.body.text || '').trim();
  if (!text) fail('MISSING_FIELDS');
  const ticket = await Ticket.findById(req.params.id);
  if (!ticket) fail('TICKET_NOT_FOUND');
  if (ticket.status === 'closed') fail('TICKET_CLOSED');
  ticket.replies.push({ author: req.body.author || 'customer', text, at: new Date() });
  await ticket.save();
  res.status(201).json({ replies: ticket.replies.length });
};
