import { bookText } from './book-catalog.mjs';
import { knownBookGenreKeys, sourceLabels, withCatalogGenres } from './book-genres.mjs';
import { searchITunes, tmdbKeywordNames } from './lookup.mjs';

const broadGenres = new Set(['fiction', 'nonfiction', 'non fiction', 'general']);
const subjectAliases = new Map([
  ['cozy mystery', 'cozy_mysteries'],
  ['mystery', 'detective_and_mystery_stories'],
  ['thriller', 'thrillers'],
  ['psychological thriller', 'psychological_thrillers'],
  ['women s fiction', 'women_fiction'],
  ['non fiction', 'nonfiction'],
]);

function genreFeatures(entry, keepBroad = false) {
  const labels = new Map([...(entry.catalogGenres ?? []), ...(entry.genres ?? [])]
    .map((label) => [bookText(label), label]).filter(([key]) => key));
  const specific = [...labels].filter(([key]) => !broadGenres.has(key));
  const selected = specific.length && !keepBroad ? specific : [...labels].filter(([key]) => key !== 'general');
  const keywords = ['movie', 'tv'].includes(entry.type) ? (entry.tmdbKeywords ?? [])
    .map((label) => [bookText(label), label]).filter(([key]) => key)
    .map(([key, label]) => [`keyword:${key}`, label]) : [];
  return new Map([...selected, ...keywords]);
}

export function trainPreferences(entries, type = 'book') {
  const labels = new Map();
  const examples = [];
  for (const entry of entries) {
    const completed = entry.status === 'Finished' ||
      (['movie', 'tv'].includes(type) && entry.status === 'Re-watch');
    if (entry.type !== type || !completed ||
        !Number.isFinite(entry.rating) || entry.rating < 0.5 || entry.rating > 5) continue;
    const features = genreFeatures(withCatalogGenres(entry));
    if (!features.size) continue;
    for (const [key, label] of features) labels.set(key, label);
    examples.push({ keys: [...features.keys()], weight: 1 / Math.sqrt(features.size), target: entry.rating - 3 });
  }

  // Fit a regularized linear regression to ratings centered on three stars.
  // Coordinate descent updates each genre coefficient while holding the others fixed.
  const coefficients = new Map();
  const featureExamples = new Map();
  const residuals = examples.map(({ target }) => target);
  examples.forEach(({ keys, weight }, index) => {
    for (const key of keys) {
      if (!featureExamples.has(key)) featureExamples.set(key, []);
      featureExamples.get(key).push({ index, weight });
    }
  });
  for (let iteration = 0; iteration < 24; iteration++) {
    for (const [key, rows] of featureExamples) {
      const previous = coefficients.get(key) ?? 0;
      let gradient = -1.5 * previous;
      let curvature = 1.5;
      for (const { index, weight } of rows) {
        gradient += weight * residuals[index];
        curvature += weight * weight;
      }
      const change = gradient / curvature;
      coefficients.set(key, previous + change);
      for (const { index, weight } of rows) residuals[index] -= weight * change;
    }
  }
  return { labels, coefficients, trainingCount: examples.length };
}

function alreadyLogged(candidate, entries, type) {
  return entries.some((entry) => entry.type === type && (
    (candidate.id && candidate.provider === entry.catalog?.provider && candidate.id === entry.catalog?.id) ||
    (type === 'book' && candidate.id && candidate.id === entry.genreEvidence?.openlibrary?.id) ||
    (bookText(candidate.title) === bookText(entry.title) && (type === 'book'
      ? (!entry.creator || !candidate.creator || bookText(candidate.creator) === bookText(entry.creator))
      : (!entry.year || !candidate.year || Number(entry.year) === Number(candidate.year))))
  ));
}

export function rankRecommendations(candidates, entries, model, type = 'book', limit = 10, feedback = []) {
  const unique = new Map();
  const results = [];
  const negative = new Map();
  for (const entry of feedback.filter((entry) => entry.type === type)) {
    for (const key of genreFeatures(entry).keys()) {
      negative.set(key, Math.min(0.28, (negative.get(key) ?? 0) + 0.07));
    }
  }
  for (const book of candidates) {
    const key = type === 'book' ? `${bookText(book.title)}|${bookText(book.creator ?? '')}` : book.id;
    const previous = unique.get(key);
    if (previous) {
      previous.genres = [...new Set([...previous.genres, ...(book.genres ?? [])])];
      previous.catalogGenres = [...new Set([...previous.catalogGenres, ...(book.catalogGenres ?? [])])];
    } else {
      unique.set(key, { ...book, genres: book.genres ?? [], catalogGenres: book.catalogGenres ?? [] });
    }
  }
  for (const [key, book] of unique) {
    if (alreadyLogged(book, entries, type) || alreadyLogged(book, feedback, type)) continue;
    // A reader with only broad labels still gets results for those labels.
    const candidateFeatures = [...genreFeatures(book, true).keys()];
    const features = candidateFeatures.filter((genre) => model.coefficients.has(genre));
    const liked = features.filter((genre) => (model.coefficients.get(genre) ?? 0) > 0.05)
      .sort((a, b) => model.coefficients.get(b) - model.coefficients.get(a));
    if (!liked.length) continue;
    const score = features.reduce((sum, genre) => sum + model.coefficients.get(genre), 0)
      / Math.sqrt(features.length) -
      candidateFeatures.reduce((sum, key) => sum + (negative.get(key) ?? 0), 0) / Math.sqrt(candidateFeatures.length);
    if (score > 0) results.push({
      book: { ...book, reason: model.labels.get(liked[0]) }, score, key,
    });
  }
  return results.sort((a, b) => b.score - a.score || (b.book.popularity ?? 0) - (a.book.popularity ?? 0) ||
    a.key.localeCompare(b.key))
    .slice(0, limit).map(({ book }) => book);
}

