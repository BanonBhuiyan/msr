'use strict';

/**
 * Service = business rules only: ticket types and their fields, validation,
 * status rules, and the customer emails. It never writes SQL; all database
 * access goes through ./controller.js.
 */

const repo = require('./controller');

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const STATUSES = ['Open', 'In progress', 'Closed'];
const WINDOW_DAYS = 90; // transactions must be reported within 90 days
const PAGE_SIZE = 10;

const TICKET_TYPES = [
  'Fraud',
  'Dispute – one-time transaction',
  'Dispute – recurring transaction',
  'Stop recurring payment',
  'Stop check payment',
  'Transfer payment',
];

class ValidationError extends Error {
  constructor(errors) {
    super(errors[0]);
    this.name = 'ValidationError';
    this.errors = errors;
  }
}

class NotFoundError extends Error {
  constructor(message = 'Not found') {
    super(message);
    this.name = 'NotFoundError';
    this.status = 404;
  }
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');

const format = {
  // "2027-01-14" -> "Jan 14, 2027"
  date: (iso) => {
    const [y, m, d] = String(iso).split('-').map(Number);
    return `${MONTHS[m - 1]} ${d}, ${y}`;
  },
  // 39.99 -> "$39.99"
  money: (n) =>
    '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
};

function isoDate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function isValidIsoDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/* ------------------------------------------------------------------ */
/* Ticket-type field definitions                                       */
/* Single source of truth for validation and the detail-page layout.   */
/* The `key`s match the `name` attributes in public/new-ticket.html.     */
/* ------------------------------------------------------------------ */

const text = (key, label, o = {}) => ({ key, label, kind: 'text', required: true, ...o });
const money = (key, label, o = {}) => ({ key, label, kind: 'money', required: true, min: 0.01, ...o });
const date = (key, label, o = {}) => ({ key, label, kind: 'date', required: true, ...o });
const pick = (key, label, options, o = {}) => ({ key, label, kind: 'enum', options, required: true, ...o });

const account = (label = 'Account ID') =>
  text('account_id', label, { pattern: /^ACC-\d{8}$/, hint: 'Use the format ACC-12345678.' });
const transactionId = () =>
  text('transaction_id', 'Transaction ID', { pattern: /^TXN-\d{10}$/, hint: 'Use the format TXN-1234567890.' });

const TYPE_FIELDS = {
  Fraud: [
    account(),
    pick('card_status', 'Card status', ['Still have it', 'Lost', 'Stolen']),
    transactionId(),
    date('transaction_date', 'Transaction date', { window: true }),
    money('amount_charged', 'Amount charged'),
    money('correct_price', 'Correct price', { min: 0 }),
    { key: 'surcharge', label: 'Surcharge', kind: 'money', computed: true },
  ],

  'Dispute – one-time transaction': [
    account(),
    transactionId(),
    date('transaction_date', 'Transaction date', { window: true }),
    money('disputed_amount', 'Disputed amount'),
    pick('reason', 'Reason', ['Not received', 'Wrong amount', 'Duplicate charge', 'Not as described', 'Other'], {
      otherNotes: true,
    }),
  ],

  'Dispute – recurring transaction': [
    account(),
    text('merchant_name', 'Merchant name'),
    date('transaction_date', 'Date of the disputed charge', { window: true }),
    money('disputed_amount', 'Disputed amount'),
    pick('reason', 'Reason', ['Cancelled but still charged', 'Wrong amount', 'Never signed up', 'Other'], {
      otherNotes: true,
    }),
    date('cancel_date', 'Date the customer cancelled', {
      notFuture: true,
      when: (raw) => raw.reason === 'Cancelled but still charged',
    }),
  ],

  'Stop recurring payment': [
    account(),
    text('merchant_name', 'Merchant name'),
    money('amount', 'Payment amount'),
    pick('frequency', 'Frequency', ['Weekly', 'Monthly', 'Yearly', 'Other']),
    date('next_charge_date', 'Next expected charge', { required: false, futureOnly: true }),
  ],

  'Stop check payment': [
    account(),
    text('check_number', 'Check number', { pattern: /^\d{3,8}$/, hint: 'Use 3 to 8 digits.' }),
    money('amount', 'Check amount'),
    text('payee_name', 'Payee name'),
    date('date_written', 'Date written', { window: true }),
    pick('check_cleared', 'Check already cleared', ['No', 'Yes']),
    pick('reason', 'Reason', ['Lost', 'Stolen', 'Wrong amount', 'Other'], { otherNotes: true }),
  ],

  'Transfer payment': [
    pick('transfer_type', 'Transfer type', [
      'Between own accounts',
      'To another person',
      'Wire',
      'To an outside bank',
    ]),
    account('Account ID (sent from)'),
    text('recipient_account_id', 'Recipient account ID'),
    text('confirmation_number', 'Confirmation number', {
      pattern: /^CNF-\d{8}$/,
      hint: 'Use the format CNF-12345678.',
    }),
    money('amount', 'Transfer amount'),
    date('transaction_date', 'Transfer date', { window: true }),
    pick('issue', 'What went wrong', ['Wrong recipient', 'Not received', 'Wrong amount', 'Still pending', 'Other'], {
      otherNotes: true,
    }),
  ],
};

/* ------------------------------------------------------------------ */
/* Validation (mirrors the browser checks – never trust the client)    */
/* ------------------------------------------------------------------ */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const cents = (n) => Math.round(n * 100);

function checkField(f, v, bounds) {
  switch (f.kind) {
    case 'text':
      if (v.length > 255) return 'Is too long.';
      if (f.pattern && !f.pattern.test(v)) return f.hint;
      return null;

    case 'money': {
      if (!/^\d+(\.\d{1,2})?$/.test(v)) return 'Enter an amount like 12.50.';
      const n = Number(v);
      if (n > 99999999.99) return 'Is too large.';
      if (n < f.min) return f.min > 0 ? `Must be at least ${format.money(f.min)}.` : 'Can’t be negative.';
      return null;
    }

    case 'date':
      if (!isValidIsoDate(v)) return 'Enter a valid date.';
      if (f.window) {
        if (v > bounds.max) return 'The date can’t be in the future.';
        if (v < bounds.min) return `This is more than ${WINDOW_DAYS} days old. We can’t open a ticket for it.`;
      }
      if (f.notFuture && v > bounds.max) return 'The date can’t be in the future.';
      if (f.futureOnly && v < bounds.max) return 'Must be today or later.';
      return null;

    case 'enum':
      return f.options.includes(v) ? null : 'Choose one of the listed options.';

    default:
      return null;
  }
}

function validateNewTicket(input) {
  const errors = [];
  const email = str(input.email);
  const type = str(input.type);
  const summary = str(input.summary);
  const notes = str(input.notes);
  const fields = TYPE_FIELDS[type];

  if (!email) errors.push('Email address is required.');
  else if (email.length > 255 || !EMAIL_RE.test(email)) errors.push('Enter a valid email address.');

  if (input.identity_verified !== 'yes') errors.push('Confirm that you’ve verified the caller’s identity.');
  if (!fields) errors.push('Select a ticket type.');

  if (!summary) errors.push('Summary of the problem is required.');
  else if (summary.length > 255) errors.push('Summary is too long (255 characters max).');

  if (notes.length > 2000) errors.push('Notes are too long (2000 characters max).');

  const details = {};
  let notesRequired = false;

  if (fields) {
    const now = new Date();
    const bounds = {
      max: isoDate(now),
      min: isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - WINDOW_DAYS)),
    };

