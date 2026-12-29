const pool = require('../config/db');

exports.findAll = async (category, search) => {
  let sql = 'SELECT id, name, category, price, stock FROM products WHERE 1 = 1';
  const params = [];
  if (category) {
    sql += ' AND category = ?';
    params.push(category);
  }
  if (search) {
    sql += ' AND name LIKE ?';
    params.push(`%${search}%`);
  }
  const [rows] = await pool.query(sql + ' ORDER BY name', params);
  return rows;
};

exports.findById = async (id) => {
  const [rows] = await pool.query('SELECT * FROM products WHERE id = ?', [id]);
  return rows[0];
};

exports.create = async ({ name, category, price, stock }) => {
  const [result] = await pool.query(
    'INSERT INTO products (name, category, price, stock) VALUES (?, ?, ?, ?)',
    [name, category, price, stock],
  );
  return result.insertId;
};

exports.setStock = async (id, stock) => {
  const [result] = await pool.query('UPDATE products SET stock = ? WHERE id = ?', [stock, id]);
  return result.affectedRows > 0;
};
