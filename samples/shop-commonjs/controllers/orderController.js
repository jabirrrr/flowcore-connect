const Order = require('../models/order');

const STATUSES = ['new', 'paid', 'shipped', 'cancelled'];

exports.getAll = async (req, res, next) => {
  try {
    const orders = await Order.findAll(req.query.status);
    res.json({ count: orders.length, orders });
  } catch (err) {
    next(err);
  }
};

exports.getOne = async (req, res, next) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: 'ORDER_NOT_FOUND' });
    const items = await Order.findItems(order.id);
    res.json({ order, items });
  } catch (err) {
    next(err);
  }
};

exports.create = async (req, res, next) => {
  const { customer_name, customer_email, note, items } = req.body;
  if (!customer_name || !customer_email) {
    return res.status(400).json({ error: 'MISSING_FIELDS', message: 'Name and email are required' });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'EMPTY_ORDER' });
  }
  try {
    const order = await Order.create({
      name: customer_name,
      email: customer_email,
      note: note || null,
      items,
    });
    res.status(201).json({ id: order.id, status: 'new', total: order.total });
  } catch (err) {
    if (err.code === 'OUT_OF_STOCK') {
      return res.status(409).json({ error: 'OUT_OF_STOCK', message: 'Not enough stock' });
    }
    next(err);
  }
};

exports.updateStatus = async (req, res, next) => {
  const { status } = req.body;
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'INVALID_STATUS' });
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: 'ORDER_NOT_FOUND' });
    await Order.setStatus(order.id, status);
    res.json({ id: order.id, status });
  } catch (err) {
    next(err);
  }
};
