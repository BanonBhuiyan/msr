'use strict';

const express = require('express');
const controller = require('./controller');

const router = express.Router();

router.get('/health', controller.health);
router.get('/ticket-types', controller.getMeta);

router.get('/tickets', controller.list);
router.post('/tickets', controller.create);
router.get('/tickets/:ticketNumber', controller.get);
router.patch('/tickets/:ticketNumber', controller.update);
router.get('/tickets/:ticketNumber/emails/:emailId', controller.getEmail);

// Unknown /api paths -> JSON 404 instead of an HTML page
router.use((req, res) => res.status(404).json({ error: 'Not found' }));

router.use(controller.errorHandler);

module.exports = router;

/*
 * Mount it in your server file:
 *
 *   const express = require('express');
 *   const routes = require('./route');
 *   const app = express();
 *   app.use(express.json());
 *   app.use(express.urlencoded({ extended: false }));
 *   app.use(express.static('public'));
 *   app.use('/api', routes);
 */
