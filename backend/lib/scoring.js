// Explainable Distress Scoring Engine
// -----------------------------------
// This is a transparent, rule-based Sentiment/Emotion AI model (0-100 distress score).
// It is intentionally rule-based (not a black-box ML model) so every score is
// fully explainable — a hard requirement in the problem statement (Explainable AI).
// In production, this module's `analyseText()` function is the seam where a real
// NLP/Emotion-AI microservice (e.g. a fine-tuned transformer, IndicBERT for
// multilingual support, or a cloud NLP API) can be swapped in without touching
// the rest of the system — see README "Plugging in a real ML model".

const CRISIS_TERMS = [
  'suicide', 'kill myself', 'end my life', 'want to die', 'no reason to live',
  'self harm', 'hurt myself', 'cant go on', "can't go on", 'give up on life'
];

const HIGH_DISTRESS_TERMS = [
  'threatened', 'threat', 'scared', 'afraid', 'terrified', 'unsafe', 'panic',
  'hopeless', 'worthless', 'alone', 'isolated', 'crying', 'cant sleep',
  "can't sleep", 'nightmares', 'flashback', 'humiliated', 'ashamed', 'ostracised',
  'ostracized', 'boycott', 'intimidat', 'harass', 'stalk', 'attacked', 'unsafe'
];

const MODERATE_DISTRESS_TERMS = [
  'worried', 'anxious', 'stressed', 'sad', 'tired', 'frustrated', 'delay',
  'no money', 'financial', 'debt', 'lost job', 'pressure', 'confused', 'angry'
];

const POSITIVE_TERMS = [
  'better', 'hopeful', 'supported', 'safe', 'improving', 'calm', 'relieved',
  'grateful', 'thankful', 'stable', 'okay', 'fine', 'good progress'
];

function normalise(text) {
  return (text || '').toLowerCase().replace(/[^a-z0-9\s']/g, ' ');
}

function countMatches(text, terms) {
  const found = [];
  for (const term of terms) {
    if (text.includes(term)) found.push(term);
  }
  return found;
}

// Analyse free-text check-in (chatbot / IVRS transcript / SMS) → returns
// { textScore (0-100), matchedSignals: [{term, category}], sentiment }
function analyseText(rawText) {
  const text = normalise(rawText);
  const crisis = countMatches(text, CRISIS_TERMS);
  const high = countMatches(text, HIGH_DISTRESS_TERMS);
  const moderate = countMatches(text, MODERATE_DISTRESS_TERMS);
  const positive = countMatches(text, POSITIVE_TERMS);

  let score = 20; // neutral baseline
  score += crisis.length * 40;
  score += high.length * 15;
  score += moderate.length * 7;
  score -= positive.length * 10;
  score = Math.max(0, Math.min(100, score));

  const matchedSignals = [
    ...crisis.map(term => ({ term, category: 'crisis' })),
    ...high.map(term => ({ term, category: 'high_distress' })),
    ...moderate.map(term => ({ term, category: 'moderate_distress' })),
    ...positive.map(term => ({ term, category: 'positive' }))
  ];

  let sentiment = 'neutral';
  if (crisis.length > 0) sentiment = 'crisis';
  else if (score >= 60) sentiment = 'negative';
  else if (score <= 25) sentiment = 'positive';

  return { textScore: score, matchedSignals, sentiment, crisisFlag: crisis.length > 0 };
}

// Self-reported mood scale (1 = very distressed, 5 = very well) → 0-100 scale (inverted)
function moodToScore(mood) {
  const m = Math.max(1, Math.min(5, Number(mood) || 3));
  return Math.round(((5 - m) / 4) * 100);
}

// Behavioural / engagement signal: missed check-ins raise concern (disengagement
// can itself indicate distress, avoidance, or inability to participate safely).
function engagementPenalty(missedCheckins) {
  const missed = Math.max(0, Number(missedCheckins) || 0);
  return Math.min(30, missed * 10);
}

// Combine all signals into one Dynamic Distress Score with a documented, explainable formula.
function computeDistressScore({ text, mood, missedCheckins = 0, voiceStressLevel = 0 }) {
  const textAnalysis = analyseText(text);
  const moodScore = moodToScore(mood);
  const engagement = engagementPenalty(missedCheckins);
  // voiceStressLevel: placeholder 0-100 input from a voice-stress-analytics module
  const voice = Math.max(0, Math.min(100, Number(voiceStressLevel) || 0));

  // Weighted combination — weights are deliberately explicit/auditable.
  const weights = { text: 0.4, mood: 0.3, engagement: 0.15, voice: 0.15 };
  let combined =
    textAnalysis.textScore * weights.text +
    moodScore * weights.mood +
    engagement * weights.engagement +
    voice * weights.voice;

  combined = Math.round(Math.max(0, Math.min(100, combined)));

  let riskLevel = 'low';
  if (textAnalysis.crisisFlag || combined >= 75) riskLevel = 'critical';
  else if (combined >= 55) riskLevel = 'high';
  else if (combined >= 35) riskLevel = 'moderate';

  return {
    distressScore: combined,
    riskLevel,
    breakdown: {
      textScore: textAnalysis.textScore,
      moodScore,
      engagementPenalty: engagement,
      voiceStressLevel: voice,
      weights
    },
    matchedSignals: textAnalysis.matchedSignals,
    crisisFlag: textAnalysis.crisisFlag,
    explanation: buildExplanation(textAnalysis, moodScore, engagement, voice, combined, riskLevel)
  };
}

function buildExplanation(textAnalysis, moodScore, engagement, voice, combined, riskLevel) {
  const reasons = [];
  if (textAnalysis.crisisFlag) reasons.push('Crisis-indicator language detected in check-in text.');
  if (textAnalysis.matchedSignals.some(s => s.category === 'high_distress')) {
    reasons.push('High-distress terms found (e.g. fear, threats, isolation).');
  }
  if (moodScore >= 60) reasons.push('Self-reported mood indicates low wellbeing.');
  if (engagement > 0) reasons.push('Missed scheduled check-ins (disengagement signal).');
  if (voice >= 60) reasons.push('Elevated voice-stress reading.');
  if (reasons.length === 0) reasons.push('No significant distress signals detected in this check-in.');
  return { riskLevel, combinedScore: combined, reasons };
}

// Longitudinal trend analysis: given a time-ordered array of past scores, detect escalation.
function analyseTrend(history) {
  if (!history || history.length < 2) {
    return { trend: 'insufficient_data', slope: 0, escalating: false };
  }
  const scores = history.map(h => h.distressScore);
  const n = scores.length;
  const xMean = (n - 1) / 2;
  const yMean = scores.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  scores.forEach((y, x) => {
    num += (x - xMean) * (y - yMean);
    den += (x - xMean) ** 2;
  });
  const slope = den === 0 ? 0 : num / den;
  const recentAvg = scores.slice(-3).reduce((a, b) => a + b, 0) / Math.min(3, n);
  const escalating = slope > 2 || recentAvg >= 65;
  let trend = 'stable';
  if (slope > 2) trend = 'worsening';
  else if (slope < -2) trend = 'improving';
  return { trend, slope: Math.round(slope * 100) / 100, escalating, recentAvg: Math.round(recentAvg) };
}

module.exports = { computeDistressScore, analyseTrend, analyseText };
