// Sawmill — last N anonymized assessments (for credibility ticker on landing page)

const TURSO_DB_URL = process.env.TURSO_DB_URL;
const TURSO_DB_TOKEN = process.env.TURSO_DB_TOKEN;

exports.handler = async () => {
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
              sql: 'SELECT risk_level, risk_score, created_at FROM sawmill_assessments ORDER BY id DESC LIMIT 10'
            }
          },
          { type: 'close' }
        ]
      })
    });
    if (!resp.ok) throw new Error('turso ' + resp.status);
    const data = await resp.json();
    const rows = data?.results?.[0]?.response?.result?.rows || [];
    const items = rows.map(r => ({
      risk_level: r[0]?.value || '',
      risk_score: Number(r[1]?.value || 0),
      created_at: r[2]?.value || ''
    }));
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ count: items.length, items })
    };
  } catch (e) {
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ count: 0, items: [], error: e.message })
    };
  }
};