    const raw = {};
    fields.forEach((f) => {
      raw[f.key] = str(input[f.key]);
    });

    for (const f of fields) {
      if (f.computed) continue;
      if (f.when && !f.when(raw)) continue;

      const v = raw[f.key];
      if (!v) {
        if (f.required) errors.push(`${f.label} is required.`);
        continue;
      }
      const problem = checkField(f, v, bounds);
      if (problem) {
        errors.push(`${f.label}: ${problem}`);
        continue;
      }
      details[f.key] = f.kind === 'money' ? Math.round(Number(v) * 100) / 100 : v;
      if (f.otherNotes && v === 'Other') notesRequired = true;
    }

    // Cross-field rules
    if (type === 'Fraud' && details.amount_charged != null && details.correct_price != null) {
      const diff = cents(details.amount_charged) - cents(details.correct_price);
      if (diff <= 0) errors.push('The amount charged must be higher than the correct price.');
      else details.surcharge = diff / 100; // always calculated here, never trusted from the form
    }

    if (type === 'Dispute – recurring transaction' && details.cancel_date && details.transaction_date) {
      if (details.cancel_date > details.transaction_date) {
        errors.push('The customer must have cancelled on or before the disputed charge.');
      }
    }

    if (type === 'Stop check payment' && details.check_cleared === 'Yes') {
      errors.push('A cleared check can’t be stopped. Open a dispute instead if the payment was unauthorized.');
    }

