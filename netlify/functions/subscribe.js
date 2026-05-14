// Sawmill — email capture (Turso HTTP API, zero deps)

const TURSO_DB_URL = process.env.TURSO_DB_URL;
const TURSO_DB_TOKEN = process.env.TURSO_DB_TOKEN;
const IDEA_SLUG = process.env.IDEA_SLUG || 'sawmill';

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return { statusCode: 400, body: 'Invalid JSON' }; }

  const email = (body.email || '').trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return { statusCode: 400, body: JSON.stringify({ error: 'Invalid email' }) };
  }
  const source = (body.source || 'landing_page').slice(0, 64);
  const sessionId = (body.session_id || '').slice(0, 64);

  try {
    const url = TURSO_DB_URL.replace(/^libsql:/, 'https:');
    const resp = await fetch(`${url}/v2/pipeline`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${TURSO_DB_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        requests: [
          {
            type: 'execute',
            stmt: {
              sql: 'INSERT INTO subscribers (email, idea_slug, source, utm_content) VALUES (?, ?, ?, ?)',
              args: [
                { type: 'text', value: email },
                { type: 'text', value: IDEA_SLUG },
                { type: 'text', value: source },
                { type: 'text', value: sessionId || '' }
              ]
            }
          },
          { type: 'close' }
        ]
      })
    });

    if (!resp.ok) {
      const txt = await resp.text();
      // Duplicate email is fine — treat as success
      if (/UNIQUE constraint/i.test(txt)) {
        return { statusCode: 200, body: JSON.stringify({ ok: true, dedup: true }) };
      }
      return { statusCode: 500, body: JSON.stringify({ error: 'db', detail: txt.slice(0, 200) }) };
    }

    return { statusCode: 200, body: JSON.stringify({ ok: true }) };
  } catch (e) {
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
