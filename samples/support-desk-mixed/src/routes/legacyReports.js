import { Router } from 'express';

// TODO: remove, the dashboard replaced this
const router = Router();

router.post('/weekly/send', (req, res) => {
  res.json({ sentTo: req.body.email });
});

export default router;