    if (notesRequired && !notes) errors.push('Notes are required when you choose Other.');
  }

  if (errors.length) throw new ValidationError(errors);
  return { email, type, summary, notes: notes || null, details };
}

/* ------------------------------------------------------------------ */
/* Row mapping                                                         */
/* ------------------------------------------------------------------ */

const parseTicketNumber = (n) => {
  const m = /^TKT-(\d+)$/i.exec(String(n || ''));
  return m ? Number(m[1]) : null;
};

const toTicket = (r) => ({
  id: r.id,
  ticketNumber: `TKT-${r.id}`,
  email: r.email,
  type: r.type,
  summary: r.summary,
  status: r.status,
  identityVerified: !!r.identity_verified,
  notes: r.notes,
  resolution: r.resolution,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  closedAt: r.closed_at,
});

// Labelled, display-ready rows for the "<type> details" block on the detail page.
function detailRows(type, details) {
  return (TYPE_FIELDS[type] || [])
    .filter((f) => details[f.key] != null && details[f.key] !== '')
    .map((f) => {
      const v = details[f.key];
      const value = f.kind === 'money' ? format.money(v) : f.kind === 'date' ? format.date(v) : v;
      return { label: f.label, value };
    });
}

const notFound = (what = 'ticket') => new NotFoundError(`We couldn’t find that ${what}.`);

/* ------------------------------------------------------------------ */
/* Queries                                                             */
/* ------------------------------------------------------------------ */

async function listTickets({ q = '', status = '', type = '', page = 1 } = {}) {
  const filters = { q, status, type };

  const total = await repo.countTickets(filters);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(Math.max(1, page), totalPages);
  const offset = (current - 1) * PAGE_SIZE;

  const rows = await repo.findTickets(filters, PAGE_SIZE, offset);

  return {
    tickets: rows.map(toTicket),
    total,
    page: current,
    totalPages,
    from: total ? offset + 1 : 0,
    to: offset + rows.length,
  };
}

async function getTicket(ticketNumber) {
  const id = parseTicketNumber(ticketNumber);
  if (!id) throw notFound();

  const row = await repo.findTicketById(id);
  if (!row) throw notFound();
  const ticket = toTicket(row);

  const [rawDetails, activity, emails] = await Promise.all([
    repo.findDetails(id),
    repo.findActivity(id),
    repo.findEmails(id),
  ]);

  // MySQL returns JSON columns parsed; MariaDB returns a string.
  let details = rawDetails || {};
  if (typeof details === 'string') details = JSON.parse(details);

  const closedEmail = [...emails].reverse().find((e) => e.label === 'Closed');

  return {
    ...ticket,
    details,
    detailRows: detailRows(ticket.type, details),
    activity,
    emails,
    closedNotifiedAt: closedEmail ? closedEmail.sent_at : ticket.closedAt,
  };
}

