'use strict';

const mysql = require('mysql2/promise');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

/* --------------------------------------------------
   MySQL connection pool
-------------------------------------------------- */

const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

/* --------------------------------------------------
   Ticket type to database table mapping

   Table and column names are fixed internally.
   User input is never used as a SQL identifier.
-------------------------------------------------- */

const ticketTables = {
    'Fraud': {
        table: 'fraud_details',
        fields: [
            'account_id',
            'card_status',
            'transaction_id',
            'transaction_date',
            'amount_charged',
            'correct_price',
            'surcharge'
        ]
    },

    'Dispute – one-time transaction': {
        table: 'dispute_one_time_details',
        fields: [
            'account_id',
            'transaction_id',
            'transaction_date',
            'disputed_amount',
            'reason'
        ]
    },

    'Dispute – recurring transaction': {
        table: 'dispute_recurring_details',
        fields: [
            'account_id',
            'merchant_name',
            'transaction_date',
            'disputed_amount',
            'reason',
            'cancel_date'
        ]
    },

    'Stop recurring payment': {
        table: 'stop_recurring_details',
        fields: [
            'account_id',
            'merchant_name',
            'amount',
            'frequency',
            'next_charge_date'
        ]
    },

    'Stop check payment': {
        table: 'stop_check_details',
        fields: [
            'account_id',
            'check_number',
            'amount',
            'payee_name',
            'date_written',
            'check_cleared',
            'reason'
        ]
    },

    'Transfer payment': {
        table: 'transfer_details',
        fields: [
            'transfer_type',
            'account_id',
            'recipient_account_id',
            'confirmation_number',
            'amount',
            'transaction_date',
            'issue'
        ]
    }
};

/* --------------------------------------------------
   Test database connection
-------------------------------------------------- */

async function testConnection() {
    const connection = await pool.getConnection();

    try {
        await connection.ping();
        return true;
    } finally {
        connection.release();
    }
}

/* --------------------------------------------------
   Create ticket

   1. Insert common information into tickets.
   2. Get the generated ticket ID.
   3. Insert specific information into the
      corresponding details table.
   4. Commit both inserts together.
-------------------------------------------------- */

async function createTicket(data) {
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        // Insert common ticket information.
        const [ticketResult] = await connection.execute(
            `INSERT INTO tickets
                (email, type, summary, identity_verified, notes)
             VALUES (?, ?, ?, ?, ?)`,
            [
                data.email,
                data.type,
                data.summary,
                true,
                data.notes
            ]
        );

        const ticketId = ticketResult.insertId;

        // Find the correct details table.
        const ticketConfig = ticketTables[data.type];

        if (!ticketConfig) {
            throw new Error('Invalid ticket type.');
        }

        const columns = ['ticket_id', ...ticketConfig.fields];

        const values = [
            ticketId,
            ...ticketConfig.fields.map(field =>
                data.details[field] ?? null
            )
        ];

        const placeholders = columns.map(() => '?').join(', ');

        // Insert type-specific information.
        await connection.execute(
            `INSERT INTO ${ticketConfig.table}
                (${columns.join(', ')})
             VALUES (${placeholders})`,
            values
        );

        await connection.commit();

        return {
            id: ticketId,
            ticketNumber: `TKT-${ticketId}`
        };

    } catch (error) {
        await connection.rollback();
        throw error;

    } finally {
        connection.release();
    }
}

module.exports = {
    testConnection,
    createTicket,
    pool
};