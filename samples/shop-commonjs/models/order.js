const pool = require('../config/db');

exports.findAll = async (status) => {
  let sql = 'SELECT * FROM orders';
  if (status) sql += ' WHERE status = ?';
  const [rows] = await pool.query(sql + ' ORDER BY id DESC', [status]);
  return rows;
};

exports.findById = async (id) => {
  const [rows] = await pool.query('SELECT * FROM orders WHERE id = ?', [id]);
  return rows[0];
};

exports.findItems = async (orderId) => {
  const [rows] = await pool.query(
    `SELECT oi.product_id, p.name, oi.quantity, oi.price
       FROM order_items oi
       JOIN products p ON p.id = oi.product_id
      WHERE oi.order_id = ?`,
    [orderId],
  );
  return rows;
};

exports.setStatus = (id, status) => pool.query('UPDATE orders SET status = ? WHERE id = ?', [status, id]);

exports.create = async ({ name, email, note, items }) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    let total = 0;
    for (const item of items) {
      const [rows] = await conn.query('SELECT price, stock FROM products WHERE id = ?', [item.product_id]);
      if (!rows[0] || rows[0].stock < item.quantity) {
        throw Object.assign(new Error('Not enough stock'), { code: 'OUT_OF_STOCK' });
      }
      item.price = rows[0].price;
      total += item.price * item.quantity;
      await conn.query('UPDATE products SET stock = stock - ? WHERE id = ?', [
        item.quantity,
        item.product_id,
      ]);
    }
    const [order] = await conn.query(
      'INSERT INTO orders (customer_name, customer_email, note, total) VALUES (?, ?, ?, ?)',
      [name, email, note, total],
    );
    await conn.query('INSERT INTO order_items (order_id, product_id, quantity, price) VALUES ?', [
      items.map((item) => [order.insertId, item.product_id, item.quantity, item.price]),
    ]);
    await conn.commit();
    return { id: order.insertId, total };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};
