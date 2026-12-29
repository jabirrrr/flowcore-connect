import Stripe from 'stripe';
import { Customer } from '../models/index.js';
import { fail } from '../utils/index.js';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

export async function startCheckout(req, res) {
  const { email, plan } = req.body;
  if (!email) fail('MISSING_FIELDS');
  if (!['basic', 'team'].includes(plan)) fail('UNKNOWN_PLAN');
  const customer = await Customer.findOne({ email });
  if (!customer) fail('CUSTOMER_NOT_FOUND');
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customer.stripeId,
    line_items: [{ price: process.env[`PRICE_${plan.toUpperCase()}`], quantity: 1 }],
    success_url: `${process.env.SITE_URL}/thanks`,
  });
  res.json({ url: session.url });
}
