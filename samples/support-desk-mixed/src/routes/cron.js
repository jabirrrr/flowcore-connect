import { Router } from 'express';
import { closeStaleTickets } from '../services/ticketService.js';
import { asyncHandler, fail } from '../utils/index.js';

const router = Router();

router.get(
  '/close-stale',
  asyncHandler(async (req, res) => {
    if (req.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) fail('NOT_ALLOWED');
    const closed = await closeStaleTickets();
    res.json({ closed });
  }),
);

export default router;
