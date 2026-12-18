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

        // Record ticket creation in the activity history.
        await connection.execute(
            `INSERT INTO ticket_activity
                (ticket_id, action_type, description, actor_name)
             VALUES (?, 'created', ?, 'Admin')`,
            [ticketId, 'Ticket created.']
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


/* --------------------------------------------------
   List tickets with search, filters, and pagination
-------------------------------------------------- */

async function getTickets(filters = {}) {
    const page = Math.max(1, Number.parseInt(filters.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(filters.limit, 10) || 20));
    const offset = (page - 1) * limit;

    const conditions = [];
    const params = [];

    if (filters.status) {
        conditions.push('t.status = ?');
        params.push(filters.status);
    }

    if (filters.type) {
        conditions.push('t.type = ?');
        params.push(filters.type);
    }

    if (filters.search) {
        const search = String(filters.search).trim();
        const ticketSearch = search.replace(/^TKT-/i, '');
        conditions.push(`(
            CAST(t.id AS CHAR) LIKE ?
            OR CONCAT('TKT-', t.id) LIKE ?
            OR t.email LIKE ?
            OR t.summary LIKE ?
        )`);
        params.push(`%${ticketSearch}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    const whereSql = conditions.length
        ? `WHERE ${conditions.join(' AND ')}`
        : '';

    const [countRows] = await pool.execute(
        `SELECT COUNT(*) AS total FROM tickets t ${whereSql}`,
        params
    );

    const [rows] = await pool.execute(
        `SELECT
            t.id,
            CONCAT('TKT-', t.id) AS ticket_number,
            t.email,
            t.type,
            t.summary,
            t.status,
            t.created_at,
            t.updated_at
         FROM tickets t
         ${whereSql}
         ORDER BY t.created_at DESC, t.id DESC
         LIMIT ? OFFSET ?`,
        [...params, limit, offset]
    );

    return {
        tickets: rows,
        pagination: {
            page,
            limit,
            total: Number(countRows[0].total),
            totalPages: Math.ceil(Number(countRows[0].total) / limit)
        }
    };
}

/* --------------------------------------------------
   Retrieve one ticket and its type-specific details
-------------------------------------------------- */

async function getTicketById(id) {
    const [ticketRows] = await pool.execute(
        `SELECT
            t.id,
            CONCAT('TKT-', t.id) AS ticket_number,
            t.email,
            t.type,
            t.summary,
            t.identity_verified,
            t.notes,
            t.status,
            t.created_at,
            t.updated_at
         FROM tickets t
         WHERE t.id = ?`,
        [id]
    );

    if (!ticketRows.length) return null;

    const ticket = ticketRows[0];
    const config = ticketTables[ticket.type];

    if (!config) {
        throw new Error('Ticket has an unsupported type in the database.');
    }

    const [detailRows] = await pool.execute(
        `SELECT ${config.fields.join(', ')}
         FROM ${config.table}
         WHERE ticket_id = ?`,
        [id]
    );

    const [activity] = await pool.execute(
        `SELECT
            id,
            action_type,
            description,
            old_status,
            new_status,
            actor_name,
            created_at
         FROM ticket_activity
         WHERE ticket_id = ?
         ORDER BY created_at DESC, id DESC`,
        [id]
    );

    const [emails] = await pool.execute(
        `SELECT
            id,
            recipient_email,
            subject,
            body,
            delivery_status,
            provider_message_id,
            error_message,
            created_at,
            sent_at
         FROM ticket_emails
         WHERE ticket_id = ?
         ORDER BY created_at DESC, id DESC`,
        [id]
    );

    return {
        ...ticket,
        details: detailRows[0] || {},
        activity,
        emails
    };
}

/* --------------------------------------------------
   Update ticket status and record the change
-------------------------------------------------- */

async function updateTicketStatus(id, newStatus, actorName = 'Admin') {
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const [rows] = await connection.execute(
            'SELECT status FROM tickets WHERE id = ? FOR UPDATE',
            [id]
        );

        if (!rows.length) {
            await connection.rollback();
            return null;
        }

        const oldStatus = rows[0].status;

        if (oldStatus !== newStatus) {
            await connection.execute(
                'UPDATE tickets SET status = ? WHERE id = ?',
                [newStatus, id]
            );

            await connection.execute(
                `INSERT INTO ticket_activity
                    (ticket_id, action_type, description, old_status, new_status, actor_name)
                 VALUES (?, 'status_changed', ?, ?, ?, ?)`,
                [
                    id,
                    `Status changed from ${oldStatus} to ${newStatus}.`,
                    oldStatus,
                    newStatus,
                    actorName
                ]
            );
        }

        await connection.commit();

        return {
            id: Number(id),
            oldStatus,
            status: newStatus,
            changed: oldStatus !== newStatus
        };

    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

/* --------------------------------------------------
   Add a progress note and record it in activity
-------------------------------------------------- */

async function addProgressNote(id, note, actorName = 'Admin') {
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const [tickets] = await connection.execute(
            'SELECT id FROM tickets WHERE id = ? FOR UPDATE',
            [id]
        );

        if (!tickets.length) {
            await connection.rollback();
            return null;
        }

        await connection.execute(
            `INSERT INTO ticket_activity
                (ticket_id, action_type, description, actor_name)
             VALUES (?, 'progress_note', ?, ?)`,
            [id, note, actorName]
        );

        await connection.execute(
            'UPDATE tickets SET updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [id]
        );

        await connection.commit();

        return { ticketId: Number(id), note, actorName };

    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

/* --------------------------------------------------
   Store a customer email record
-------------------------------------------------- */

async function createEmailRecord(emailData) {
    const [result] = await pool.execute(
        `INSERT INTO ticket_emails
            (ticket_id, recipient_email, subject, body, delivery_status)
         VALUES (?, ?, ?, ?, 'queued')`,
        [
            emailData.ticketId,
            emailData.recipientEmail,
            emailData.subject,
            emailData.body
        ]
    );

    return { id: result.insertId, deliveryStatus: 'queued' };
}

/* --------------------------------------------------
   Update email delivery result
-------------------------------------------------- */

async function updateEmailRecord(id, delivery) {
    const status = delivery.status;

    const [result] = await pool.execute(
        `UPDATE ticket_emails
         SET delivery_status = ?,
             provider_message_id = ?,
             error_message = ?,
             sent_at = CASE WHEN ? = 'sent' THEN CURRENT_TIMESTAMP ELSE sent_at END
         WHERE id = ?`,
        [
            status,
            delivery.providerMessageId || null,
            delivery.errorMessage || null,
            status,
            id
        ]
    );

    return result.affectedRows > 0;
}

module.exports = {
    testConnection,
    createTicket,
    getTickets,
    getTicketById,
    updateTicketStatus,
    addProgressNote,
    createEmailRecord,
    updateEmailRecord,
    pool
};