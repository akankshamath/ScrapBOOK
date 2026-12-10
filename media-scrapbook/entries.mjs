import { neon } from '@neondatabase/serverless';
import { lookupMedia, releaseGroupId, screenGenresForEntry } from './lookup.mjs';
import { isbn13, saveBookEntry, searchBookCatalog } from './book-catalog.mjs';
import { sourceLabels, withCatalogGenres } from './book-genres.mjs';
import { recommendBooks, recommendMusic, recommendScreen } from './recommendations.mjs';

const types = new Set(['book', 'movie', 'tv', 'album', 'single']);
const statuses = new Set(['Finished', 'In progress', 'Want to try']);
const repeatStatus = new Map([['book', 'Re-read'], ['movie', 'Re-watch'], ['tv', 'Re-watch']]);
const seasonStatuses = new Set(['Not started', 'In progress', 'Finished']);
const idPattern = /^(?:\d{13}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function withoutPastedCover(entry) {
  return typeof entry?.cover === 'string' && entry.cover.startsWith('data:image/')
    ? { ...entry, cover: '', hasPastedCover: true } : entry;
}

function validCover(cover) {
  if (!cover) return true;
  if (typeof cover !== 'string' || cover.length > 1_400_000) return false;
  if (/^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(cover)) return true;
  return cover.length <= 4096 && /^https?:\/\//i.test(cover) && URL.canParse(cover);
}

function parseEntry(entry) {
  const validRating = typeof entry?.rating === 'number' && Number.isInteger(entry.rating * 2) &&
    entry.rating >= 0.5 && entry.rating <= 5;
  const unrated = entry?.rating == null;
  if (!entry || !idPattern.test(String(entry.id)) || !types.has(entry.type) ||
      (!statuses.has(entry.status) && entry.status !== repeatStatus.get(entry.type)) ||
      typeof entry.status !== 'string' || !Number.isSafeInteger(entry.date) || entry.date < 0 ||
      (!validRating && !unrated) ||
      typeof entry.title !== 'string' || !entry.title.trim() || !validCover(entry.cover)) {
    return null;
  }
  const result = { id: String(entry.id), type: entry.type, status: entry.status,
    date: entry.date, rating: entry.rating ?? null, year: '', cover: entry.cover || '' };
  if (entry.type === 'album' && ['Album', 'EP'].includes(entry.releaseKind)) result.releaseKind = entry.releaseKind;
  if (entry.type === 'single') result.releaseKind = 'Single';
  if (entry.type === 'book' && entry.isbn) {
    result.isbn = isbn13(entry.isbn);
    if (!result.isbn) return null;
  }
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
  if (entry.pageId != null) {
    if (typeof entry.pageId !== 'string' || !idPattern.test(entry.pageId)) return null;
    result.pageId = entry.pageId;
  }
  if (entry.genres != null) {
    if (!Array.isArray(entry.genres) || entry.genres.length > 15 ||
        entry.genres.some((genre) => typeof genre !== 'string' || !genre.trim() || genre.length > 60)) return null;
    result.genres = [...new Map(entry.genres.map((genre) =>
      [genre.trim().toLowerCase(), genre.trim()])).values()];
  }
  if (entry.type === 'book' && entry.genreEvidence && typeof entry.genreEvidence === 'object') {
    const evidence = {};
    for (const [provider, pattern] of [
      ['openlibrary', /^\/works\/OL\d+W$/], ['googlebooks', /^[\w-]{1,80}$/],
    ]) {
      const source = entry.genreEvidence[provider];
      if (typeof source?.id === 'string' && pattern.test(source.id)) {
        evidence[provider] = { id: source.id, labels: sourceLabels(source.labels) };
      }
    }
    if (Object.keys(evidence).length) result.genreEvidence = evidence;
  }
  if (entry.finishedOn && ['Finished', 'Re-read', 'Re-watch'].includes(entry.status)) {
    if (typeof entry.finishedOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.finishedOn)) return null;
    const date = new Date(entry.finishedOn);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== entry.finishedOn) return null;
    result.finishedOn = entry.finishedOn;
  }
  if (entry.catalog != null) {
    const { provider, id } = entry.catalog;
    const openLibrary = entry.type === 'book' && provider === 'openlibrary' && /^\/works\/OL\d+W$/.test(id);
    const googleBooks = entry.type === 'book' && provider === 'googlebooks' && /^[\w-]{1,80}$/.test(id ?? '');
    const tmdb = ['movie', 'tv'].includes(entry.type) && provider === 'tmdb' && /^\d{1,12}$/.test(id);
    const itunes = ['album', 'single'].includes(entry.type) && provider === 'itunes' && /^\d{1,12}$/.test(id);
    const musicbrainz = entry.type === 'album' && provider === 'musicbrainz' && releaseGroupId.test(id);
    if (!openLibrary && !googleBooks && !tmdb && !itunes && !musicbrainz) return null;
    result.catalog = { provider, id: String(id) };
    if ((tmdb || itunes || musicbrainz) && Array.isArray(entry.catalogGenres)) {
      result.catalogGenres = [...new Set(entry.catalogGenres
        .filter((genre) => typeof genre === 'string' && genre.trim() && genre.length <= 60)
        .map((genre) => genre.trim()))].slice(0, 40);
    }
    if (tmdb && Array.isArray(entry.tmdbKeywords)) {
      result.tmdbKeywords = [...new Set(entry.tmdbKeywords
        .filter((keyword) => typeof keyword === 'string' && keyword.trim() && keyword.length <= 160)
        .map((keyword) => keyword.trim()))].slice(0, 500);
    }
  }
  if (entry.type === 'tv' && entry.seasons != null) {
    if (!Array.isArray(entry.seasons) || entry.seasons.length > 500) return null;
    const seasons = new Map();
    for (const season of entry.seasons) {
      if (!Number.isInteger(season?.number) || season.number < 0 || season.number > 1000 ||
          typeof (season.title ?? '') !== 'string' || (season.title ?? '').length > 160 ||
          !seasonStatuses.has(season.status ?? 'Not started') ||
          (season.episodes != null && (!Number.isInteger(season.episodes) || season.episodes < 0))) return null;
      seasons.set(season.number, {
        number: season.number,
        title: (season.title ?? '').trim(),
        episodes: season.episodes ?? undefined,
        status: season.status ?? 'Not started',
      });
    }
    result.seasons = [...seasons.values()].sort((a, b) => a.number - b.number);
  }
  return withCatalogGenres(result);
}

