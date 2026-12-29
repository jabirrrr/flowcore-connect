import { BILLING_ERRORS, ERRORS } from '../config/errors.js';

const ALL = { ...ERRORS, ...BILLING_ERRORS };

export function sendError(err, req, res, next) {
  const code = ALL[err.code] ? err.code : 'SERVER_ERROR';
  if (code === 'SERVER_ERROR') console.error(err);
  res.status(ALL[code].status).json({ error: { code, message: ALL[code].message } });
}
