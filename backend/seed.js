// Run with: node seed.js
// Creates demo accounts so you can log in immediately.
const crypto = require('crypto');
const { hashPassword } = require('./lib/auth');
const { computeDistressScore } = require('./lib/scoring');
const { recommendInterventions } = require('./lib/recommend');
const db = require('./lib/db');

function id() { return crypto.randomBytes(9).toString('hex'); }

function ensureUser({ name, phone, password, role, district, state, caseType }) {
  let u = db.findOne('users', x => x.phone === phone);
  if (u) return u;
  u = {
    id: id(), name, phone, role, district, state, caseType,
    passwordHash: hashPassword(password), createdAt: new Date().toISOString()
  };
  db.insert('users', u);
  return u;
}

const admin = ensureUser({ name: 'District Administrator', phone: '9000000001', password: 'admin123', role: 'admin', district: 'HQ', state: 'HQ', caseType: 'N/A' });
const counsellor = ensureUser({ name: 'Dr. Meera Counsellor', phone: '9000000002', password: 'counsellor123', role: 'counsellor', district: 'HQ', state: 'HQ', caseType: 'N/A' });

const victims = [
  { name: 'Victim A (Demo)', phone: '9000000010', password: 'victim123', role: 'victim', district: 'Krishna', state: 'Andhra Pradesh', caseType: 'Atrocity - Assault' },
  { name: 'Victim B (Demo)', phone: '9000000011', password: 'victim123', role: 'victim', district: 'Guntur', state: 'Andhra Pradesh', caseType: 'Witness Intimidation' },
  { name: 'Victim C (Demo)', phone: '9000000012', password: 'victim123', role: 'victim', district: 'Vijayawada', state: 'Andhra Pradesh', caseType: 'Caste-based violence' }
];

const sampleTexts = [
  { text: 'I feel okay today, a bit tired but stable.', mood: 3 },
  { text: 'I am very worried about the court delay and financial pressure.', mood: 2 },
  { text: 'I have been threatened again, I feel unsafe and scared.', mood: 1 },
  { text: 'Feeling supported after the counselling session, a little hopeful.', mood: 4 },
  { text: 'I cant sleep, I keep having nightmares and feel isolated.', mood: 1 }
];

victims.forEach((v, vi) => {
  const user = ensureUser(v);
  const existing = db.findAll('checkins', c => c.userId === user.id);
  if (existing.length > 0) return; // already seeded
  sampleTexts.forEach((s, i) => {
    const assessment = computeDistressScore({ text: s.text, mood: s.mood, missedCheckins: 0, voiceStressLevel: vi === 1 ? 50 : 20 });
    const recommendations = recommendInterventions(assessment);
    const createdAt = new Date(Date.now() - (sampleTexts.length - i) * 3 * 86400000).toISOString();
    const checkin = db.insert('checkins', {
      id: id(), userId: user.id, channel: 'web_portal', text: s.text, mood: s.mood,
      distressScore: assessment.distressScore, riskLevel: assessment.riskLevel,
      breakdown: assessment.breakdown, matchedSignals: assessment.matchedSignals,
      explanation: assessment.explanation, recommendations, createdAt
    });
    if (assessment.riskLevel === 'high' || assessment.riskLevel === 'critical') {
      db.insert('alerts', {
        id: id(), userId: user.id, checkinId: checkin.id, riskLevel: assessment.riskLevel,
        distressScore: assessment.distressScore, status: 'open', assignedTo: null, notes: '',
        createdAt, resolvedAt: null
      });
    }
  });
});

console.log('Seed complete.');
console.log('Admin login       -> phone: 9000000001  password: admin123');
console.log('Counsellor login  -> phone: 9000000002  password: counsellor123');
console.log('Victim demo login -> phone: 9000000010  password: victim123 (also .11, .12)');
