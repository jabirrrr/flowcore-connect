import { Router } from 'express';
import { httpError } from '../errors.js';
import { requireFields, requireTeacher } from '../middleware.js';
import { createEnrolmentsRouter } from './enrolments.js';

export function createCoursesRouter({ db, video }) {
  const router = Router({ mergeParams: true });

  async function findCourse(req) {
    const course = await db('courses').where({ id: req.params.courseId, school_id: req.school.id }).first();
    if (!course) throw httpError(404, 'COURSE_NOT_FOUND', 'No such course at this school');
    return course;
  }

  router.get('/', async (req, res) => {
    const query = db('courses').where({ school_id: req.school.id }).orderBy('title');
    if (req.query.level) query.where({ level: req.query.level });
    const courses = await query;
    res.json({ courses, school: req.school.name });
  });

  router.post('/', [requireTeacher, requireFields('title', 'seats')], async (req, res) => {
    const { title, seats, level = 'beginner' } = req.body;
    if (!Number.isInteger(seats) || seats < 1) {
      throw httpError(422, 'INVALID_SEATS', 'Seats has to be a whole number above zero');
    }
    const [course] = await db('courses')
      .insert({ school_id: req.school.id, title, seats, level })
      .returning(['id', 'title', 'seats', 'level']);
    res.status(201).json(course);
  });

  router.get('/:courseId', async (req, res) => {
    const course = await findCourse(req);
    const lessons = await db('lessons').where({ course_id: course.id }).orderBy('id');
    res.json({ ...course, lessons });
  });

  router.post('/:courseId/lessons', [requireTeacher, requireFields('title', 'videoId')], async (req, res) => {
    const course = await findCourse(req);
    const { title, videoId } = req.body;
    const { duration } = await video.getVideo(videoId);
    await db('lessons').insert({ course_id: course.id, title, video_id: videoId, seconds: duration });
    res.status(201).json({ title, seconds: duration });
  });

  router.use('/:courseId/enrolments', createEnrolmentsRouter({ db }));

  return router;
}
