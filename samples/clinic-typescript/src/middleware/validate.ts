import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny } from 'zod';

/** Replaces the body with the parsed one. A ZodError ends up in the error handler. */
export const validate = (schema: ZodTypeAny) => (req: Request, _res: Response, next: NextFunction) => {
  req.body = schema.parse(req.body);
  next();
};
