
'use strict';

const controller = require('./controller');
const emailClient = require('./email');

/* --------------------------------------------------
   Ticket types
-------------------------------------------------- */

const TICKET_TYPES = [
    'Fraud',
    'Dispute – one-time transaction',
    'Dispute – recurring transaction',
    'Stop recurring payment',
    'Stop check payment',
    'Transfer payment'
];

const WINDOW_DAYS = 90;

/* --------------------------------------------------
   Custom validation error
-------------------------------------------------- */

class ValidationError extends Error {
    constructor(errors) {
        super(errors[0]);
        this.name = 'ValidationError';
        this.errors = errors;
    }
}

/* --------------------------------------------------
   Field definitions
-------------------------------------------------- */

const text = (key, label, options = {}) => ({
    key, label, kind: 'text', required: true, ...options
});

const money = (key, label, options = {}) => ({
    key, label, kind: 'money', required: true, min: 0.01, ...options
});

const date = (key, label, options = {}) => ({
    key, label, kind: 'date', required: true, ...options
});

const pick = (key, label, options, extra = {}) => ({
    key, label, kind: 'enum', options, required: true, ...extra
});

const account = (label = 'Account ID') =>
    text('account_id', label, {
        pattern: /^ACC-\d{8}$/,
        hint: 'Use the format ACC-12345678.'
    });

const transactionId = () =>
    text('transaction_id', 'Transaction ID', {
        pattern: /^TXN-\d{10}$/,
        hint: 'Use the format TXN-1234567890.'
    });

const TYPE_FIELDS = {
    'Fraud': [
        account(),
        pick('card_status', 'Card status', ['Still have it', 'Lost', 'Stolen']),
        transactionId(),
        date('transaction_date', 'Transaction date', { window: true }),
        money('amount_charged', 'Amount charged'),
        money('correct_price', 'Correct price', { min: 0 }),
        { key: 'surcharge', computed: true }
    ],

    'Dispute – one-time transaction': [
        account(),
        transactionId(),
        date('transaction_date', 'Transaction date', { window: true }),
        money('disputed_amount', 'Disputed amount'),
        pick('reason', 'Reason', [
            'Not received',
            'Wrong amount',
            'Duplicate charge',
            'Not as described',
            'Other'
        ], { otherNotes: true })
    ],

    'Dispute – recurring transaction': [
        account(),
        text('merchant_name', 'Merchant name'),
        date('transaction_date', 'Date of the disputed charge', { window: true }),
        money('disputed_amount', 'Disputed amount'),
        pick('reason', 'Reason', [
            'Cancelled but still charged',
            'Wrong amount',
            'Never signed up',
            'Other'
        ], { otherNotes: true }),
        date('cancel_date', 'Date the customer cancelled', {
            notFuture: true,
            when: raw => raw.reason === 'Cancelled but still charged'
        })
    ],

    'Stop recurring payment': [
        account(),
        text('merchant_name', 'Merchant name'),
        money('amount', 'Payment amount'),
        pick('frequency', 'Frequency', ['Weekly', 'Monthly', 'Yearly', 'Other']),
        date('next_charge_date', 'Next expected charge', {
            required: false,
            futureOnly: true
        })
    ],

    'Stop check payment': [
        account(),
        text('check_number', 'Check number', {
            pattern: /^\d{3,8}$/,
            hint: 'Use 3 to 8 digits.'
        }),
        money('amount', 'Check amount'),
        text('payee_name', 'Payee name'),
        date('date_written', 'Date written', { window: true }),
        pick('check_cleared', 'Check already cleared', ['No', 'Yes']),
        pick('reason', 'Reason', ['Lost', 'Stolen', 'Wrong amount', 'Other'], {
            otherNotes: true
        })
    ],

    'Transfer payment': [
        pick('transfer_type', 'Transfer type', [
            'Between own accounts',
            'To another person',
            'Wire',
            'To an outside bank'
        ]),
        account('Account ID (sent from)'),
        text('recipient_account_id', 'Recipient account ID'),
        text('confirmation_number', 'Confirmation number', {
            pattern: /^CNF-\d{8}$/,
            hint: 'Use the format CNF-12345678.'
        }),
        money('amount', 'Transfer amount'),
        date('transaction_date', 'Transfer date', { window: true }),
        pick('issue', 'What went wrong', [
            'Wrong recipient',
            'Not received',
            'Wrong amount',
            'Still pending',
            'Other'
        ], { otherNotes: true })
    ]
};

