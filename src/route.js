'use strict';

const express = require('express');
const service = require('./service');
const controller = require('./controller');

const router = express.Router();

/* --------------------------------------------------
   Shared error response helper
-------------------------------------------------- */

function handleRouteError(res, error, action) {
    if (error instanceof service.ValidationError) {
        return res.status(422).json({
            success: false,
            message: 'Validation failed.',
            errors: error.errors
        });
    }

    console.error(`${action} failed:`, error);

    return res.status(500).json({
        success: false,
        message: `Unable to ${action.toLowerCase()}.`
    });
}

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

        return handleRouteError(res, error, 'create ticket');
    }
});

/* --------------------------------------------------
   GET /api/tickets
   List, search, filter, and paginate tickets

   Query parameters:
   ?search=
   ?status=
   ?type=
   ?page=
   ?limit=
-------------------------------------------------- */

router.get('/tickets', async (req, res) => {
    try {
        const result = await service.getTickets(req.query);

        res.status(200).json({
            success: true,
            ...result
        });
    } catch (error) {
        return handleRouteError(res, error, 'retrieve tickets');
    }
});

/* --------------------------------------------------
   GET /api/tickets/:id
   Retrieve one ticket with details, activity, and emails
-------------------------------------------------- */

router.get('/tickets/:id', async (req, res) => {
    try {
        const ticket = await service.getTicketById(req.params.id);

        if (!ticket) {
            return res.status(404).json({
                success: false,
                message: 'Ticket not found.'
            });
        }

        res.status(200).json({
            success: true,
            ticket
        });
    } catch (error) {
        return handleRouteError(res, error, 'retrieve ticket');
    }
});

/* --------------------------------------------------
   PATCH /api/tickets/:id/status
   Update ticket status and record activity
-------------------------------------------------- */

router.patch('/tickets/:id/status', async (req, res) => {
    try {
        const result = await service.updateTicketStatus(
            req.params.id,
            req.body
        );

        if (!result) {
            return res.status(404).json({
                success: false,
                message: 'Ticket not found.'
            });
        }

        res.status(200).json({
            success: true,
            message: result.changed
                ? 'Ticket status updated successfully.'
                : 'Ticket already has this status.',
            ticket: result
        });
    } catch (error) {
        return handleRouteError(res, error, 'update ticket status');
    }
});

/* --------------------------------------------------
   POST /api/tickets/:id/notes
   Add a progress note and record activity
-------------------------------------------------- */

router.post('/tickets/:id/notes', async (req, res) => {
    try {
        const result = await service.addProgressNote(
            req.params.id,
            req.body
        );

        if (!result) {
            return res.status(404).json({
                success: false,
                message: 'Ticket not found.'
            });
        }

        res.status(201).json({
            success: true,
            message: 'Progress note added successfully.',
            note: result
        });
    } catch (error) {
        return handleRouteError(res, error, 'add progress note');
    }
});

/* --------------------------------------------------
   POST /api/tickets/:id/emails
   Create an email record (does not send the email)
-------------------------------------------------- */

router.post('/tickets/:id/emails', async (req, res) => {
    try {
        const result = await service.createEmailRecord(
            req.params.id,
            req.body
        );

        res.status(201).json({
            success: true,
            message: 'Email record created. Email has not been sent.',
            email: result
        });
    } catch (error) {
        return handleRouteError(res, error, 'create email record');
    }
});

/* --------------------------------------------------
   PATCH /api/emails/:emailId/delivery
   Record the result returned by an email provider
-------------------------------------------------- */

router.patch('/emails/:emailId/delivery', async (req, res) => {
    try {
        const updated = await service.updateEmailRecord(
            req.params.emailId,
            req.body
        );

        if (!updated) {
            return res.status(404).json({
                success: false,
                message: 'Email record not found.'
            });
        }

        res.status(200).json({
            success: true,
            message: 'Email delivery record updated.'
        });
    } catch (error) {
        return handleRouteError(res, error, 'update email delivery record');
    }
});

module.exports = router;
