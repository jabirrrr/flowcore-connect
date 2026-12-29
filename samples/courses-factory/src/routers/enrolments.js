import { Router } from 'express';
import { httpError } from '../errors.js';
import { requireFields, requireTeacher } from '../middleware.js';

export const createEnrolmentsRouter = ({ db }) => {
  const router = Router({ mergeParams: true });

  router.get('/', requireTeacher, async (req, res) => {
    const enrolments = await db('enrolments').where({ course_id: req.params.courseId });
    res.json({ enrolments });
  });

  router.post('/', requireFields('name', 'email'), async (req, res) => {
    const { name, email } = req.body;
    const id = await db.transaction(async (trx) => {
      const course = await trx('courses').where({ id: req.params.courseId }).forUpdate().first();
      if (!course) throw httpError(404, 'COURSE_NOT_FOUND', 'No such course at this school');
      const [{ count }] = await trx('enrolments').where({ course_id: course.id, status: 'active' }).count();
      if (Number(count) >= course.seats) throw httpError(409, 'COURSE_FULL', 'This course is full');
      const [row] = await trx('enrolments')
        .insert({ course_id: course.id, student_name: name, student_email: email })
        .returning('id');
      return row.id;
    });
    res.status(201).json({ id, status: 'active' });
  });

  router.delete('/:enrolmentId', async (req, res) => {
    const { enrolmentId, courseId } = req.params;
    const changed = await db('enrolments')
      .where({ id: enrolmentId, course_id: courseId })
      .update({ status: 'dropped' });
    if (!changed) throw httpError(404, 'ENROLMENT_NOT_FOUND', 'No such enrolment');
    res.status(204).end();
  });

  return router;
};
