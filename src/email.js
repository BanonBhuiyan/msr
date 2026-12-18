'use strict';

const https = require('https');

/*
 * Send a transactional email through Resend.
 * The API key and sender address are read from the local .env file.
 */
function sendEmail({ to, subject, text }) {
    return new Promise((resolve, reject) => {
        const apiKey = process.env.RESEND_API_KEY;
        const from = process.env.EMAIL_FROM || 'onboarding@resend.dev';

        if (!apiKey) {
            return reject(new Error('RESEND_API_KEY is not configured.'));
        }

        const payload = JSON.stringify({ from, to, subject, text });

        const request = https.request({
            hostname: 'api.resend.com',
            path: '/emails',
            method: 'POST',
            headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload)
            }
        }, response => {
            let responseBody = '';

            response.setEncoding('utf8');
            response.on('data', chunk => {
                responseBody += chunk;
            });

            response.on('end', () => {
                let result;

                try {
                    result = responseBody ? JSON.parse(responseBody) : {};
                } catch {
                    return reject(new Error('Resend returned an invalid response.'));
                }

                if (response.statusCode < 200 || response.statusCode >= 300) {
                    return reject(new Error(
                        result.message ||
                        result.name ||
                        `Resend request failed with HTTP ${response.statusCode}.`
                    ));
                }

                if (!result.id) {
                    return reject(new Error('Resend did not return an email ID.'));
                }

                resolve({ id: result.id });
            });
        });

        request.on('error', reject);
        request.write(payload);
        request.end();
    });
}

module.exports = { sendEmail };