/* --------------------------------------------------
   Helpers
-------------------------------------------------- */

const str = value =>
    typeof value === 'string' ? value.trim() : '';

const pad = number => String(number).padStart(2, '0');

function isoDate(dateValue) {
    return `${dateValue.getFullYear()}-${pad(dateValue.getMonth() + 1)}-${pad(dateValue.getDate())}`;
}

function isValidIsoDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

    const [year, month, day] = value.split('-').map(Number);
    const dateValue = new Date(year, month - 1, day);

    return dateValue.getFullYear() === year &&
        dateValue.getMonth() === month - 1 &&
        dateValue.getDate() === day;
}

function checkField(field, value, bounds) {
    switch (field.kind) {
        case 'text':
            if (value.length > 255) return 'Is too long.';
            if (field.pattern && !field.pattern.test(value)) return field.hint;
            return null;

        case 'money': {
            if (!/^\d+(\.\d{1,2})?$/.test(value)) {
                return 'Enter an amount like 12.50.';
            }

            const number = Number(value);

            if (number > 99999999.99) return 'Is too large.';
            if (number < field.min) {
                return field.min > 0
                    ? `Must be at least $${field.min.toFixed(2)}.`
                    : 'Can’t be negative.';
            }

            return null;
        }

        case 'date':
            if (!isValidIsoDate(value)) return 'Enter a valid date.';

            if (field.window) {
                if (value > bounds.max) return 'The date can’t be in the future.';
                if (value < bounds.min) {
                    return `This is more than ${WINDOW_DAYS} days old.`;
                }
            }

            if (field.notFuture && value > bounds.max) {
                return 'The date can’t be in the future.';
            }

            if (field.futureOnly && value < bounds.max) {
                return 'Must be today or later.';
            }

            return null;

        case 'enum':
            return field.options.includes(value)
                ? null
                : 'Choose one of the listed options.';

        default:
            return null;
    }
}

/* --------------------------------------------------
   Validate ticket input
-------------------------------------------------- */

function validateNewTicket(input) {
    const errors = [];

    const email = str(input.email);
    const type = str(input.type);
    const summary = str(input.summary);
    const notes = str(input.notes);

    const fields = TYPE_FIELDS[type];

    // Common fields
    if (!email) {
        errors.push('Email address is required.');
    } else if (
        email.length > 255 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
        errors.push('Enter a valid email address.');
    }

    if (input.identity_verified !== 'yes') {
        errors.push('Confirm that you’ve verified the caller’s identity.');
    }

    if (!fields) {
        errors.push('Select a ticket type.');
    }

    if (!summary) {
        errors.push('Summary of the problem is required.');
    } else if (summary.length > 255) {
        errors.push('Summary is too long (255 characters max).');
    }

    if (notes.length > 2000) {
        errors.push('Notes are too long (2000 characters max).');
    }

    const details = {};
    let notesRequired = false;

    if (fields) {
        const today = new Date();

        const bounds = {
            max: isoDate(today),
            min: isoDate(new Date(
                today.getFullYear(),
                today.getMonth(),
                today.getDate() - WINDOW_DAYS
            ))
        };

        const raw = {};

        fields.forEach(field => {
            raw[field.key] = str(input[field.key]);
        });

        for (const field of fields) {
            if (field.computed) continue;
            if (field.when && !field.when(raw)) continue;

            const value = raw[field.key];

            if (!value) {
                if (field.required) {
                    errors.push(`${field.label} is required.`);
                }
                continue;
            }

            const problem = checkField(field, value, bounds);

            if (problem) {
                errors.push(`${field.label}: ${problem}`);
                continue;
            }

            details[field.key] = field.kind === 'money'
                ? Math.round(Number(value) * 100) / 100
                : value;

            if (field.otherNotes && value === 'Other') {
                notesRequired = true;
            }
        }

        // Fraud surcharge calculation
        if (
            type === 'Fraud' &&
            details.amount_charged != null &&
            details.correct_price != null
        ) {
            const difference =
                Math.round(details.amount_charged * 100) -
                Math.round(details.correct_price * 100);

            if (difference <= 0) {
                errors.push('The amount charged must be higher than the correct price.');
            } else {
                details.surcharge = difference / 100;
            }
        }

        // Recurring dispute date validation
        if (
            type === 'Dispute – recurring transaction' &&
            details.cancel_date &&
            details.transaction_date &&
            details.cancel_date > details.transaction_date
        ) {
            errors.push('The customer must have cancelled on or before the disputed charge.');
        }

        // Stop check validation
        if (
            type === 'Stop check payment' &&
            details.check_cleared === 'Yes'
        ) {
            errors.push('A cleared check can’t be stopped. Open a dispute instead if the payment was unauthorized.');
        }

        if (notesRequired && !notes) {
            errors.push('Notes are required when you choose Other.');
        }
    }

    if (errors.length) {
        throw new ValidationError(errors);
    }

    return {
        email,
        type,
        summary,
        identity_verified: true,
        notes: notes || null,
        details
    };
}

