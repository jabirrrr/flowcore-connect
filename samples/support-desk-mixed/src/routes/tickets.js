import { Router } from 'express';
import { addReply, getAttachment, getTicket, listTickets, openTicket } from '../controllers/index.js';
import agentOnly from '../middleware/agentOnly.js';
import { changeTicket } from '../services/ticketService.js';
import { asyncHandler } from '../utils/index.js';

const router = Router();

router.get('/', agentOnly, asyncHandler(listTickets));
router.post('/', asyncHandler(openTicket));
router.get(/^\/files\/(.+\.(?:png|jpg|pdf))$/, asyncHandler(getAttachment));
router.get('/:id', asyncHandler(getTicket));
router.post('/:id/replies', asyncHandler(addReply));
router.patch(
  '/:id',
  agentOnly,
  asyncHandler(async (req, res) => {
    const ticket = await changeTicket(req.params.id, req.body);
    res.json({ ticket });
  }),
);

export default router;
