USE msr;

-- Run this migration once against the existing MSR database.
-- It adds tracking for ticket updates, activity history, and customer emails.

ALTER TABLE tickets
    ADD COLUMN updated_at DATETIME NOT NULL
        DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP;

CREATE TABLE ticket_activity (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    ticket_id BIGINT UNSIGNED NOT NULL,
    action_type VARCHAR(50) NOT NULL,
    description TEXT NOT NULL,
    old_status VARCHAR(30),
    new_status VARCHAR(30),
    actor_name VARCHAR(100) NOT NULL DEFAULT 'Admin',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    INDEX idx_ticket_activity_ticket_created (ticket_id, created_at),

    CONSTRAINT fk_ticket_activity_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES tickets(id)
        ON DELETE CASCADE
) ENGINE = InnoDB;

CREATE TABLE ticket_emails (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    ticket_id BIGINT UNSIGNED NOT NULL,
    recipient_email VARCHAR(255) NOT NULL,
    subject VARCHAR(255) NOT NULL,
    body MEDIUMTEXT NOT NULL,
    delivery_status ENUM('queued', 'sent', 'failed')
        NOT NULL DEFAULT 'queued',
    provider_message_id VARCHAR(255),
    error_message TEXT,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    sent_at DATETIME,

    INDEX idx_ticket_emails_ticket_created (ticket_id, created_at),

    CONSTRAINT fk_ticket_emails_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES tickets(id)
        ON DELETE CASCADE
) ENGINE = InnoDB;
