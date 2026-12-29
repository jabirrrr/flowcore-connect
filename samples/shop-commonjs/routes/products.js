const express = require('express');
const router = express.Router();
const productController = require('../controllers/productController');
const requireStaff = require('../middleware/requireStaff');

router.get('/', productController.getAll);
router.get('/:id', productController.getOne);
router.post('/', requireStaff, productController.create);
router.patch('/:id/stock', requireStaff, productController.updateStock);

module.exports = router;
