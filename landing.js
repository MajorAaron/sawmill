// Sawmill landing — waitlist form

const signupForm = document.getElementById('signupForm');
const signupMsg = document.getElementById('signupMsg');

signupForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = signupForm.querySelector('input[name="email"]').value.trim();
  if (!email) return;
  signupMsg.classList.remove('error');
  signupMsg.textContent = 'Saving…';
  try {
    const resp = await fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, source: 'landing_waitlist' })
    });
    if (!resp.ok) throw new Error(String(resp.status));
    signupMsg.textContent = '✓ Saved. Check your inbox for the printable journal.';
    signupForm.reset();
    if (window.posthog) posthog.capture('sawmill_waitlist_signup');
  } catch (err) {
    signupMsg.classList.add('error');
    signupMsg.textContent = 'Could not save. Try again?';
  }
});
