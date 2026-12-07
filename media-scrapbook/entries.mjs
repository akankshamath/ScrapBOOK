import { neon } from '@neondatabase/serverless';

const types = new Set(['book', 'movie', 'tv', 'album', 'single']);
const statuses = new Set(['Finished', 'In progress', 'Want to try']);
const idPattern = /^(?:\d{13}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function validCover(cover) {
  if (!cover) return true;
  if (typeof cover !== 'string' || cover.length > 1_400_000) return false;
  if (/^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(cover)) return true;
  return cover.length <= 4096 && /^https?:\/\//i.test(cover) && URL.canParse(cover);
}

function parseEntry(entry) {
  if (!entry || !idPattern.test(String(entry.id)) || !types.has(entry.type) ||
      !statuses.has(entry.status) || !Number.isSafeInteger(entry.date) || entry.date < 0 ||
      typeof entry.rating !== 'number' || !Number.isInteger(entry.rating * 2) ||
      entry.rating < 0.5 || entry.rating > 5 ||
      typeof entry.title !== 'string' || !entry.title.trim() || !validCover(entry.cover)) {
    return null;
  }
  const result = { id: String(entry.id), type: entry.type, status: entry.status,
    date: entry.date, rating: entry.rating, year: '', cover: entry.cover || '' };
  for (const [key, limit] of Object.entries({ title: 500, creator: 500, format: 100, note: 10000 })) {
    const value = entry[key] ?? '';
    if (typeof value !== 'string' || value.length > limit) return null;
    result[key] = value.trim();
  }
  if (entry.year !== '' && entry.year != null) {
    const year = Number(entry.year);
    if (!Number.isInteger(year) || year < 1800 || year > 2100) return null;
    result.year = year;
  }
  if (/^#[0-9a-f]{6}$/i.test(entry.color)) result.color = entry.color;
  return result;
}

export function createEntriesHandler(databaseURL, { hosted = false } = {}) {
  const sql = databaseURL ? neon(databaseURL) : null;
  let schema;

  return async function handleEntries(request, response) {
    const respond = (status, body) => response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }).end(JSON.stringify(body));

    // Hosted requests already passed the journal password check.
    const host = request.headers.host ?? '';
    const protocol = hosted ? 'https' : 'http';
    if ((!hosted && !/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host)) ||
        (request.headers.origin && request.headers.origin !== `${protocol}://${host}`)) {
      return respond(403, { error: 'Only same-origin requests are allowed.' });
    }
    if (!sql) return respond(503, { code: 'neon_unconfigured' });
    if (!['GET', 'POST', 'DELETE'].includes(request.method)) {
      response.setHeader('Allow', 'GET, POST, DELETE');
      return respond(405, { error: 'Method not allowed.' });
    }

    try {
      schema ??= sql.transaction([
        sql`CREATE TABLE IF NOT EXISTS scrapbook_entries (
          id text PRIMARY KEY,
          entry jsonb,
          logged_at bigint NOT NULL
        )`,
        sql`ALTER TABLE scrapbook_entries
          ADD COLUMN IF NOT EXISTS title text GENERATED ALWAYS AS (entry ->> 'title') STORED,
          ADD COLUMN IF NOT EXISTS date timestamptz GENERATED ALWAYS AS (to_timestamp(logged_at / 1000.0)) STORED`,
      ]).catch((error) => {
        schema = undefined;
        throw error;
      });
      await schema;

      if (request.method === 'GET') {
        const rows = await sql`SELECT entry FROM scrapbook_entries WHERE entry IS NOT NULL ORDER BY logged_at DESC`;
        return respond(200, rows.map(({ entry }) => entry));
      }

      if (request.method === 'DELETE') {
        const id = new URL(request.url, 'http://localhost').searchParams.get('id');
        if (!idPattern.test(id ?? '')) return respond(400, { error: 'Invalid entry ID.' });
        // Keep the ID so a retried browser import cannot restore a deleted entry.
        await sql`UPDATE scrapbook_entries SET entry = NULL WHERE id = ${id}`;
        return respond(200, { deleted: true });
      }

      if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
        return respond(415, { error: 'Expected JSON.' });
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 1_500_000) {
          request.resume();
          return respond(413, { error: 'Entry is too large.' });
        }
        chunks.push(chunk);
      }
      let entry;
      try {
        entry = parseEntry(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        return respond(400, { error: 'Invalid JSON.' });
      }
      if (!entry) return respond(400, { error: 'Check the title, rating, and entry details.' });
      await sql`INSERT INTO scrapbook_entries (id, entry, logged_at)
        VALUES (${entry.id}, ${JSON.stringify(entry)}::jsonb, ${entry.date})
        ON CONFLICT (id) DO NOTHING`;
      return respond(200, { id: entry.id });
    } catch {
      return respond(503, { error: 'Could not reach the scrapbook database.' });
    }
  };
}
