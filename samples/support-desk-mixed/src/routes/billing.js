import express from 'express';
import * as controllers from '../controllers/index.js';
import { asyncHandler } from '../utils/index.js';

const router = express.Router();

router.post('/checkout', asyncHandler(controllers.startCheckout));

export default router;
