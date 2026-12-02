'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function createJsonStore(config) {
  const accountsFile = path.join(config.dataDir, 'accounts.json');
  const sessionsFile = path.join(config.dataDir, 'sessions.json');
  function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }
  function readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') console.error(`Could not read ${path.basename(file)}:`, error.message); return fallback; }
  }
  function writeJson(file, data) {
    ensureDir(path.dirname(file));
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temp, file);
  }
  function accounts() { return readJson(accountsFile, []); }
  function saveAccounts(users) { writeJson(accountsFile, users); }
  function sessions() { return readJson(sessionsFile, []); }
  function saveSessions(items) { writeJson(sessionsFile, items); }
  function userDir(userId) { return path.join(config.dataDir, 'users', userId); }
  function vaultPath(userId) { return path.join(userDir(userId), 'vault.json'); }
  function readVault(userId) {
    const current = vaultPath(userId);
    if (fs.existsSync(current)) return readJson(current, emptyVault());
    const legacy = path.join(userDir(userId), 'myvault.json');
    if (fs.existsSync(legacy)) {
      const old = readJson(legacy, emptyVault());
      writeVault(userId, old);
      return old;
    }
    return emptyVault();
  }
  function emptyVault() { return { initialized: false, products: [], documents: [], emi: [], insurance: [], maintenance: [], notifications: [], activity: [], reminders: [30, 15, 7, 0] }; }
  function writeVault(userId, input) {
    const scopedRecords=key=>Array.isArray(input[key])?input[key].map(item=>({...item,ownerId:userId,workspaceId:userId})):[];
    const state = {
      initialized: true,
      products: scopedRecords('products'),
      documents: scopedRecords('documents'),
      emi: scopedRecords('emi'),
      insurance: scopedRecords('insurance'),
      maintenance: scopedRecords('maintenance'),
      notifications: scopedRecords('notifications'),
      activity: Array.isArray(input.activity) ? input.activity : [],
      reminders: Array.isArray(input.reminders) ? [...new Set(input.reminders.map(Number).filter(n => [30, 15, 7, 0].includes(n)))].sort((a,b)=>b-a) : [30,15,7,0],
      updatedAt: new Date().toISOString()
    };
    writeJson(vaultPath(userId), state);
    return state;
  }
  function filePath(userId, key) { return path.join(userDir(userId), 'files', `${key}.bin`); }
  function fileMetaPath(userId, key) { return path.join(userDir(userId), 'files', `${key}.json`); }
  function writeFile(userId, key, bytes, metadata) {
    const file = filePath(userId, key); ensureDir(path.dirname(file));
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temp, bytes, { mode: 0o600 }); fs.renameSync(temp, file);
    writeJson(fileMetaPath(userId, key), metadata);
    return metadata;
  }
  function readFile(userId, key) {
    const file = filePath(userId, key);
    if (!fs.existsSync(file)) return null;
    return { bytes: fs.readFileSync(file), metadata: readJson(fileMetaPath(userId, key), {}) };
  }
  function deleteFile(userId, key) {
    for (const file of [filePath(userId, key), fileMetaPath(userId, key)]) {
      try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  return { accounts, saveAccounts, sessions, saveSessions, readVault, writeVault, writeFile, readFile, deleteFile };
}

module.exports = { createJsonStore };