/* --------------------------------------------------
   Customer email notifications
-------------------------------------------------- */

async function sendTicketNotification(ticketId, recipientEmail, status) {
    const ticketNumber = `TKT-${ticketId}`;
    const subject = `Ticket Update – ${ticketNumber}`;
    const body = `Your ticket has been updated.\n\nReference Number: ${ticketNumber}\n\nCurrent Status: ${status}`;

    let emailRecord = null;

    try {
        emailRecord = await controller.createEmailRecord({
            ticketId,
            recipientEmail,
            subject,
            body
        });
    } catch (error) {
        console.error('Unable to create email tracking record:', error.message);
    }

    try {
        const result = await emailClient.sendEmail({
            to: recipientEmail,
            subject,
            text: body
        });

        if (emailRecord) {
            await controller.updateEmailRecord(emailRecord.id, {
                status: 'sent',
                providerMessageId: result.id
            });
        }
    } catch (error) {
        console.error(`Ticket notification failed for ${ticketNumber}:`, error.message);

        if (emailRecord) {
            try {
                await controller.updateEmailRecord(emailRecord.id, {
                    status: 'failed',
                    errorMessage: error.message.slice(0, 2000)
                });
            } catch (trackingError) {
                console.error('Unable to update failed email record:', trackingError.message);
            }
        }
    }
}

/* --------------------------------------------------
   Create ticket
-------------------------------------------------- */

async function createTicket(input) {
    const validatedData = validateNewTicket(input || {});
    const ticket = await controller.createTicket(validatedData);

    // Email failure must not undo a successfully created ticket.
    await sendTicketNotification(ticket.id, validatedData.email, 'Open');

    return ticket;
}


/* --------------------------------------------------
   Validation for ticket management operations
-------------------------------------------------- */

const TICKET_STATUSES = [
    'Open',
    'In Progress',
    'Pending',
    'Resolved',
    'Closed'
];

const EMAIL_DELIVERY_STATUSES = ['queued', 'sent', 'failed'];

function validateTicketId(value) {
    const id = Number(value);

    if (!Number.isSafeInteger(id) || id <= 0) {
        throw new ValidationError(['Ticket ID must be a positive whole number.']);
    }

    return id;
}

