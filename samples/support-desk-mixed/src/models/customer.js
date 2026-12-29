import mongoose from 'mongoose';

const customerSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true },
  name: String,
  stripeId: String,
});

export default mongoose.model('Customer', customerSchema);
