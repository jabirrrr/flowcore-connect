export function fail(code) {
  const err = new Error(code);
  err.code = code;
  throw err;
}