async function getEmail(ticketNumber, emailId) {
  const id = parseTicketNumber(ticketNumber);
  const emailNo = Number(emailId);
  if (!id || !Number.isInteger(emailNo)) throw notFound('email');

  const row = await repo.findEmail(id, emailNo);
  if (!row) throw notFound('email');
  return { ...row, ticketNumber: `TKT-${id}` };
}

const checkHealth = () => repo.ping();

/* ------------------------------------------------------------------ */
/* Customer emails (simulated)                                         */
/* ------------------------------------------------------------------ */

// Emails are stored and shown in the console as "Delivered". To send real mail,
// call your provider (e.g. nodemailer) here and store 'Failed' if it throws.
async function sendCustomerEmail(conn, ticket, { label, subject, message, detailLabel = null, detail = null }, now) {
  await repo.insertEmail(conn, {
    ticketId: ticket.id,
    label,
    to: ticket.email,
    subject,
    message,
    detailLabel,
    detail,
    status: 'Delivered',
    sentAt: now,
  });
}

/* ------------------------------------------------------------------ */
/* Commands                                                            */
/* ------------------------------------------------------------------ */

async function createTicket(input, actor) {
  const data = validateNewTicket(input || {});
  const now = new Date();

  const id = await repo.withTransaction(async (conn) => {
    const ticketId = await repo.insertTicket(conn, { ...data, now });
    const ticketNumber = `TKT-${ticketId}`;

    await repo.insertDetails(conn, ticketId, data.details);
    await repo.insertActivity(conn, ticketId, 'Ticket created', actor, now);
    await sendCustomerEmail(
      conn,
      { id: ticketId, email: data.email },
      {
        label: 'Ticket created',
        subject: `Your case ${ticketNumber} has been created`,
        message: `We’ve received your ${data.type} request and opened a case for it.`,
      },
      now
    );
    return ticketId;
  });

  return { id, ticketNumber: `TKT-${id}` };
}

async function updateTicket(ticketNumber, input, actor) {
  const id = parseTicketNumber(ticketNumber);
  if (!id) throw notFound();

  const status = typeof (input || {}).status === 'string' ? input.status.trim() : '';
  const note = typeof (input || {}).note === 'string' ? input.note.trim() : '';
  if (note.length > 1000) throw new ValidationError(['The progress note is too long (1000 characters max).']);

  const now = new Date();

  await repo.withTransaction(async (conn) => {
    const row = await repo.lockTicketById(conn, id);
    if (!row) throw notFound();
    const ticket = toTicket(row);

    if (ticket.status === 'Closed') throw new ValidationError(['This ticket is closed and can’t be changed.']);
    if (!STATUSES.includes(status)) throw new ValidationError(['Choose a valid status.']);
    if (status === 'Closed' && !note) {
      throw new ValidationError(['Add a progress note describing the resolution before closing the ticket.']);
    }

    if (status !== ticket.status) {
      const closing = status === 'Closed';
      await repo.updateStatus(conn, id, {
        status,
        now,
        closedAt: closing ? now : null,
        resolution: closing ? note : null,
      });
      await repo.insertActivity(conn, id, `Status → ${status}`, note || `Updated by ${actor}`, now);
      await sendCustomerEmail(
        conn,
        ticket,
        {
          label: status,
          subject: `Your case ${ticket.ticketNumber} is now ${status}`,
          message: `The status of your ${ticket.type} request has changed to ${status}.`,
          detailLabel: note ? (closing ? 'Resolution' : 'Update') : null,
          detail: note || null,
        },
        now
      );
    } else if (note) {
      // Same status, just a note: log it, but don't email the customer.
      await repo.touchTicket(conn, id, now);
      await repo.insertActivity(conn, id, 'Note added', note, now);
    } else {
      throw new ValidationError(['Nothing to save. Change the status or add a progress note.']);
    }
  });

  return getTicket(ticketNumber);
}

module.exports = {
  STATUSES,
  TICKET_TYPES,
  PAGE_SIZE,
  ValidationError,
  NotFoundError,
  listTickets,
  getTicket,
  getEmail,
  createTicket,
  updateTicket,
  checkHealth,
};
