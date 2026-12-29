module.exports = (req, res, next) => {
  const token = req.headers['x-staff-token'];
  if (!token || token !== process.env.STAFF_TOKEN) {
    return res.status(401).json({ error: 'UNAUTHORIZED' });
  }
  next();
};