export function createEntriesHandler(databaseURL, { hosted = false } = {}) {
  const sql = databaseURL ? neon(databaseURL) : null;
  let schema;

  return async function handleEntries(request, response, { lookup = false, recommendations = false, covers = false } = {}) {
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
    const query = new URL(request.url, 'http://localhost').searchParams;
    if (lookup && (query.get('type') !== 'book' || query.get('provider') === 'googlebooks')) {
      return lookupMedia(request, query, respond);
    }
    if (!sql) {
      if (lookup) return lookupMedia(request, query, respond);
      return respond(503, { code: 'neon_unconfigured' });
    }
    const pages = query.get('collection') === 'pages';
    const methods = lookup || recommendations || covers ? ['GET'] : pages ? ['GET', 'POST'] : ['GET', 'POST', 'PATCH', 'DELETE'];
    if (!methods.includes(request.method)) {
      response.setHeader('Allow', methods.join(', '));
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
        sql`CREATE TABLE IF NOT EXISTS scrapbook_pages (
          id text PRIMARY KEY,
          title text NOT NULL,
          created_at bigint NOT NULL
        )`,
        sql`CREATE TABLE IF NOT EXISTS scrapbook_books (
          id text PRIMARY KEY,
          isbn text UNIQUE,
          work_key text,
          search_text text NOT NULL,
          title text NOT NULL,
          author text NOT NULL,
          year integer,
          cover text NOT NULL,
          genres jsonb NOT NULL
        )`,
        sql`CREATE INDEX IF NOT EXISTS scrapbook_books_work_key ON scrapbook_books (work_key)`,
        sql`ALTER TABLE scrapbook_books
          ADD COLUMN IF NOT EXISTS genre_evidence jsonb NOT NULL DEFAULT '{}'::jsonb`,
      ]).catch((error) => {
        schema = undefined;
        throw error;
      });
      await schema;

      if (lookup) return lookupMedia(request, query, respond, (term) => searchBookCatalog(sql, term));

      if (covers) {
        const ids = [...new Set(query.getAll('id'))];
        if (ids.length < 1 || ids.length > 2 || ids.some((id) => !idPattern.test(id))) {
          return respond(400, { error: 'Choose up to two valid entries.' });
        }
        const rows = await sql`SELECT id, entry->>'cover' AS cover FROM scrapbook_entries
          WHERE id = ANY(${ids}::text[]) AND entry->>'cover' LIKE 'data:image/%'`;
        return respond(200, rows);
      }

      if (recommendations) {
        const type = query.get('type') ?? 'book';
        if (!['book', 'movie', 'tv', 'music'].includes(type)) {
          return respond(400, { error: 'Choose books, movies, TV shows, or music.' });
        }
        const token = process.env.TMDB_READ_TOKEN;
        if (['movie', 'tv'].includes(type) && !token) {
          return respond(503, { error: 'Movie and TV recommendations need a configured TMDB read token.' });
        }
        const rows = await sql`SELECT entry - 'note' - 'cover' AS entry FROM scrapbook_entries
          WHERE entry->>'type' = ANY(${type === 'music' ? ['album', 'single'] : [type]}::text[])
          ORDER BY logged_at DESC`;
        try {
          const history = rows.map(({ entry }) => entry);
          const result = type === 'book' ? await recommendBooks(history) :
            type === 'music' ? await recommendMusic(history) : await recommendScreen(history, type, token);
          return respond(200, result);
        } catch {
          const catalog = type === 'book' ? 'Open Library' : type === 'music' ? 'iTunes' : 'TMDB';
          return respond(502, { error: `${catalog} is unavailable. Try again in a moment.` });
        }
      }

      if (request.method === 'GET') {
        if (pages) {
          return respond(200, await sql`SELECT id, title FROM scrapbook_pages ORDER BY created_at, id`);
        }
        const id = query.get('id');
        if (id !== null && !idPattern.test(id)) return respond(400, { error: 'Invalid entry ID.' });
        const rows = await sql`SELECT CASE WHEN entry->>'cover' LIKE 'data:image/%'
          THEN entry || '{"cover":"","hasPastedCover":true}'::jsonb ELSE entry END AS entry
          FROM scrapbook_entries WHERE entry IS NOT NULL AND (${id}::text IS NULL OR id = ${id})
          ORDER BY logged_at DESC`;
        if (id !== null) return rows.length ? respond(200, withCatalogGenres(rows[0].entry)) :
          respond(404, { error: 'Entry not found.' });
        return respond(200, rows.map(({ entry }) => withCatalogGenres(entry)));
      }

      if (request.method === 'DELETE') {
        const id = query.get('id');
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
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return respond(400, { error: 'Invalid JSON.' });
      }
      if (!pages && request.method === 'POST' && query.get('action') === 'refresh-screen-genres') {
        const ids = payload?.ids;
        if (!Array.isArray(ids) || !ids.length || ids.length > 3 ||
            ids.some((id) => typeof id !== 'string' || !idPattern.test(id))) {
          return respond(400, { error: 'Choose up to three valid entries.' });
        }
        const token = process.env.TMDB_READ_TOKEN;
        if (!token) return respond(503, { error: 'Genre refresh needs a configured TMDB read token.' });
        const rows = await sql`SELECT id, jsonb_build_object(
          'type', entry->'type', 'title', entry->'title', 'year', entry->'year',
          'creator', entry->'creator', 'catalog', entry->'catalog'
        ) AS identity FROM scrapbook_entries WHERE id = ANY(${ids}::text[])
          AND entry->>'type' IN ('movie', 'tv')`;
        const outcomes = await Promise.allSettled(rows.map(async ({ id, identity }) => {
          const patch = await screenGenresForEntry(identity, token);
          if (!patch) return null;
          const [updated] = await sql`UPDATE scrapbook_entries
            SET entry = entry || ${JSON.stringify(patch)}::jsonb
            WHERE id = ${id} AND jsonb_build_object(
              'type', entry->'type', 'title', entry->'title', 'year', entry->'year',
              'creator', entry->'creator', 'catalog', entry->'catalog'
            ) = ${JSON.stringify(identity)}::jsonb RETURNING id`;
          return updated ? { id, ...patch } : null;
        }));
        const updated = outcomes.flatMap((outcome) => outcome.status === 'fulfilled' && outcome.value ? [outcome.value] : []);
        const failed = outcomes.filter((outcome) => outcome.status === 'rejected').length;
        return respond(200, { updated, failed, skipped: new Set(ids).size - updated.length - failed });
      }
      if (pages) {
        const { id, title, rename } = payload ?? {};
        if (typeof id !== 'string' || !idPattern.test(id) ||
            typeof title !== 'string' || !title.trim() || title.length > 80) {
          return respond(400, { error: 'Enter a page name of 1–80 characters.' });
        }
        if (rename === true) {
          const [page] = await sql`UPDATE scrapbook_pages SET title = ${title.trim()} WHERE id = ${id} RETURNING id`;
          if (!page) return respond(404, { error: 'Page not found.' });
        } else {
          await sql`INSERT INTO scrapbook_pages (id, title, created_at)
            VALUES (${id}, ${title.trim()}, ${Date.now()}) ON CONFLICT (id) DO NOTHING`;
        }
        return respond(200, { id });
      }
      if (payload?.type === 'book' && payload.isbn && !isbn13(payload.isbn)) {
        return respond(400, { error: 'Enter a valid ISBN-10 or ISBN-13, or leave it blank.' });
      }
      const entry = parseEntry(payload);
      if (!entry) return respond(400, { error: 'Check the title, rating, and entry details.' });
      if (request.method === 'PATCH' && payload.preserveCover === true && !entry.cover) {
        const [existing] = await sql`SELECT entry->>'cover' AS cover FROM scrapbook_entries WHERE id = ${entry.id}`;
        if (existing?.cover && validCover(existing.cover)) entry.cover = existing.cover;
      }
      if (entry.pageId) {
        const [page] = await sql`SELECT id FROM scrapbook_pages WHERE id = ${entry.pageId}`;
        if (!page) return respond(400, { error: 'The selected page does not exist.' });
      }
      if (entry.type === 'book') {
        const editing = request.method === 'PATCH';
        const saved = await saveBookEntry(sql, entry, editing);
        if (editing && !saved) return respond(404, { error: 'Entry not found.' });
        return respond(200, { id: entry.id, entry: withoutPastedCover(withCatalogGenres(saved)) });
      }
      if (request.method === 'PATCH') {
        const [updated] = await sql`UPDATE scrapbook_entries
          SET entry = ${JSON.stringify(entry)}::jsonb || jsonb_build_object('date', logged_at)
          WHERE id = ${entry.id} AND entry IS NOT NULL RETURNING id`;
        if (!updated) return respond(404, { error: 'Entry not found.' });
        return respond(200, { id: entry.id });
      }
      await sql`INSERT INTO scrapbook_entries (id, entry, logged_at)
        VALUES (${entry.id}, ${JSON.stringify(entry)}::jsonb, ${entry.date})
        ON CONFLICT (id) DO NOTHING`;
      return respond(200, { id: entry.id });
    } catch {
      return respond(503, { error: 'Could not reach the scrapbook database.' });
    }
  };
}
