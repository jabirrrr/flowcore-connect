const Product = require('../models/product');

exports.getAll = async (req, res, next) => {
  try {
    const products = await Product.findAll(req.query.category, req.query.search);
    res.json(products);
  } catch (err) {
    next(err);
  }
};

exports.getOne = async (req, res, next) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ error: 'PRODUCT_NOT_FOUND' });
    res.json(product);
  } catch (err) {
    next(err);
  }
};

exports.create = async (req, res, next) => {
  const { name, category, price, stock } = req.body;
  if (!name || typeof price !== 'number') {
    return res.status(400).json({ error: 'MISSING_FIELDS', message: 'Name and price are required' });
  }
  try {
    const id = await Product.create({ name, category: category || null, price, stock: Number(stock) || 0 });
    res.status(201).json({ id, name, price });
  } catch (err) {
    next(err);
  }
};

exports.updateStock = async (req, res, next) => {
  const stock = parseInt(req.body.stock, 10);
  if (isNaN(stock) || stock < 0) return res.status(400).json({ error: 'INVALID_STOCK' });
  try {
    const found = await Product.setStock(req.params.id, stock);
    if (!found) return res.status(404).json({ error: 'PRODUCT_NOT_FOUND' });
    res.json({ id: req.params.id, stock });
  } catch (err) {
    next(err);
  }
};
