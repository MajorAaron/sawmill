// Sawmill — Snore Risk Analyzer
// Rule-based scoring (STOP-BANG + Epworth subset). Only the explanation text uses Gemini.

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const TURSO_DB_URL = process.env.TURSO_DB_URL;
const TURSO_DB_TOKEN = process.env.TURSO_DB_TOKEN;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  let payload;
  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return { statusCode: 400, body: 'Invalid JSON' };
  }

  const sb = payload.stop_bang || {};
  const ep = payload.epworth || {};
  const partnerText = (payload.partner_text || '').slice(0, 800);

  // STOP-BANG: sum of 8 yes/no items
  const sbKeys = ['snoring','tired','observed','pressure','bmi','age','neck','gender'];
  const stopBangScore = sbKeys.reduce((acc, k) => acc + (Number(sb[k]) === 1 ? 1 : 0), 0);

  // Epworth subset (5 items, 0-3 each, max 15)
  const epKeys = ['reading','tv','public','car','driving'];
  const epworthScore = epKeys.reduce((acc, k) => acc + Math.max(0, Math.min(3, Number(ep[k] || 0))), 0);

  // STOP-BANG interpretation
  let sbBand, sbNote;
  if (stopBangScore >= 5) { sbBand = 'high'; sbNote = 'High likelihood of moderate-to-severe OSA.'; }
  else if (stopBangScore >= 3) { sbBand = 'intermediate'; sbNote = 'Intermediate risk — further testing often recommended.'; }
  else { sbBand = 'low'; sbNote = 'Low likelihood by STOP-BANG.'; }

  // Add high-risk override per AASM: 2+ STOP items AND (gender=male OR BMI>35 OR neck large)
  const stopCount = ['snoring','tired','observed','pressure'].reduce((a,k) => a + (Number(sb[k]) === 1 ? 1 : 0), 0);
  const sbHighRiskOverride =
    stopCount >= 2 &&
    (Number(sb.gender) === 1 || Number(sb.bmi) === 1 || Number(sb.neck) === 1);
  if (sbHighRiskOverride && sbBand === 'intermediate') {
    sbBand = 'high';
    sbNote = 'High risk (STOP-BANG override: 2+ symptom items plus a high-risk modifier).';
  }

  // Epworth interpretation
  let epBand, epNote;
  if (epworthScore >= 11) { epBand = 'severe'; epNote = 'Excessive daytime sleepiness.'; }
  else if (epworthScore >= 7) { epBand = 'high'; epNote = 'Moderate daytime sleepiness.'; }
  else if (epworthScore >= 4) { epBand = 'mild'; epNote = 'Mild daytime sleepiness.'; }
  else { epBand = 'normal'; epNote = 'Normal daytime alertness.'; }

  // Combined risk score 0-100 (rule-based, NOT AI)
  // Weights: STOP-BANG 70%, Epworth 30%.
  const sbPct = (stopBangScore / 8) * 100;
  const epPct = (epworthScore / 15) * 100;
  let riskScore = Math.round(sbPct * 0.7 + epPct * 0.3);

  // Witnessed apnea ('observed' yes) is the strongest single predictor — boost +10 capped 100
  if (Number(sb.observed) === 1) riskScore = Math.min(100, riskScore + 10);

  // Risk level
  let riskLevel;
  if (riskScore >= 70) riskLevel = 'Severe';
  else if (riskScore >= 50) riskLevel = 'High';
  else if (riskScore >= 30) riskLevel = 'Moderate';
  else riskLevel = 'Low';

  // Recommendation (rule-based, deterministic)
  const recommendation = buildRecommendation(riskLevel, sb, ep);

  // Gemini explanation (only generates text; never affects the score)
  let explanation;
  try {
    explanation = await geminiExplain({
      stopBangScore, epworthScore, riskScore, riskLevel,
      sb, ep, partnerText, sbNote, epNote
    });
  } catch (e) {
    explanation = fallbackExplanation(riskLevel, stopBangScore, epworthScore, sb);
  }

  // Persist (best-effort)
  const sessionId = 'sm_' + Math.random().toString(36).slice(2, 12);
  try {
    await tursoExec(
      'INSERT INTO sawmill_assessments (session_id, stop_bang_score, epworth_score, risk_score, risk_level, recommendation, partner_observations) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        { type: 'text', value: sessionId },
        { type: 'integer', value: String(stopBangScore) },
        { type: 'integer', value: String(epworthScore) },
        { type: 'integer', value: String(riskScore) },
        { type: 'text', value: riskLevel },
        { type: 'text', value: recommendation },
        { type: 'text', value: partnerText || '' }
      ]
    );
  } catch (e) {
    // Logging-only failure; do not block the user response
    console.error('Turso write failed:', e.message);
  }

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session_id: sessionId,
      stop_bang_score: stopBangScore,
      stop_bang_band: sbBand,
      stop_bang_note: sbNote,
      epworth_score: epworthScore,
      epworth_band: epBand,
      epworth_note: epNote,
      risk_score: riskScore,
      risk_level: riskLevel,
      explanation,
      recommendation
    })
  };
};

