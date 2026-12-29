import { httpError } from './errors.js';

export function requireTeacher(req, _res, next) {
  if (req.get('x-teacher-token') !== process.env.TEACHER_TOKEN) {
    throw httpError(403, 'TEACHERS_ONLY', 'Only teachers can do this');
  }
  next();
}

export const requireFields =
  (...names) =>
  (req, _res, next) => {
    const missing = names.filter((name) => !req.body?.[name]);
    if (missing.length > 0) throw httpError(400, 'FIELDS_MISSING', `Missing: ${missing.join(', ')}`);
    next();
  };

export const loadSchool = (db) => async (req, _res, next) => {
  req.school = await db('schools').where({ id: req.params.schoolId }).first();
  if (!req.school) throw httpError(404, 'SCHOOL_NOT_FOUND', 'No such school');
  next();
};
