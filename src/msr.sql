
USE msr;

CREATE TABLE tickets (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) NOT NULL,
    type VARCHAR(100) NOT NULL,
    summary VARCHAR(255) NOT NULL,
    identity_verified BOOLEAN NOT NULL,
    notes TEXT,
    status VARCHAR(30) NOT NULL DEFAULT 'Open',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE = InnoDB;


CREATE TABLE fraud_details (
    ticket_id BIGINT UNSIGNED PRIMARY KEY,
    account_id VARCHAR(20) NOT NULL,
    card_status VARCHAR(20) NOT NULL,
    transaction_id VARCHAR(30) NOT NULL,
    transaction_date DATE NOT NULL,
    amount_charged DECIMAL(10,2) NOT NULL,
    correct_price DECIMAL(10,2) NOT NULL,
    surcharge DECIMAL(10,2) NOT NULL,

    CONSTRAINT fk_fraud_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES tickets(id)
        ON DELETE CASCADE
) ENGINE = InnoDB;


CREATE TABLE dispute_one_time_details (
    ticket_id BIGINT UNSIGNED PRIMARY KEY,
    account_id VARCHAR(20) NOT NULL,
    transaction_id VARCHAR(30) NOT NULL,
    transaction_date DATE NOT NULL,
    disputed_amount DECIMAL(10,2) NOT NULL,
    reason VARCHAR(100) NOT NULL,

    CONSTRAINT fk_one_time_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES tickets(id)
        ON DELETE CASCADE
) ENGINE = InnoDB;


CREATE TABLE dispute_recurring_details (
    ticket_id BIGINT UNSIGNED PRIMARY KEY,
    account_id VARCHAR(20) NOT NULL,
    merchant_name VARCHAR(255) NOT NULL,
    transaction_date DATE NOT NULL,
    disputed_amount DECIMAL(10,2) NOT NULL,
    reason VARCHAR(100) NOT NULL,
    cancel_date DATE,

    CONSTRAINT fk_recurring_dispute_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES tickets(id)
        ON DELETE CASCADE
) ENGINE = InnoDB;


CREATE TABLE stop_recurring_details (
    ticket_id BIGINT UNSIGNED PRIMARY KEY,
    account_id VARCHAR(20) NOT NULL,
    merchant_name VARCHAR(255) NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    frequency VARCHAR(30) NOT NULL,
    next_charge_date DATE,

    CONSTRAINT fk_stop_recurring_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES tickets(id)
        ON DELETE CASCADE
) ENGINE = InnoDB;


CREATE TABLE stop_check_details (
    ticket_id BIGINT UNSIGNED PRIMARY KEY,
    account_id VARCHAR(20) NOT NULL,
    check_number VARCHAR(8) NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    payee_name VARCHAR(255) NOT NULL,
    date_written DATE NOT NULL,
    check_cleared VARCHAR(10) NOT NULL,
    reason VARCHAR(100) NOT NULL,

    CONSTRAINT fk_stop_check_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES tickets(id)
        ON DELETE CASCADE
) ENGINE = InnoDB;


CREATE TABLE transfer_details (
    ticket_id BIGINT UNSIGNED PRIMARY KEY,
    transfer_type VARCHAR(100) NOT NULL,
    account_id VARCHAR(20) NOT NULL,
    recipient_account_id VARCHAR(255) NOT NULL,
    confirmation_number VARCHAR(30) NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    transaction_date DATE NOT NULL,
    issue VARCHAR(100) NOT NULL,

    CONSTRAINT fk_transfer_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES tickets(id)
        ON DELETE CASCADE
) ENGINE = InnoDB;

SHOW TABLES;

SELECT
    TABLE_NAME,
    COLUMN_NAME,
    CONSTRAINT_NAME,
    REFERENCED_TABLE_NAME,
    REFERENCED_COLUMN_NAME
FROM information_schema.KEY_COLUMN_USAGE
WHERE TABLE_SCHEMA = 'msr'
  AND REFERENCED_TABLE_NAME IS NOT NULL;