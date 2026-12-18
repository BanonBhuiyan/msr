
'use strict';

const express = require('express');
const service = require('./service');
const controller = require('./controller');

const router = express.Router();

/* --------------------------------------------------
   GET /api/health
   Test backend and database connection
-------------------------------------------------- */

router.get('/health', async (req, res) => {
    try {
        await controller.testConnection();

        res.status(200).json({
            success: true,
            message: 'Backend and database are connected.'
        });

    } catch (error) {
        console.error('Database connection failed:', error.message);

        res.status(503).json({
            success: false,
            message: 'Database connection failed.'
        });
    }
});

/* --------------------------------------------------
   POST /api/tickets
   Create a new ticket
-------------------------------------------------- */

router.post('/tickets', async (req, res) => {
    try {
        const ticket = await service.createTicket(req.body);

        res.status(201).json({
            success: true,
            message: 'Ticket created successfully.',
            ticket
        });

    } catch (error) {
        if (error instanceof service.ValidationError) {
            return res.status(422).json({
                success: false,
                message: 'Ticket validation failed.',
                errors: error.errors
            });
        }

        console.error('Ticket creation failed:', error);

        res.status(500).json({
            success: false,
            message: 'Unable to create ticket.'
        });
    }
});

module.exports = router;
