// Lightweight JSON-file database (no external deps).
// Swap this for MongoDB/Postgres in production — see README "Scaling the database".
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function filePath(name) {
  return path.join(DATA_DIR, `${name}.json`);
}

function readTable(name) {
  const fp = filePath(name);
  if (!fs.existsSync(fp)) {
    fs.writeFileSync(fp, '[]');
    return [];
  }
  const raw = fs.readFileSync(fp, 'utf8').trim();
  return raw ? JSON.parse(raw) : [];
}

function writeTable(name, records) {
  const fp = filePath(name);
  const tmp = fp + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2));
  fs.renameSync(tmp, fp); // atomic on POSIX
}

function insert(name, record) {
  const rows = readTable(name);
  rows.push(record);
  writeTable(name, rows);
  return record;
}

function update(name, id, patch) {
  const rows = readTable(name);
  const idx = rows.findIndex(r => r.id === id);
  if (idx === -1) return null;
  rows[idx] = { ...rows[idx], ...patch };
  writeTable(name, rows);
  return rows[idx];
}

function findById(name, id) {
  return readTable(name).find(r => r.id === id) || null;
}

function findOne(name, predicate) {
  return readTable(name).find(predicate) || null;
}

function findAll(name, predicate) {
  const rows = readTable(name);
  return predicate ? rows.filter(predicate) : rows;
}

module.exports = { readTable, writeTable, insert, update, findById, findOne, findAll };
