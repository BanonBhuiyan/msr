
'use strict';

const path = require('path');

require('dotenv').config({
    path: path.join(__dirname, '.env')
});

const express = require('express');
const routes = require('./src/route');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

// Serve frontend files
app.use(express.static(path.join(__dirname, 'public')));

// API routes
app.use('/api', routes);

// Default page
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'new-ticket.html'));
});

// Handle unknown routes
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: 'Route not found.'
    });
});

// Start server
app.listen(PORT, () => {
    console.log(`MSR server running at http://localhost:${PORT}`);
});
