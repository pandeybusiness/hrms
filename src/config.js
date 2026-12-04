'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

if (!process.env.TZ) process.env.TZ = 'Asia/Kolkata';

module.exports = {
  port: parseInt(process.env.PORT || '3000', 10),
  env: process.env.NODE_ENV || 'development',
  appUrl: (process.env.APP_URL || '').replace(/\/+$/, ''),
  sessionSecret: process.env.SESSION_SECRET || 'dev-secret-change-me',
  db: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    database: process.env.DB_NAME || 'hrms',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
  },
  maxUploadMb: 5,
};
