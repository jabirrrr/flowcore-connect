export function httpError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

export function errorHandler(err, _req, res, _next) {
  if (!err.status) {
    console.error(err);
    return res.status(500).json({ error: { code: 'INTERNAL', message: 'Unexpected error' } });
  }
  res.status(err.status).json({ error: { code: err.code, message: err.message } });
}