export function dailyRecommendations(ranked, day, limit = 10) {
  if (!ranked.length) return [];
  const anchors = ranked.length > limit ? ranked.slice(0, 2) : [];
  const pool = ranked.slice(anchors.length);
  const step = pool.length <= 8 ? 1 : pool.length % 7 ? 7 : 5;
  const start = (day * step) % pool.length;
  return [...anchors, ...pool.slice(start), ...pool.slice(0, start)].slice(0, limit);
}

const subjectCache = new Map();

async function loadSubject(genre, label) {
  const slug = subjectAliases.get(genre) ?? genre.replaceAll(' ', '_');
  const hit = subjectCache.get(slug);
  if (hit?.expires > Date.now()) return hit.books;
  const url = new URL(`https://openlibrary.org/subjects/${encodeURIComponent(slug)}.json?limit=24`);
  const contact = process.env.OPEN_LIBRARY_CONTACT_EMAIL;
  const response = await fetch(url, {
    headers: { 'User-Agent': contact ? `ScrapBOOK/1.0 (${contact})` : 'ScrapBOOK/1.0' },
    signal: AbortSignal.timeout(4500),
  });
  if (!response.ok) throw new Error('Book catalog unavailable');
  const { works } = await response.json();
  const books = (works ?? []).filter((book) => /^\/works\/OL\d+W$/.test(book.key) && book.title)
    .map((book) => withCatalogGenres({
      type: 'book', provider: 'openlibrary', id: book.key, title: book.title,
      creator: (book.authors ?? []).map(({ name }) => name).filter(Boolean).join(', '),
      year: book.first_publish_year,
      cover: Number.isInteger(book.cover_id) && book.cover_id > 0
        ? `https://covers.openlibrary.org/b/id/${book.cover_id}-M.jpg` : '',
      genres: [label],
      genreEvidence: { openlibrary: { id: book.key, labels: sourceLabels([label, ...(book.subject ?? [])]) } },
    }));
  if (subjectCache.size >= 60) subjectCache.delete(subjectCache.keys().next().value);
  subjectCache.set(slug, { books, expires: Date.now() + 3_600_000 });
  return books;
}

export async function recommendBooks(entries, feedback = [], day = Math.floor(Date.now() / 86_400_000)) {
  const model = trainPreferences(entries);
  // Only standardized genres inferred from public catalog subjects go into external requests.
  const publicGenres = new Set([...knownBookGenreKeys, ...entries.flatMap((entry) =>
    (withCatalogGenres(entry).catalogGenres ?? []).map(bookText))]);
  const favorites = [...model.coefficients].filter(([genre, score]) => publicGenres.has(genre) && score > 0.05)
    .sort((a, b) => b[1] - a[1]).slice(0, 3);
  if (!favorites.length) return { trainingCount: model.trainingCount, books: [] };

  const results = await Promise.allSettled(favorites.map(([genre]) => loadSubject(genre, model.labels.get(genre))));
  if (results.every(({ status }) => status === 'rejected')) throw new Error('Book catalog unavailable');
  const candidates = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
  const ranked = rankRecommendations(candidates, entries, model, 'book', 36, feedback);
  return { trainingCount: model.trainingCount, books: dailyRecommendations(ranked, day) };
}

const publicScreenQueries = {
  movie: ['28|12|878|14', '18|10749|35', '27|53|9648|80', '99|16|10751|36|10402', '37|10752|10770'],
  tv: ['10759|10765|16', '18|35|10751', '80|9648|10768|37', '99|10764|10767|10763|10762|10766'],
};
const screenCache = new Map();

