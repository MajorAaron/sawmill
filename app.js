// Sawmill — Snore Risk Analyzer client logic

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

const form = document.getElementById('quiz');
const result = document.getElementById('result');
const submitBtn = document.getElementById('submitBtn');
const restartBtn = document.getElementById('restartBtn');
const charCount = document.getElementById('charCount');

// Char counter
const ta = form.querySelector('textarea[name="partner_text"]');
ta.addEventListener('input', () => { charCount.textContent = ta.value.length; });

// Session id (for save flow)
let lastSessionId = null;
let lastSummary = null;

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = new FormData(form);
  const payload = {
    stop_bang: {
      snoring: +data.get('snoring'),
      tired: +data.get('tired'),
      observed: +data.get('observed'),
      pressure: +data.get('pressure'),
      bmi: +data.get('bmi'),
      age: +data.get('age'),
      neck: +data.get('neck'),
      gender: +data.get('gender')
    },
    epworth: {
      reading: +data.get('ep_reading'),
      tv: +data.get('ep_tv'),
      public: +data.get('ep_public'),
      car: +data.get('ep_car'),
      driving: +data.get('ep_driving')
    },
    partner_text: (data.get('partner_text') || '').trim().slice(0, 800)
  };

  submitBtn.disabled = true;
  submitBtn.querySelector('.cta-label').textContent = 'Scoring…';

  try {
    const resp = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!resp.ok) throw new Error('analyze ' + resp.status);
    const out = await resp.json();
    renderResult(out, payload);
    lastSessionId = out.session_id;
    lastSummary = out;
    if (window.posthog) posthog.capture('sawmill_analysis_complete', { risk_level: out.risk_level, risk_score: out.risk_score });
  } catch (err) {
    alert('Sorry — the analyzer hit a snag. Please try again in a moment.');
    console.error(err);
  } finally {
    submitBtn.disabled = false;
    submitBtn.querySelector('.cta-label').textContent = 'Score my snoring';
  }
});

function renderResult(out, payload) {
  // Score number
  $('#scoreNum').textContent = out.risk_score;
  $('#scoreFill').style.width = Math.min(100, out.risk_score) + '%';

  // Level styling
  const level = out.risk_level.toLowerCase();
  const fill = $('#scoreFill');
  const levelEl = $('#scoreLevel');
  fill.classList.remove('fill-low','fill-moderate','fill-high','fill-severe');
  levelEl.classList.remove('level-low','level-moderate','level-high','level-severe');
  fill.classList.add('fill-' + level);
  levelEl.classList.add('level-' + level);
  levelEl.textContent = out.risk_level + ' risk';

  // Components
  $('#sbScore').textContent = out.stop_bang_score;
  $('#sbNote').textContent = out.stop_bang_note;
  $('#epScore').textContent = out.epworth_score;
  $('#epNote').textContent = out.epworth_note;

  // Explanation + action
  $('#explainText').innerHTML = paragraphs(out.explanation);
  $('#actionText').innerHTML = paragraphs(out.recommendation);

  // Show result and scroll
  result.classList.remove('hidden');
  result.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function paragraphs(text) {
  return (text || '').split('\n\n').map(p => `<p>${escapeHtml(p)}</p>`).join('');
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

restartBtn.addEventListener('click', () => {
  form.reset();
  result.classList.add('hidden');
  charCount.textContent = '0';
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

// Save form
const saveForm = document.getElementById('saveForm');
saveForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = saveForm.querySelector('input[name="email"]').value.trim();
  if (!email) return;
  const msg = document.getElementById('saveMsg');
  msg.classList.remove('error');
  msg.textContent = 'Saving…';
  try {
    const resp = await fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, session_id: lastSessionId, source: 'tool_save_result' })
    });
    if (!resp.ok) throw new Error('subscribe ' + resp.status);
    msg.textContent = 'Saved — check your inbox for the result + printable journal.';
    if (window.posthog) posthog.capture('sawmill_email_saved', { source: 'tool' });
  } catch (err) {
    msg.classList.add('error');
    msg.textContent = 'Could not save. Try again?';
  }
});

// Copy doctor-ready summary
document.getElementById('copyBtn').addEventListener('click', () => {
  if (!lastSummary) return;
  const txt = [
    'SAWMILL — Snore risk summary',
    'Date: ' + new Date().toLocaleDateString(),
    '',
    'Risk score: ' + lastSummary.risk_score + '/100 (' + lastSummary.risk_level + ')',
    'STOP-BANG: ' + lastSummary.stop_bang_score + '/8 — ' + lastSummary.stop_bang_note,
    'Epworth (5 items): ' + lastSummary.epworth_score + '/15 — ' + lastSummary.epworth_note,
    '',
    'Summary:',
    lastSummary.explanation,
    '',
    'Recommended next step:',
    lastSummary.recommendation,
    '',
    'This is a screener, not a diagnosis. Source: STOP-BANG (AASM) + Epworth Sleepiness Scale (Johns MW, 1991).'
  ].join('\n');
  navigator.clipboard.writeText(txt).then(() => {
    const btn = document.getElementById('copyBtn');
    const original = btn.textContent;
    btn.textContent = '✓ Copied!';
    setTimeout(() => { btn.textContent = original; }, 2000);
    if (window.posthog) posthog.capture('sawmill_summary_copied');
  });
});
