'use strict';
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');
const dataDir = process.env.MYVAULT_DATA_DIR ? path.resolve(process.env.MYVAULT_DATA_DIR) : path.join(rootDir, 'data');

module.exports = {
  rootDir,
  dataDir,
  port: Number(process.env.PORT || 8000),
  appUrl: process.env.MYVAULT_APP_URL || `http://localhost:${Number(process.env.PORT || 8000)}`,
  maxJsonBytes: 2 * 1024 * 1024,
  maxFileBytes: 12 * 1024 * 1024,
  sessionMs: 7 * 24 * 60 * 60 * 1000,
  defaultSettings: { currency: 'INR', theme: 'light', warrantyReminders: [30, 15, 7, 0], emailNotifications: false }
};
