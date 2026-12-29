import { Router } from 'express';
import { loadSchool, requireFields, requireTeacher } from '../middleware.js';
import { createCoursesRouter } from './courses.js';

export function createSchoolsRouter({ db, video }) {
  const router = Router();

  async function listSchools(req, res) {
    const schools = await db('schools').select('id', 'name', 'city').orderBy('name');
    res.json({ schools });
  }

  async function addSchool(req, res) {
    const { name, city } = req.body;
    const [school] = await db('schools').insert({ name, city }).returning(['id', 'name']);
    res.status(201).json(school);
  }

  router.get('/', listSchools);
  router.post('/', requireTeacher, requireFields('name', 'city'), addSchool);
  router.use('/:schoolId/courses', loadSchool(db), createCoursesRouter({ db, video }));

  return router;
}
