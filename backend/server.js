// NHAA Dynamic Mental Health Monitoring & Distress Prediction System — API server.
// Zero external dependencies: runs with plain `node server.js`.
const http = require('http');
const crypto = require('crypto');
const { hashPassword, verifyPassword, sign } = require('./lib/auth');
const { applyCors, logRequest, getAuthUser, rateLimit } = require('./lib/middleware');
const { computeDistressScore, analyseTrend } = require('./lib/scoring');
const { recommendInterventions } = require('./lib/recommend');
const db = require('./lib/db');

const PORT = process.env.PORT || 4000;

function id() {
  return crypto.randomBytes(9).toString('hex');
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
      if (data.length > 1e6) req.destroy(); // 1MB guard
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function requireAuth(req, res) {
  const user = getAuthUser(req);
  if (!user) {
    send(res, 401, { error: 'Unauthorized. Please log in again.' });
    return null;
  }
  return user;
}

function requireRole(req, res, roles) {
  const user = requireAuth(req, res);
  if (!user) return null;
  if (!roles.includes(user.role)) {
    send(res, 403, { error: 'Forbidden — insufficient permissions for this action.' });
    return null;
  }
  return user;
}

function publicUser(u) {
  const { passwordHash, ...safe } = u;
  return safe;
}

// ---- Alert creation helper ----
function maybeCreateAlert(user, checkin, assessment) {
  if (assessment.riskLevel === 'high' || assessment.riskLevel === 'critical') {
    return db.insert('alerts', {
      id: id(),
      userId: user.id,
      checkinId: checkin.id,
      riskLevel: assessment.riskLevel,
      distressScore: assessment.distressScore,
      status: 'open',
      assignedTo: null,
      notes: '',
      createdAt: new Date().toISOString(),
      resolvedAt: null
    });
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  applyCors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  logRequest(req);

  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;

  if (!rateLimit(req, res, { windowMs: 60000, max: 120 })) {
    return send(res, 429, { error: 'Too many requests. Please slow down.' });
  }

  try {
    // ---------- Health check ----------
    if (path === '/api/health' && req.method === 'GET') {
      return send(res, 200, { status: 'ok', service: 'NHAA Distress Monitoring API' });
    }

    // ---------- AUTH ----------
    if (path === '/api/auth/register' && req.method === 'POST') {
      const body = await readBody(req);
      const { name, phone, password, role, district, state, caseType, language } = body;
      if (!name || !phone || !password) {
        return send(res, 400, { error: 'name, phone, and password are required.' });
      }
      if (db.findOne('users', u => u.phone === phone)) {
        return send(res, 409, { error: 'An account with this phone number already exists.' });
      }
      // Only victims/complainants self-register from the public portal.
      // Counsellor/admin accounts are provisioned separately (see README).
      const newUser = {
        id: id(),
        name,
        phone,
        role: 'victim',
        district: district || 'Unspecified',
        state: state || 'Unspecified',
        caseType: caseType || 'Other',
        language: language || 'en',
        passwordHash: hashPassword(password),
        createdAt: new Date().toISOString()
      };
      db.insert('users', newUser);
      const token = sign({ id: newUser.id, role: newUser.role, name: newUser.name });
      return send(res, 201, { token, user: publicUser(newUser) });
    }

    if (path === '/api/auth/login' && req.method === 'POST') {
      const body = await readBody(req);
      const { phone, password } = body;
      const user = db.findOne('users', u => u.phone === phone);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        return send(res, 401, { error: 'Invalid phone number or password.' });
      }
      const token = sign({ id: user.id, role: user.role, name: user.name });
      return send(res, 200, { token, user: publicUser(user) });
    }

    if (path === '/api/me' && req.method === 'GET') {
      const authUser = requireAuth(req, res);
      if (!authUser) return;
      const user = db.findById('users', authUser.id);
      if (!user) return send(res, 404, { error: 'User not found.' });
      return send(res, 200, { user: publicUser(user) });
    }

    // ---------- VICTIM: CHECK-IN ----------
    if (path === '/api/checkin' && req.method === 'POST') {
      const authUser = requireAuth(req, res);
      if (!authUser) return;
      const body = await readBody(req);
      const { text, mood, channel, voiceStressLevel } = body;

      const history = db.findAll('checkins', c => c.userId === authUser.id)
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      const lastCheckin = history[history.length - 1];
      let missedCheckins = 0;
      if (lastCheckin) {
        const days = (Date.now() - new Date(lastCheckin.createdAt)) / 86400000;
        missedCheckins = days > 14 ? Math.floor(days / 7) - 1 : 0;
      }

      const assessment = computeDistressScore({ text, mood, missedCheckins, voiceStressLevel });
      const recommendations = recommendInterventions(assessment);

      const checkin = db.insert('checkins', {
        id: id(),
        userId: authUser.id,
        channel: channel || 'web_portal',
        text: text || '',
        mood: mood || null,
        distressScore: assessment.distressScore,
        riskLevel: assessment.riskLevel,
        breakdown: assessment.breakdown,
        matchedSignals: assessment.matchedSignals,
        explanation: assessment.explanation,
        recommendations,
        createdAt: new Date().toISOString()
      });

      const alert = maybeCreateAlert(authUser, checkin, assessment);

      return send(res, 201, { checkin, alertTriggered: !!alert, recommendations });
    }

    if (path === '/api/checkin/history' && req.method === 'GET') {
      const authUser = requireAuth(req, res);
      if (!authUser) return;
      const history = db.findAll('checkins', c => c.userId === authUser.id)
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      const trend = analyseTrend(history);
      return send(res, 200, { history, trend });
    }

    // ---------- ADMIN / COUNSELLOR: DASHBOARD ----------
    if (path === '/api/admin/dashboard' && req.method === 'GET') {
      const authUser = requireRole(req, res, ['admin', 'counsellor']);
      if (!authUser) return;

      const victims = db.findAll('users', u => u.role === 'victim');
      const checkins = db.readTable('checkins');
      const alerts = db.readTable('alerts');

      const latestByUser = {};
      checkins.forEach(c => {
        if (!latestByUser[c.userId] || new Date(c.createdAt) > new Date(latestByUser[c.userId].createdAt)) {
          latestByUser[c.userId] = c;
        }
      });
      const riskDistribution = { low: 0, moderate: 0, high: 0, critical: 0, unassessed: 0 };
      victims.forEach(v => {
        const latest = latestByUser[v.id];
        riskDistribution[latest ? latest.riskLevel : 'unassessed']++;
      });

      const districtMap = {};
      victims.forEach(v => {
        const latest = latestByUser[v.id];
        if (!districtMap[v.district]) districtMap[v.district] = { total: 0, highRisk: 0 };
        districtMap[v.district].total++;
        if (latest && (latest.riskLevel === 'high' || latest.riskLevel === 'critical')) {
          districtMap[v.district].highRisk++;
        }
      });

      return send(res, 200, {
        totals: {
          totalVictims: victims.length,
          totalCheckins: checkins.length,
          openAlerts: alerts.filter(a => a.status === 'open').length,
          criticalCases: riskDistribution.critical
        },
        riskDistribution,
        districtBreakdown: Object.entries(districtMap).map(([district, stats]) => ({ district, ...stats }))
      });
    }

    if (path === '/api/admin/cases' && req.method === 'GET') {
      const authUser = requireRole(req, res, ['admin', 'counsellor']);
      if (!authUser) return;

      const victims = db.findAll('users', u => u.role === 'victim');
      const checkins = db.readTable('checkins');

      const cases = victims.map(v => {
        const own = checkins.filter(c => c.userId === v.id).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        const latest = own[0] || null;
        const trend = analyseTrend([...own].reverse());
        return {
          id: v.id,
          name: v.name,
          district: v.district,
          state: v.state,
          caseType: v.caseType,
          latestScore: latest ? latest.distressScore : null,
          riskLevel: latest ? latest.riskLevel : 'unassessed',
          lastCheckinAt: latest ? latest.createdAt : null,
          trend: trend.trend,
          escalating: trend.escalating
        };
      });

      const riskFilter = url.searchParams.get('risk');
      const districtFilter = url.searchParams.get('district');
      const filtered = cases
        .filter(c => !riskFilter || c.riskLevel === riskFilter)
        .filter(c => !districtFilter || c.district === districtFilter)
        .sort((a, b) => (b.latestScore || 0) - (a.latestScore || 0));

      return send(res, 200, { cases: filtered });
    }

    const caseDetailMatch = path.match(/^\/api\/admin\/cases\/([a-zA-Z0-9]+)$/);
    if (caseDetailMatch && req.method === 'GET') {
      const authUser = requireRole(req, res, ['admin', 'counsellor']);
      if (!authUser) return;
      const victim = db.findById('users', caseDetailMatch[1]);
      if (!victim || victim.role !== 'victim') return send(res, 404, { error: 'Case not found.' });
      const history = db.findAll('checkins', c => c.userId === victim.id)
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      const trend = analyseTrend(history);
      const alerts = db.findAll('alerts', a => a.userId === victim.id)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return send(res, 200, { victim: publicUser(victim), history, trend, alerts });
    }

    // ---------- ADMIN / COUNSELLOR: ALERTS ----------
    if (path === '/api/admin/alerts' && req.method === 'GET') {
      const authUser = requireRole(req, res, ['admin', 'counsellor']);
      if (!authUser) return;
      const statusFilter = url.searchParams.get('status');
      let alerts = db.readTable('alerts').sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      if (statusFilter) alerts = alerts.filter(a => a.status === statusFilter);
      const users = db.readTable('users');
      alerts = alerts.map(a => ({ ...a, victimName: (users.find(u => u.id === a.userId) || {}).name || 'Unknown' }));
      return send(res, 200, { alerts });
    }

    const alertUpdateMatch = path.match(/^\/api\/admin\/alerts\/([a-zA-Z0-9]+)$/);
    if (alertUpdateMatch && req.method === 'PUT') {
      const authUser = requireRole(req, res, ['admin', 'counsellor']);
      if (!authUser) return;
      const body = await readBody(req);
      const patch = {};
      if (body.status) patch.status = body.status;
      if (body.notes !== undefined) patch.notes = body.notes;
      if (body.assignedTo !== undefined) patch.assignedTo = body.assignedTo;
      if (body.status === 'resolved') patch.resolvedAt = new Date().toISOString();
      const updated = db.update('alerts', alertUpdateMatch[1], patch);
      if (!updated) return send(res, 404, { error: 'Alert not found.' });
      return send(res, 200, { alert: updated });
    }

    // ---------- ADMIN: PROVISION COUNSELLOR/ADMIN ACCOUNTS ----------
    if (path === '/api/admin/staff' && req.method === 'POST') {
      const authUser = requireRole(req, res, ['admin']);
      if (!authUser) return;
      const body = await readBody(req);
      const { name, phone, password, role } = body;
      if (!name || !phone || !password || !['admin', 'counsellor'].includes(role)) {
        return send(res, 400, { error: 'name, phone, password and a valid role (admin|counsellor) are required.' });
      }
      if (db.findOne('users', u => u.phone === phone)) {
        return send(res, 409, { error: 'An account with this phone number already exists.' });
      }
      const staff = {
        id: id(), name, phone, role, district: 'HQ', state: 'HQ', caseType: 'N/A',
        passwordHash: hashPassword(password), createdAt: new Date().toISOString()
      };
      db.insert('users', staff);
      return send(res, 201, { user: publicUser(staff) });
    }

    // ---------- 404 ----------
    return send(res, 404, { error: 'Not found.' });
  } catch (err) {
    console.error(err);
    return send(res, 500, { error: 'Internal server error.', detail: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`NHAA Distress Monitoring API listening on http://localhost:${PORT}`);
});