function buildRecommendation(level, sb, ep) {
  const observed = Number(sb.observed) === 1;
  const drivingSleepy = Number(ep.driving || 0) >= 2;

  if (level === 'Severe' || (observed && level === 'High')) {
    return 'Your screener suggests a high likelihood of obstructive sleep apnea. The single most important step right now is to book an appointment with your primary care physician or a sleep specialist and request an evaluation — at-home sleep tests are widely covered by insurance and run $189–$300 out-of-pocket. ' +
      (drivingSleepy ? 'Because you marked drowsy driving, please avoid long highway drives until you are evaluated. ' : '') +
      'Bring this summary and the Sawmill 7-day partner journal to your visit.';
  }
  if (level === 'High') {
    return 'Your screener is in the high-risk range. We recommend you (1) print the Sawmill 7-day partner journal and log a full week of nighttime observations, then (2) book a non-urgent visit with your primary care physician. Sleep apnea is treatable and the diagnostic test is short. Share this summary at your visit.';
  }
  if (level === 'Moderate') {
    return 'Your screener is in the moderate-risk range. We recommend the 7-day Sawmill partner journal first — a week of objective data dramatically sharpens the picture. If the journal confirms witnessed pauses, loud snoring, or daytime sleepiness, bring it to your next physical and ask about a sleep study. If symptoms settle, re-take this screener in 30 days.';
  }
  return 'Your screener is in the low-risk range. Habitual snoring without other red flags is usually benign, but worth tracking. We suggest the Sawmill 7-day partner journal to confirm there are no witnessed breathing pauses. Re-take this screener in 90 days, or sooner if anything changes.';
}

function fallbackExplanation(level, sbScore, epScore, sb) {
  const lines = [
    `Your STOP-BANG score is ${sbScore}/8 and your Epworth (5-item subset) is ${epScore}/15, giving a combined ${level.toLowerCase()}-risk reading.`
  ];
  if (Number(sb.observed) === 1) lines.push('The strongest single signal is that someone has witnessed you pause breathing, gasp, or choke during sleep — this is the most clinically meaningful item on the questionnaire.');
  if (Number(sb.snoring) === 1) lines.push('Loud habitual snoring is present.');
  if (Number(sb.tired) === 1) lines.push('Daytime tiredness is reported.');
  lines.push('Sawmill is a screener built on validated questionnaires; it is not a diagnosis. The next step on the right is the one we recommend most based on this combination.');
  return lines.join('\n\n');
}

async function geminiExplain(ctx) {
  if (!GEMINI_API_KEY) throw new Error('no_key');
  const prompt = `You are a careful, plain-spoken sleep-health educator writing for someone who just took the Sawmill snore-risk screener. Your job is to explain — NOT to diagnose, NOT to repeat the score number, and NEVER to give specific medical instructions beyond "see a sleep specialist".

Tone: warm, calm, parent-friendly. 2 short paragraphs, ~110-150 words total. No bullet points, no markdown, no headings, no quotes. End with a sentence that reinforces "this is a screener, not a diagnosis".

Inputs:
- Risk level: ${ctx.riskLevel}
- STOP-BANG: ${ctx.stopBangScore}/8 (${ctx.sbNote})
- Epworth (5 items): ${ctx.epworthScore}/15 (${ctx.epNote})
- Witnessed pause in breathing reported: ${Number(ctx.sb.observed) === 1 ? 'YES' : 'no'}
- Loud snoring reported: ${Number(ctx.sb.snoring) === 1 ? 'YES' : 'no'}
- Daytime tiredness reported: ${Number(ctx.sb.tired) === 1 ? 'YES' : 'no'}
- High blood pressure reported: ${Number(ctx.sb.pressure) === 1 ? 'YES' : 'no'}
- Partner observations text: "${ctx.partnerText || '(none provided)'}"

Write the 2 short paragraphs now. Do not include the words "STOP-BANG" or "Epworth" — translate them into plain language. Do not start with "Based on" or "Your".`;

  const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${GEMINI_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.5, maxOutputTokens: 400 }
    })
  });
  if (!resp.ok) throw new Error('gemini ' + resp.status);
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  if (!text.trim()) throw new Error('empty');
  return text.trim();
}

async function tursoExec(sql, args) {
  if (!TURSO_DB_URL || !TURSO_DB_TOKEN) throw new Error('no_turso');
  const url = TURSO_DB_URL.replace(/^libsql:/, 'https:');
  const resp = await fetch(`${url}/v2/pipeline`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${TURSO_DB_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      requests: [
        { type: 'execute', stmt: { sql, args } },
        { type: 'close' }
      ]
    })
  });
  if (!resp.ok) throw new Error('turso ' + resp.status);
  return resp.json();
}
