// Maps a distress assessment to concrete, prioritised intervention recommendations.
function recommendInterventions(assessment) {
  const { riskLevel, crisisFlag, matchedSignals } = assessment;
  const categories = new Set(matchedSignals.map(s => s.term));
  const text = matchedSignals.map(s => s.term).join(' ');
  const recs = [];

  if (crisisFlag) {
    recs.push({ priority: 1, action: 'Immediate crisis counselling call', category: 'counselling' });
    recs.push({ priority: 1, action: 'Escalate to designated medical/psychiatric emergency contact', category: 'medical' });
    recs.push({ priority: 1, action: 'Notify District Protection/Nodal Officer immediately', category: 'protection' });
  }

  if (riskLevel === 'critical' || riskLevel === 'high') {
    recs.push({ priority: 2, action: 'Schedule counselling session within 48 hours', category: 'counselling' });
  } else if (riskLevel === 'moderate') {
    recs.push({ priority: 3, action: 'Schedule routine counselling check-in this week', category: 'counselling' });
  }

  if (/threat|intimidat|stalk|attacked|unsafe/.test(text)) {
    recs.push({ priority: 1, action: 'Review witness protection / relocation support eligibility', category: 'protection' });
  }
  if (/financial|no money|debt|lost job/.test(text)) {
    recs.push({ priority: 2, action: 'Fast-track compensation/financial assistance review', category: 'financial' });
  }
  if (/delay|court|trial/.test(text)) {
    recs.push({ priority: 3, action: 'Legal aid coordination — case status update to victim', category: 'legal' });
  }
  if (/ostracised|ostracized|boycott|isolated|alone/.test(text)) {
    recs.push({ priority: 2, action: 'Community rehabilitation / social reintegration support', category: 'rehabilitation' });
  }
  if (recs.length === 0) {
    recs.push({ priority: 4, action: 'Continue routine periodic monitoring', category: 'monitoring' });
  }

  return recs.sort((a, b) => a.priority - b.priority);
}

module.exports = { recommendInterventions };
