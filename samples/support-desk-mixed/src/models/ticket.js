import mongoose from 'mongoose';

const ticketSchema = new mongoose.Schema({
  subject: { type: String, required: true },
  status: { type: String, enum: ['open', 'waiting', 'closed'], default: 'open' },
  assignee: String,
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer' },
  replies: [{ author: String, text: String, at: Date }],
  updatedAt: { type: Date, default: Date.now },
});

export default mongoose.model('Ticket', ticketSchema);
