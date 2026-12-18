'use strict';

/**
 * HTTP controller = request/response only. It reads input from the request,
 * calls service.js, and turns the result (or error) into an HTTP response.
 * No business rules and no SQL live here.
 */

const service = require('./service');

// There is no login yet, so every action is attributed to the signed-in MSR
// shown in the console header. Replace with req.user when auth is added.
const actorName = (req) => (req.user && req.user.name) || 'Sarah Collins';

/* GET /api/ticket-types  -> used to build the Type dropdown / filters */
function getMeta(req, res) {
  res.json({
    types: service.TICKET_TYPES,
    statuses: service.STATUSES,
    pageSize: service.PAGE_SIZE,
  });
}

/* GET /api/tickets?q=&status=&type=&page= */
async function list(req, res, next) {
  try {
    const { q, status, type, page } = req.query;
    const result = await service.listTickets({
      q: typeof q === 'string' ? q.trim() : '',
      status: typeof status === 'string' ? status : '',
      type: typeof type === 'string' ? type : '',
      page: Number.parseInt(page, 10) || 1,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
}

/* GET /api/tickets/:ticketNumber  (e.g. TKT-100245) */
async function get(req, res, next) {
  try {
    res.json(await service.getTicket(req.params.ticketNumber));
  } catch (err) {
    next(err);
  }
}

/* POST /api/tickets  (JSON or the form's urlencoded body) */
async function create(req, res, next) {
  try {
    const created = await service.createTicket(req.body, actorName(req));
    res.status(201).location(`/api/tickets/${created.ticketNumber}`).json(created);
  } catch (err) {
    next(err);
  }
}

/* PATCH /api/tickets/:ticketNumber  body: { status, note } */
async function update(req, res, next) {
  try {
    res.json(await service.updateTicket(req.params.ticketNumber, req.body, actorName(req)));
  } catch (err) {
    next(err);
  }
}

/* GET /api/tickets/:ticketNumber/emails/:emailId */
async function getEmail(req, res, next) {
  try {
    res.json(await service.getEmail(req.params.ticketNumber, req.params.emailId));
  } catch (err) {
    next(err);
  }
}

/* GET /api/health */
async function health(req, res) {
  try {
    await service.checkHealth();
    res.json({ ok: true });
  } catch (err) {
    res.status(503).json({ ok: false });
  }
}

/* Maps service errors to HTTP responses. Mounted last in route.js. */
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (err instanceof service.ValidationError) {
    return res.status(422).json({ error: err.message, errors: err.errors });
  }
  if (err instanceof service.NotFoundError) {
    return res.status(404).json({ error: err.message });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Request body is not valid JSON.' });
  }
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
}

module.exports = { getMeta, list, get, create, update, getEmail, health, errorHandler };
