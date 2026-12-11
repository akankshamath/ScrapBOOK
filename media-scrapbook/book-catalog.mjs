import { createHash } from 'node:crypto';

export function bookText(value) {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function isbn13(value) {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/[\s-]/g, '').toUpperCase();
  const checksum = (body) => (10 - [...body].reduce((sum, digit, index) =>
    sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10) % 10;
  if (/^\d{9}[\dX]$/.test(clean)) {
    const sum = [...clean].reduce((total, digit, index) =>
      total + (digit === 'X' ? 10 : Number(digit)) * (10 - index), 0);
    if (sum % 11) return null;
    const body = `978${clean.slice(0, 9)}`;
    return body + checksum(body);
  }
  if (!/^97[89]\d{10}$/.test(clean)) return null;
  return checksum(clean.slice(0, 12)) === Number(clean[12]) ? clean : null;
}

export async function searchBookCatalog(sql, tables, search) {
  const isbn = isbn13(search);
  const words = bookText(search).split(' ').filter(Boolean);
  if (!words.length) return [];
  return sql`SELECT id, title, author AS creator, year,
    CASE WHEN length(cover) <= 350000 THEN cover ELSE '' END AS cover,
    genres, genre_evidence AS "genreEvidence", isbn, 'private' AS provider
    FROM ${tables.books}
    WHERE CASE WHEN ${isbn}::text IS NOT NULL THEN isbn = ${isbn}
      ELSE NOT EXISTS (
        SELECT 1 FROM unnest(${words}::text[]) AS term(word)
        WHERE strpos(search_text, term.word) = 0
      ) END
    ORDER BY (isbn IS NOT NULL) DESC, id LIMIT 6`;
}

export async function saveBookEntry(sql, tables, entry, editing) {
  const title = bookText(entry.title);
  const author = bookText(entry.creator);
  const searchText = `${title} ${author}`;
  const workKey = title && author
    ? createHash('sha256').update(`${title}|${author}`).digest('hex') : null;
  const isbn = entry.isbn ?? null;
  const id = isbn ? `isbn:${isbn}` : workKey ? `work:${workKey}` : `entry:${entry.id}`;
  const [, rows] = await sql.transaction([
    // Serialize identity decisions so simultaneous saves cannot create competing matches.
    sql`SELECT pg_advisory_xact_lock(17938426)`,
    sql`WITH eligible AS (
        SELECT 1 WHERE CASE WHEN ${editing} THEN EXISTS (
          SELECT 1 FROM ${tables.entries} WHERE id = ${entry.id} AND entry IS NOT NULL
        ) ELSE NOT EXISTS (SELECT 1 FROM ${tables.entries} WHERE id = ${entry.id}) END
      ), work AS (
        SELECT id, isbn FROM ${tables.books} WHERE work_key = ${workKey}
      ), matched AS (
        SELECT COALESCE(
          (SELECT id FROM ${tables.books} WHERE isbn = ${isbn}),
          (SELECT id FROM work WHERE isbn IS NULL AND
            (${isbn}::text IS NULL OR NOT EXISTS (SELECT 1 FROM work WHERE isbn IS NOT NULL)) LIMIT 1),
          (SELECT min(id) FROM work HAVING count(*) = 1 AND ${isbn}::text IS NULL),
          CASE WHEN ${isbn}::text IS NULL AND EXISTS (SELECT 1 FROM work WHERE id = ${id})
            THEN ${id} || ':unspecified' ELSE ${id} END
        ) AS id
      ), book AS (
        INSERT INTO ${tables.books} (id, isbn, work_key, search_text, title, author, year, cover, genres, genre_evidence)
        SELECT matched.id, ${isbn}, ${workKey}, ${searchText}, ${entry.title}, ${entry.creator},
          ${entry.year || null}, ${entry.cover}, ${JSON.stringify(entry.genres ?? [])}::jsonb,
          ${JSON.stringify(entry.genreEvidence ?? {})}::jsonb
        FROM matched, eligible
        ON CONFLICT (id) DO UPDATE SET
          isbn = COALESCE(scrapbook_books.isbn, EXCLUDED.isbn),
          work_key = COALESCE(scrapbook_books.work_key, EXCLUDED.work_key),
          author = COALESCE(NULLIF(scrapbook_books.author, ''), EXCLUDED.author),
          search_text = CASE WHEN scrapbook_books.author = '' THEN EXCLUDED.search_text ELSE scrapbook_books.search_text END,
          year = COALESCE(scrapbook_books.year, EXCLUDED.year),
          cover = COALESCE(NULLIF(scrapbook_books.cover, ''), EXCLUDED.cover),
          genres = CASE WHEN EXCLUDED.genres = '[]'::jsonb THEN scrapbook_books.genres ELSE EXCLUDED.genres END,
          genre_evidence = COALESCE((
            SELECT jsonb_object_agg(COALESCE(previous.key, incoming.key), CASE
              WHEN previous.value->>'id' = incoming.value->>'id' THEN
                incoming.value || jsonb_build_object('labels', (
                  SELECT COALESCE(jsonb_agg(DISTINCT label), '[]'::jsonb)
                  FROM jsonb_array_elements_text((previous.value->'labels') || (incoming.value->'labels')) AS labels(label)
                ))
              ELSE COALESCE(incoming.value, previous.value)
            END)
            FROM jsonb_each(scrapbook_books.genre_evidence) AS previous
            FULL JOIN jsonb_each(EXCLUDED.genre_evidence) AS incoming USING (key)
          ), '{}'::jsonb)
        RETURNING id, genres, genre_evidence
      ), saved AS (
        INSERT INTO ${tables.entries} (id, entry, logged_at)
        SELECT ${entry.id}, ${JSON.stringify(entry)}::jsonb ||
          jsonb_build_object('bookId', book.id, 'genres', CASE
            WHEN ${editing} OR ${Boolean(entry.genres?.length)} THEN ${JSON.stringify(entry.genres ?? [])}::jsonb
            ELSE book.genres END, 'genreEvidence', CASE
              WHEN ${editing} THEN ${JSON.stringify(entry.genreEvidence ?? {})}::jsonb
              ELSE book.genre_evidence END), ${entry.date}
        FROM book
        ON CONFLICT (id) DO UPDATE SET entry = EXCLUDED.entry ||
          jsonb_build_object('date', scrapbook_entries.logged_at)
        WHERE ${editing} AND scrapbook_entries.entry IS NOT NULL
        RETURNING entry
      )
      SELECT entry FROM saved
      UNION ALL
      SELECT entry FROM ${tables.entries} WHERE id = ${entry.id}
        AND NOT ${editing} AND NOT EXISTS (SELECT 1 FROM saved)`,
  ]);
  return rows[0]?.entry;
}
