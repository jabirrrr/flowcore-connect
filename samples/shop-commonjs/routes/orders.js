const router = require('express').Router();
const { getAll, getOne, create, updateStatus } = require('../controllers/orderController');
const requireStaff = require('../middleware/requireStaff');

router.post('/', create);
router.get('/', requireStaff, getAll);
router.get('/:id', getOne);
router.put('/:id/status', requireStaff, updateStatus);

module.exports = router;