async function tmdbJSON(path, token) {
  const response = await fetch(`https://api.themoviedb.org/3/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(4500),
  });
  if (!response.ok) throw new Error('TMDB unavailable');
  return response.json();
}

async function fetchScreenPool(type, token) {
  // These public lists are identical for every reader. Profile data is used only after retrieval.
  const queries = publicScreenQueries[type].map((genres) =>
    new URLSearchParams({ with_genres: genres, sort_by: 'popularity.desc', include_adult: 'false' }));
  queries.push(new URLSearchParams({ sort_by: 'vote_average.desc', 'vote_count.gte': '300', include_adult: 'false' }));
  const [taxonomy, pools] = await Promise.all([
    tmdbJSON(`genre/${type}/list`, token),
    Promise.allSettled(queries.map((query) => tmdbJSON(`discover/${type}?${query}`, token))),
  ]);
  if (pools.every((pool) => pool.status === 'rejected')) throw new Error('TMDB unavailable');
  const genres = new Map(taxonomy.genres.map(({ id, name }) => [id, name]));
  const sources = pools.map((pool) => pool.status === 'fulfilled' ? pool.value.results : []);
  const candidates = sources.flat()
    .filter((item) => Number.isInteger(item.id) && (item.title || item.name))
    .map((item) => ({
      type, provider: 'tmdb', id: String(item.id), title: item.title ?? item.name,
      year: Number((item.release_date ?? item.first_air_date)?.slice(0, 4)) || undefined,
      cover: /^\/[a-z0-9_.-]+$/i.test(item.poster_path ?? '')
        ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : '',
      genres: (item.genre_ids ?? []).map((id) => genres.get(id)).filter(Boolean),
      popularity: item.popularity,
    }));
  // Enrich a bounded, public sample across the genre pools.
  const ids = [...new Set(sources.flatMap((items) => items.slice(0, 6))
    .map(({ id }) => id).filter(Number.isInteger))];
  const keywords = new Map(await Promise.all(ids.map(async (id) => {
    const data = await tmdbJSON(`${type}/${id}/keywords`, token).catch(() => null);
    return [String(id), tmdbKeywordNames(type, data)];
  })));
  for (const candidate of candidates) candidate.tmdbKeywords = keywords.get(candidate.id);
  return candidates;
}

async function loadScreenPool(type, token) {
  const cached = screenCache.get(type);
  if (cached?.expires > Date.now()) return cached.promise;
  const promise = fetchScreenPool(type, token).catch((error) => {
    screenCache.delete(type);
    throw error;
  });
  screenCache.set(type, { expires: Date.now() + 3_600_000, promise });
  return promise;
}

export async function recommendScreen(entries, type, token, feedback = [], day = Math.floor(Date.now() / 86_400_000)) {
  const model = trainPreferences(entries, type);
  if (![...model.coefficients.values()].some((score) => score > 0.05)) {
    return { trainingCount: model.trainingCount, titles: [] };
  }
  const candidates = await loadScreenPool(type, token);
  const ranked = rankRecommendations(candidates, entries, model, type, 36, feedback);
  return { trainingCount: model.trainingCount, titles: dailyRecommendations(ranked, day) };
}

export async function recommendMusic(entries, feedback = [], day = Math.floor(Date.now() / 86_400_000)) {
  const history = entries.filter(({ status }) => status === 'Finished');
  const model = trainPreferences(history.map((entry) => ({ ...entry, type: 'music' })), 'music');
  const counts = new Map();
  const artists = new Map();
  for (const entry of history) {
    for (const [key, label] of genreFeatures(entry)) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      model.labels.set(key, label);
    }
    if (entry.creator && (entry.rating == null || entry.rating >= 3.5)) {
      artists.set(entry.creator, (artists.get(entry.creator) ?? 0) + (entry.rating ?? 3));
    }
  }
  for (const [key, count] of counts) {
    if ((model.coefficients.get(key) ?? 0) === 0) {
      model.coefficients.set(key, Math.min(0.25, 0.08 * count));
    }
  }
  const genres = [...model.coefficients].filter(([, score]) => score > 0.05)
    .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([key]) => model.labels.get(key));
  if (!genres.length) return { trainingCount: model.trainingCount, titles: [] };
  const terms = [...new Set([...genres, ...[...artists].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([artist]) => artist)])];
  const results = await Promise.allSettled(terms.flatMap((term) =>
    ['album', 'single'].map((type) => searchITunes(type, term))));
  if (results.every(({ status }) => status === 'rejected')) throw new Error('iTunes unavailable');
  const candidates = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
  const buckets = ['Album', 'EP', 'Single'].map((kind) => dailyRecommendations(rankRecommendations(
    candidates.filter(({ releaseKind }) => releaseKind === kind), entries, model,
    kind === 'Single' ? 'single' : 'album', 36, feedback), day));
  const titles = [];
  for (let index = 0; index < 10 && titles.length < 10; index++) {
    for (const bucket of buckets) if (bucket[index] && titles.length < 10) titles.push(bucket[index]);
  }
  return { trainingCount: model.trainingCount, titles };
}