function validateListFilters(input = {}) {
    const errors = [];
    const filters = {};

    const page = input.page === undefined || input.page === ''
        ? 1
        : Number(input.page);
    const limit = input.limit === undefined || input.limit === ''
        ? 20
        : Number(input.limit);

    if (!Number.isInteger(page) || page < 1) {
        errors.push('Page must be a positive whole number.');
    } else {
        filters.page = page;
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        errors.push('Limit must be a whole number between 1 and 100.');
    } else {
        filters.limit = limit;
    }

    if (input.status) {
        const status = str(input.status);
        if (!TICKET_STATUSES.includes(status)) {
            errors.push('Choose a valid ticket status.');
        } else {
            filters.status = status;
        }
    }

    if (input.type) {
        const type = str(input.type);
        if (!TICKET_TYPES.includes(type)) {
            errors.push('Choose a valid ticket type.');
        } else {
            filters.type = type;
        }
    }

    if (input.search !== undefined && input.search !== null) {
        const search = str(String(input.search));
        if (search.length > 100) {
            errors.push('Search text cannot exceed 100 characters.');
        } else if (search) {
            filters.search = search;
        }
    }

    if (errors.length) throw new ValidationError(errors);
    return filters;
}

async function getTickets(input = {}) {
    return controller.getTickets(validateListFilters(input));
}

async function getTicketById(value) {
    const id = validateTicketId(value);
    return controller.getTicketById(id);
}

async function updateTicketStatus(idValue, input = {}) {
    const id = validateTicketId(idValue);
    const status = str(input.status);

    if (!TICKET_STATUSES.includes(status)) {
        throw new ValidationError(['Choose a valid ticket status.']);
    }

    const result = await controller.updateTicketStatus(id, status, 'Admin');

    if (result && result.changed) {
        const ticket = await controller.getTicketById(id);

        if (ticket) {
            await sendTicketNotification(id, ticket.email, result.status);
        }
    }

    return result;
}

async function addProgressNote(idValue, input = {}) {
    const id = validateTicketId(idValue);
    const note = str(input.note);

    if (!note) {
        throw new ValidationError(['Progress note is required.']);
    }

    if (note.length > 2000) {
        throw new ValidationError(['Progress note cannot exceed 2000 characters.']);
    }

    return controller.addProgressNote(id, note, 'Admin');
}

async function createEmailRecord(idValue, input = {}) {
    const ticketId = validateTicketId(idValue);
    const recipientEmail = str(input.recipientEmail);
    const subject = str(input.subject);
    const body = str(input.body);
    const errors = [];

    if (
        !recipientEmail ||
        recipientEmail.length > 255 ||
        !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(recipientEmail)
    ) {
        errors.push('Enter a valid recipient email address.');
    }

    if (!subject) {
        errors.push('Email subject is required.');
    } else if (subject.length > 255) {
        errors.push('Email subject cannot exceed 255 characters.');
    }

    if (!body) {
        errors.push('Email body is required.');
    } else if (body.length > 10000) {
        errors.push('Email body cannot exceed 10000 characters.');
    }

    if (errors.length) throw new ValidationError(errors);

    return controller.createEmailRecord({
        ticketId,
        recipientEmail,
        subject,
        body
    });
}

async function updateEmailRecord(idValue, input = {}) {
    const id = validateTicketId(idValue);
    const status = str(input.status);
    const providerMessageId = str(input.providerMessageId);
    const errorMessage = str(input.errorMessage);

    if (!EMAIL_DELIVERY_STATUSES.includes(status)) {
        throw new ValidationError(['Choose a valid email delivery status.']);
    }

    if (providerMessageId.length > 255) {
        throw new ValidationError(['Provider message ID cannot exceed 255 characters.']);
    }

    if (errorMessage.length > 2000) {
        throw new ValidationError(['Email error message cannot exceed 2000 characters.']);
    }

    if (status === 'failed' && !errorMessage) {
        throw new ValidationError(['An error message is required when email delivery fails.']);
    }

    return controller.updateEmailRecord(id, {
        status,
        providerMessageId: providerMessageId || null,
        errorMessage: errorMessage || null
    });
}

module.exports = {
    TICKET_TYPES,
    TICKET_STATUSES,
    EMAIL_DELIVERY_STATUSES,
    ValidationError,
    createTicket,
    getTickets,
    getTicketById,
    updateTicketStatus,
    addProgressNote,
    createEmailRecord,
    updateEmailRecord
};
