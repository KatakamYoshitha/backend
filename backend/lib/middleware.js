const { verify } = require('./auth');

// CORS middleware — allows the separately-hosted frontend (Netlify/Vercel/GitHub Pages)
// to call this API. Restrict ALLOWED_ORIGIN in production via env var.
function applyCors(req, res) {
  const origin = process.env.ALLOWED_ORIGIN || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

// Basic request logger (audit trail — important for a govt system).
function logRequest(req) {
  const time = new Date().toISOString();
  console.log(`[${time}] ${req.method} ${req.url}`);
}

// Extract & verify bearer token → attaches req.user, or returns null.
function getAuthUser(req) {
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return null;
  const payload = verify(token);
  return payload; // { id, role, name, exp }
}

// Simple in-memory rate limiter per IP (protects public endpoints like login/checkin).
const buckets = new Map();
function rateLimit(req, res, { windowMs = 60000, max = 60 } = {}) {
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const bucket = buckets.get(ip) || { count: 0, resetAt: now + windowMs };
  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + windowMs;
  }
  bucket.count += 1;
  buckets.set(ip, bucket);
  return bucket.count <= max;
}

module.exports = { applyCors, logRequest, getAuthUser, rateLimit };
