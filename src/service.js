
'use strict';

const controller = require('./controller');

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
   Create ticket
-------------------------------------------------- */

async function createTicket(input) {
    const validatedData = validateNewTicket(input || {});

    return controller.createTicket(validatedData);
}

module.exports = {
    TICKET_TYPES,
    ValidationError,
    createTicket
};
