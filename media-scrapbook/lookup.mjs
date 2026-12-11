import { bookText, isbn13 } from './book-catalog.mjs';
import { bookGenreTags, combineBookGenres, sourceLabels } from './book-genres.mjs';
const cache = new Map();

async function getJSON(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(6500) });
  if (!response.ok) throw new Error('Metadata provider unavailable');
  return response.json();
}

async function cached(key, read, ttl = 600_000) {
  const hit = cache.get(key);
  if (hit?.expires > Date.now()) return hit.data;
  const data = await read();
  if (cache.size >= 200) cache.delete(cache.keys().next().value);
  cache.set(key, { data, expires: Date.now() + ttl });
  return data;
}

function bookQuery(query) {
  const isbn = query.replace(/[ -]/g, '');
  return /^(?:\d{9}[\dXx]|\d{13})$/.test(isbn) ? `isbn:${isbn}` : query;
}

function partialBookQuery(query) {
  const tokens = bookText(query).match(/[\p{L}\p{N}]+/gu);
  if (!tokens?.length) return '';
  const tail = tokens.pop();
  const terms = [...tokens, `${tail}*`].join(' AND ');
  return `(title_suggest:(${terms}) OR author_name:(${terms}))`;
}

async function searchOpenLibrary(query, autocomplete) {
  const url = new URL('https://openlibrary.org/search.json');
  const fullQuery = bookQuery(query);
  const prefixQuery = autocomplete && !fullQuery.startsWith('isbn:') ? partialBookQuery(query) : '';
  url.searchParams.set('q', prefixQuery || fullQuery);
  url.searchParams.set('limit', prefixQuery ? '18' : '6');
  url.searchParams.set('fields', 'key,title,author_name,first_publish_year,cover_i,subject');
  let { docs } = await getJSON(url, libraryHeaders());
  if (prefixQuery && !docs.length) {
    url.searchParams.set('q', fullQuery);
    url.searchParams.set('limit', '6');
    ({ docs } = await getJSON(url, libraryHeaders()));
  }
  if (prefixQuery) {
    const prefix = bookText(query);
    const rank = ({ title, author_name: authors = [] }) => {
      const key = bookText(title ?? '');
      const names = authors.map(bookText);
      if (key === prefix) return 4;
      if (names.some((name) => name === prefix || name.split(' ').filter((part) => part.length > 1).join(' ') === prefix)) return 3;
      if (key.startsWith(prefix)) return 2;
      return names.some((name) => name.startsWith(prefix) || name.split(' ').some((part) => part.startsWith(prefix))) ? 1 : 0;
    };
    docs.sort((a, b) => rank(b) - rank(a));
  }
  const matches = docs.filter((book) => /^(?:\/works\/)?OL\d+W$/.test(book.key) && book.title)
    .slice(0, prefixQuery ? 10 : 6);
  return matches.map((book) => {
    const id = book.key.startsWith('/works/') ? book.key : `/works/${book.key}`;
    return {
      id,
      provider: 'openlibrary',
      title: book.title,
      creator: book.author_name?.join(', '),
      isbn: isbn13(query) ?? undefined,
      year: book.first_publish_year,
      cover: Number.isInteger(book.cover_i) ? `https://covers.openlibrary.org/b/id/${book.cover_i}-M.jpg` : '',
      genreEvidence: { openlibrary: { id, labels: sourceLabels(book.subject) } },
    };
  });
}

function libraryHeaders() {
  const contact = process.env.OPEN_LIBRARY_CONTACT_EMAIL;
  return { 'User-Agent': contact ? `ScrapBOOK/1.0 (${contact})` : 'ScrapBOOK/1.0' };
}

function getWork(work) {
  return cached(`work:${work}`, () => getJSON(`https://openlibrary.org${work}.json`, libraryHeaders()));
}

function getVolumeInfo(id, key) {
  return cached(`volume-info:${id}`, async () => {
    const url = new URL(`https://www.googleapis.com/books/v1/volumes/${id}`);
    url.searchParams.set('key', key);
    url.searchParams.set('fields', 'volumeInfo(categories,description)');
    const data = await getJSON(url);
    return data.volumeInfo;
  });
}

async function searchGoogleBooks(query, key, author = '') {
  const url = new URL('https://www.googleapis.com/books/v1/volumes');
  const raw = bookQuery(query);
  const titleQuery = raw.startsWith('isbn:') ? raw : `intitle:"${raw.replaceAll('"', '')}"`;
  const authorQuery = author && !raw.startsWith('isbn:') ? ` inauthor:"${author.replaceAll('"', '')}"` : '';
  url.searchParams.set('q', titleQuery + authorQuery);
  url.searchParams.set('printType', 'books');
  url.searchParams.set('maxResults', '6');
  url.searchParams.set('key', key);
  let { items = [] } = await getJSON(url);
  if (!items.length && titleQuery !== raw) {
    url.searchParams.set('q', raw + authorQuery);
    ({ items = [] } = await getJSON(url));
  }
  if (!author && titleQuery !== raw && !items.some(({ volumeInfo }) => bookText(volumeInfo?.title ?? '') === bookText(query))) {
    url.searchParams.set('q', `inauthor:"${query.replaceAll('"', '')}"`);
    const authorResults = await getJSON(url).catch(() => ({}));
    items = [...new Map([...(authorResults.items ?? []), ...items].map((item) => [item.id, item])).values()];
  }
  return items.filter(({ id, volumeInfo }) => /^[\w-]{1,80}$/.test(id ?? '') && volumeInfo?.title)
    .map(({ id, volumeInfo }) => {
      return {
        id,
        provider: 'googlebooks',
        title: volumeInfo.title,
        creator: volumeInfo.authors?.join(', '),
        ...(author ? { synopsis: synopsisText(volumeInfo.description) } : {}),
        isbn: (volumeInfo.industryIdentifiers ?? [])
          .filter(({ type }) => type === 'ISBN_13' || type === 'ISBN_10')
          .map(({ identifier }) => isbn13(identifier)).find(Boolean),
        year: Number(volumeInfo.publishedDate?.slice(0, 4)) || undefined,
        cover: volumeInfo.imageLinks?.thumbnail?.replace(/^http:/i, 'https:') ?? '',
        genreEvidence: { googlebooks: { id, labels: sourceLabels(volumeInfo.categories) } },
      };
    });
}

async function searchBooks(query, provider, autocomplete) {
  const key = process.env.GOOGLE_BOOKS_API_KEY;
  const cacheKey = query.toLowerCase();
  const searches = [];
  if (provider !== 'googlebooks') {
    searches.push(cached(`openlibrary:${autocomplete ? 'prefix' : 'full'}:${cacheKey}`,
      () => searchOpenLibrary(query, autocomplete)));
  }
  if (provider !== 'openlibrary' && key) searches.push(cached(`googlebooks:${cacheKey}`, () => searchGoogleBooks(query, key)));
  if (!searches.length) return [];
  const results = await Promise.allSettled(searches);
  const successful = results.filter((result) => result.status === 'fulfilled');
  if (!successful.length) throw new Error('Book catalogs unavailable');
  return successful.flatMap((result) => result.value);
}

async function searchScreenPeople(type, query, headers) {
  const base = 'https://api.themoviedb.org/3';
  const term = bookText(query);
  if (term.length < 4) return [];
  const { results } = await getJSON(`${base}/search/person?${new URLSearchParams({ query })}`, headers);
  const people = results.filter(({ name, id }) => Number.isInteger(id) && name &&
    (bookText(name).startsWith(term) || bookText(name).endsWith(` ${term}`))).slice(0, 2);
  const job = type === 'movie' ? 'Director' : 'Creator';
  const credits = await Promise.allSettled(people.map(async ({ id, name }) => {
    const { crew } = await cached(`tmdb-credits:${id}`, () => getJSON(`${base}/person/${id}/combined_credits`, headers));
    return (crew ?? []).filter((item) => item.media_type === type && item.job === job)
      .sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0))
      .slice(0, 8).map((item) => ({ ...item, creator: name }));
  }));
  return credits.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
}

async function searchScreen(type, query, token, includePeople = false) {
  const base = 'https://api.themoviedb.org/3';
  const headers = { Authorization: `Bearer ${token}` };
  const imdb = query.match(/^(?:https?:\/\/(?:www\.)?imdb\.com\/title\/)?(tt\d{7,12})(?:[/?#].*)?$/i);
  if (imdb) {
    const result = await getJSON(`${base}/find/${imdb[1].toLowerCase()}?external_source=imdb_id`, headers);
    return Promise.all((result[`${type}_results`] ?? []).map(({ id }) =>
      cached(`screen-details:${type}:${id}`, () => screenDetails(type, String(id), token), 86_400_000)));
  }
  const dated = query.match(/^(.+?)[ ,]+(?:\((\d{4})\)|(\d{4}))$/);
  const title = dated ? dated[1] : query;
  const url = new URL(`${base}/search/${type}`);
  url.searchParams.set('query', title);
  if (dated) url.searchParams.set(type === 'movie' ? 'primary_release_year' : 'first_air_date_year', dated[2] ?? dated[3]);
  let [{ results }, { genres }, people] = await Promise.all([
    getJSON(url, headers),
    cached(`genres:${type}`, () => getJSON(`${base}/genre/${type}/list`, headers), 86_400_000)
      .catch(() => ({ genres: [] })),
    includePeople && !dated ? searchScreenPeople(type, title, headers).catch(() => []) : [],
  ]);
  if (dated && !results.length) {
    url.search = new URLSearchParams({ query }).toString();
    ({ results } = await getJSON(url, headers));
  }
  const names = new Map(genres.map(({ id, name }) => [id, name]));
  const exact = (item) => [item.title, item.name, item.original_title, item.original_name]
    .some((name) => name && bookText(name) === bookText(title));
  const ranked = [...results.filter(exact), ...people, ...results.filter((item) => !exact(item))];
  const unique = new Map();
  for (const item of ranked) if (!unique.has(item.id)) unique.set(item.id, item);
  return [...unique.values()].map((item) => ({
    id: String(item.id),
    provider: 'tmdb',
    title: item.title ?? item.name,
    creator: item.creator,
    year: Number((item.release_date ?? item.first_air_date)?.slice(0, 4)) || undefined,
    cover: /^\/[a-z0-9_.-]+$/i.test(item.poster_path ?? '')
      ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : '',
    genres: (item.genre_ids ?? []).map((id) => names.get(id)).filter(Boolean),
  }));
}

export function tmdbKeywordNames(type, data) {
  const keywords = type === 'tv' ? data?.results : data?.keywords;
  if (!Array.isArray(keywords)) return undefined;
  return [...new Set(keywords.map((keyword) => keyword?.name)
    .filter((name) => typeof name === 'string' && name.trim() && name.length <= 160)
    .map((name) => name.trim()))].slice(0, 500);
}

async function screenDetails(type, id, token) {
  const url = new URL(`https://api.themoviedb.org/3/${type}/${id}`);
  url.searchParams.set('append_to_response', type === 'movie' ? 'credits,release_dates,keywords' : 'keywords');
  const item = await getJSON(url, { Authorization: `Bearer ${token}` });
  const people = type === 'movie'
    ? (item.credits?.crew ?? []).filter(({ job }) => job === 'Director')
    : item.created_by ?? [];
  return {
    id,
    provider: 'tmdb',
    title: item.title ?? item.name,
    synopsis: item.overview,
    creator: [...new Set(people.map(({ name }) => name).filter(Boolean))].join(', '),
    theatricalYears: [...new Set((item.release_dates?.results ?? []).flatMap(({ release_dates }) =>
      release_dates.filter(({ type }) => type === 2 || type === 3)
        .map(({ release_date }) => Number(release_date?.slice(0, 4))).filter(Boolean)))],
    year: Number((item.release_date ?? item.first_air_date)?.slice(0, 4)) || undefined,
    cover: /^\/[a-z0-9_.-]+$/i.test(item.poster_path ?? '')
      ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : '',
    genres: (item.genres ?? []).map(({ name }) => name).filter(Boolean),
    tmdbKeywords: tmdbKeywordNames(type, item.keywords),
    seasons: type === 'tv' ? (item.seasons ?? [])
      .filter(({ season_number }) => Number.isInteger(season_number) && season_number >= 0 && season_number <= 1000)
      .slice(0, 500)
      .map(({ season_number, name, episode_count }) => ({
        number: season_number,
        title: typeof name === 'string' ? name.slice(0, 160) : '',
        episodes: Number.isInteger(episode_count) && episode_count >= 0 ? episode_count : undefined,
      })) : undefined,
  };
}

async function resolveScreenDetails({ type, title, year, creator, catalog }, token) {
  const getDetails = (id) => cached(`screen-details:${type}:${id}`,
    () => screenDetails(type, id, token), 86_400_000);
  let details;
  if (catalog?.provider === 'tmdb' && /^\d{1,12}$/.test(catalog.id)) {
    details = await getDetails(String(catalog.id));
  } else {
    const releaseYear = Number(year);
    const names = new Set((creator ?? '').split(',').map(bookText).filter(Boolean));
    const years = type === 'movie' && releaseYear && names.size ? [releaseYear, releaseYear - 1] : [releaseYear];
    const searches = await Promise.all(years.map((candidateYear) => {
      const query = candidateYear ? `${title} (${candidateYear})` : title;
      return cached(`${type}:${query.toLowerCase()}`, () => searchScreen(type, query, token));
    }));
    const candidates = new Map(searches.flat()
      .filter((match) => bookText(match.title) === bookText(title) && (!releaseYear || years.includes(match.year)))
      .map((match) => [match.id, match]));
    if (!candidates.size || (!names.size && candidates.size !== 1) || candidates.size > 10) return null;
    const verified = (await Promise.all([...candidates.keys()].map(getDetails))).filter((match) =>
      (!names.size || match.creator.split(',').map(bookText).some((name) => names.has(name))) &&
      (!releaseYear || match.year === releaseYear || match.theatricalYears.includes(releaseYear)));
    if (verified.length !== 1) return null;
    [details] = verified;
  }
  return details;
}

export async function screenGenresForEntry(entry, token) {
  const details = await resolveScreenDetails(entry, token);
  if (!details || (!details.genres.length && !details.tmdbKeywords?.length)) return null;
  return {
    catalog: { provider: 'tmdb', id: details.id },
    catalogGenres: details.genres.length ? [...new Set(details.genres)] : undefined,
    tmdbKeywords: details.tmdbKeywords,
  };
}

function synopsisText(value) {
  const text = typeof value === 'string' ? value : value?.value;
  return typeof text === 'string' ? text.replace(/<\/?(?:p|br|div|li|ul|ol)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '').trim().slice(0, 8000) : '';
}

async function bookSynopsis(params, title) {
  let work = params.get('work');
  let volume = params.get('volume');
  const key = process.env.GOOGLE_BOOKS_API_KEY;
  if (!/^\/works\/OL\d+W$/.test(work ?? '')) work = undefined;
  if (!key || !/^[\w-]{1,80}$/.test(volume ?? '')) volume = undefined;
  const author = params.get('creator') ?? '';
  const isbn = isbn13(params.get('isbn'));
  const authorNames = new Set(author.split(',').map(bookText).filter(Boolean));
  const sameBook = (match) => (isbn && match.isbn === isbn) ||
    (bookText(match.title) === bookText(title) &&
      (match.creator ?? '').split(',').some((name) => authorNames.has(bookText(name))));
  if (!work && !volume && (isbn || authorNames.size)) {
    const matches = await searchBooks(isbn || title, null, false);
    const works = matches.filter((match) => match.provider === 'openlibrary' && sameBook(match));
    const volumes = matches.filter((match) => match.provider === 'googlebooks' && sameBook(match));
    if (works.length === 1) work = works[0].id;
    if (volumes.length === 1) volume = volumes[0].id;
  }
  const linked = await Promise.allSettled([
    work ? getWork(work).then((data) => synopsisText(data.description)) : '',
    volume ? getVolumeInfo(volume, key).then((data) => synopsisText(data?.description)) : '',
  ]);
  const description = linked.find((result) => result.status === 'fulfilled' && result.value)?.value;
  if (description) return description;

  const fallback = await Promise.allSettled([
    work ? cached(`edition-synopsis:${work}`, async () => {
      const data = await getJSON(`https://openlibrary.org${work}/editions.json?limit=8`, libraryHeaders());
      return (data.entries ?? []).map(({ description }) => synopsisText(description)).find(Boolean) ?? '';
    }) : '',
    key && (isbn || authorNames.size) ? cached(`google-synopsis:${isbn || title}:${author}`, async () => {
      const matches = await searchGoogleBooks(isbn || title, key, author);
      const exact = matches.filter(sameBook);
      const summary = exact.find((match) => match.synopsis)?.synopsis;
      if (summary) return summary;
      const candidate = exact.find((match) => match.id !== volume);
      return candidate ? synopsisText((await getVolumeInfo(candidate.id, key))?.description) : '';
    }) : '',
  ]);
  return fallback.find((result) => result.status === 'fulfilled' && result.value)?.value ?? '';
}

export const releaseGroupId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
let nextMusicBrainzRequest = 0;

async function musicBrainzReleases(type, query, id) {
  const releaseKinds = type === 'album' ? ['Album', 'EP'] : ['Single'];
  const url = new URL(`https://musicbrainz.org/ws/2/release-group${id ? '/' + id : ''}`);
  url.searchParams.set('fmt', 'json');
  if (id) url.searchParams.set('inc', 'artist-credits+genres');
  else {
    const [title, artist] = query.split(/\s+by\s+/i, 2).map(bookText);
    const words = title.split(' ').filter(Boolean);
    if (!words.length) return [];
    const last = words.pop();
    const prefix = last.length >= 2 ? [...words, `${last}*`].join(' AND ') : '';
    const kinds = releaseKinds.map((kind) => `primarytype:${kind.toLowerCase()}`).join(' OR ');
    const titleMatch = `releasegroup:"${title}"${prefix ? ` OR releasegroup:(${prefix})` : ''}`;
    const artistMatch = artist ? '' : ` OR artist:"${title}"${prefix ? ` OR artist:(${prefix})` : ''}`;
    url.searchParams.set('query', `(${titleMatch}${artistMatch}) AND (${kinds})${artist ? ` AND artist:"${artist}"` : ''}`);
    url.searchParams.set('limit', '12');
  }
  const data = await cached(url.href, async () => {
    const now = Date.now();
    const start = Math.max(now, nextMusicBrainzRequest);
    nextMusicBrainzRequest = start + 1500;
    if (start > now) await new Promise((resolve) => setTimeout(resolve, start - now));
    return getJSON(url, { 'User-Agent': 'ScrapBOOK/1.0' });
  });
  return (id ? [data] : data['release-groups'] ?? []).filter((item) =>
    releaseGroupId.test(item.id) && item.title && releaseKinds.includes(item['primary-type']))
    .map((item) => {
      const creator = (item['artist-credit'] ?? []).map((credit) => credit.name + (credit.joinphrase ?? '')).join('');
      const date = item['first-release-date'];
      return {
        provider: 'musicbrainz', id: item.id, title: item.title, creator, releaseKind: item['primary-type'],
        year: Number(date?.slice(0, 4)) || undefined,
        cover: `https://coverartarchive.org/release-group/${item.id}/front-500`,
        genres: (item.genres ?? []).filter(({ count }) => count > 0).map(({ name }) => name),
      };
    });
}

export async function searchITunes(type, query, id) {
  const url = new URL(`https://itunes.apple.com/${id ? 'lookup' : 'search'}`);
  const album = type === 'album';
  url.search = new URLSearchParams(id ? { id } : {
    term: query, media: 'music', entity: album ? 'album' : 'song', limit: album ? '100' : '60',
  });
  const { results } = await cached(url.href, () => getJSON(url));
  return results.filter((item) => album
    ? item.wrapperType === 'collection' && !/\s[-–—]\s+single$/i.test(item.collectionName ?? '') &&
      item.collectionType?.toLowerCase() !== 'single'
    : item.kind === 'song')
    .map((item) => ({
      provider: 'itunes',
      type,
      releaseKind: album ? (/\s[-–—]\s+ep$/i.test(item.collectionName ?? '') ? 'EP' : 'Album') : 'Single',
      releaseDate: item.releaseDate?.slice(0, 10),
      trackCount: album ? item.trackCount : undefined,
      collectionName: album ? undefined : item.collectionName,
      id: String(album ? item.collectionId : item.trackId),
      title: album ? item.collectionName : item.trackName,
      creator: item.artistName,
      year: Number(item.releaseDate?.slice(0, 4)) || undefined,
      cover: item.artworkUrl100 ?? '',
      genres: item.primaryGenreName ? [item.primaryGenreName] : [],
    })).filter(({ id, title }) => /^\d{1,12}$/.test(id) && title);
}

async function musicMatches(type, query, id) {
  if (id && releaseGroupId.test(id)) return musicBrainzReleases(type, query, id);
  const [appleResult, musicBrainzResult] = await Promise.allSettled([
    searchITunes(type, query, id),
    id ? [] : musicBrainzReleases(type, query),
  ]);
  if (appleResult.status === 'rejected' && (id || musicBrainzResult.status === 'rejected')) {
    throw appleResult.reason;
  }
  const matches = appleResult.status === 'fulfilled' ? appleResult.value : [];
  if (id) return matches;
  const [titleQuery, artistQuery] = query.split(/\s+by\s+/i, 2).map(bookText);
  const term = titleQuery;
  const words = term.split(' ').filter(Boolean);
  const rank = ({ title, creator }) => {
    const name = bookText(title.replace(/\s[-–—]\s+ep$/i, ''));
    const artist = bookText(creator ?? '');
    if (artistQuery && !artist.startsWith(artistQuery)) return 0;
    if (name === term || `${name} ${artist}` === term || `${artist} ${name}` === term) return 4;
    if (name.startsWith(term)) return 3;
    if (artist === term) return 2;
    return words.length && words.every((word) => `${name} ${artist}`.includes(word)) ? 1 : 0;
  };
  matches.sort((a, b) => rank(b) - rank(a));
  const unique = new Map();
  for (const match of matches) {
    const key = `${bookText(match.title)}|${bookText(match.creator ?? '')}|${match.year ?? ''}`;
    if (!unique.has(key)) unique.set(key, match);
  }
  const apple = [...unique.values()];
  const extra = musicBrainzResult.status === 'fulfilled' ? musicBrainzResult.value : [];
  const appleKeys = new Set(apple.map(({ title, creator }) => `${bookText(title)}|${bookText(creator ?? '')}`));
  const ranked = [...extra.filter(({ title, creator }) => !appleKeys.has(`${bookText(title)}|${bookText(creator ?? '')}`)), ...apple]
    .sort((a, b) => rank(b) - rank(a) || (rank(a) >= 3 ? (b.year ?? 0) - (a.year ?? 0) : 0));
  const relevant = ranked.filter((match) => rank(match) > 0);
  return (relevant.length ? relevant : ranked).slice(0, 15);
}

export async function lookupMedia(request, params, respond, searchPrivate) {
  if (request.method !== 'GET') return respond(405, { error: 'Use GET for title lookup.' });
  const type = params.get('type');
  const query = params.get('q')?.trim();
  let id = params.get('id');
  const music = ['album', 'single'].includes(type);
  if (id === null && music && query) {
    const link = URL.canParse(query) ? new URL(query) : null;
    if (link?.protocol === 'https:' && ['music.apple.com', 'itunes.apple.com'].includes(link.hostname)) {
      const releaseId = link.pathname.match(/\/album\/(?:[^/]+\/)?(?:id)?(\d{1,12})\/?$/)?.[1];
      const trackId = (releaseId && link.searchParams.get('i')) ||
        link.pathname.match(/\/song\/(?:[^/]+\/)?(?:id)?(\d{1,12})\/?$/)?.[1];
      id = (type === 'album' ? releaseId : trackId) ?? null;
    }
  }
  const synopsisView = params.get('view') === 'synopsis';
  if (id !== null && ((!music && !['movie', 'tv'].includes(type)) ||
      (!/^\d{1,12}$/.test(id) && !(music && releaseGroupId.test(id))))) {
    return respond(400, { error: 'Invalid catalog ID.' });
  }
  if (id === null && ((!music && !['book', 'movie', 'tv'].includes(type)) || !query ||
      query.length < (synopsisView ? 1 : 2) || query.length > (synopsisView ? 500 : 180))) {
    return respond(400, { error: 'Enter a title or ISBN between 2 and 180 characters.' });
  }
  const provider = ['openlibrary', 'googlebooks'].includes(params.get('provider')) ? params.get('provider') : null;
  const autocomplete = provider === 'openlibrary' && params.get('autocomplete') === '1';
  if (type === 'book' && provider === 'googlebooks' && !process.env.GOOGLE_BOOKS_API_KEY) {
    return respond(503, { error: 'Google Books search needs a configured API key.' });
  }
  const work = params.get('work');
  const volume = params.get('volume');
  const token = process.env.TMDB_READ_TOKEN;
  if (['movie', 'tv'].includes(type) && !token) {
    return respond(503, { error: 'Movie and TV lookup needs a TMDB read token. You can still enter genres manually.' });
  }
  try {
    if (music) {
      return respond(200, { matches: await musicMatches(type, query, id) });
    }
    if (synopsisView) {
      const synopsis = type === 'book' ? await bookSynopsis(params, query) : synopsisText(
        (await resolveScreenDetails({
          type, title: query, year: params.get('year'), creator: params.get('creator'),
          catalog: id ? { provider: 'tmdb', id } : undefined,
        }, token))?.synopsis);
      return respond(200, { synopsis });
    }
    if (id) {
      const match = await cached(`screen-details:${type}:${id}`, () => screenDetails(type, id, token), 86_400_000);
      return respond(200, { matches: [match] });
    }
    let matches;
    if (type === 'book' && searchPrivate && provider !== 'googlebooks') {
      const [privateResults, external] = await Promise.allSettled([
        searchPrivate(query), searchBooks(query, provider, autocomplete),
      ]);
      const saved = privateResults.status === 'fulfilled' ? privateResults.value : [];
      if (external.status === 'rejected' && !saved.length) throw external.reason;
      matches = [...saved, ...(external.status === 'fulfilled' ? external.value : [])];
    } else {
      matches = type === 'book' ? await searchBooks(query, provider, autocomplete) :
        await cached(`${type}:suggest:${query.toLowerCase()}`, () => searchScreen(type, query, token, true));
    }
    if (type !== 'book') return respond(200, { matches });
    const enriched = combineBookGenres(matches);
    const selected = enriched.find((item) =>
      (work && item.genreEvidence?.openlibrary?.id === work) ||
      (volume && item.genreEvidence?.googlebooks?.id === volume));
    if (selected) {
      const library = selected.genreEvidence.openlibrary;
      const google = selected.genreEvidence.googlebooks;
      const googleKey = process.env.GOOGLE_BOOKS_API_KEY;
      const details = [];
      if (library && /^\/works\/OL\d+W$/.test(library.id) &&
          !bookGenreTags({ openlibrary: library }).some((genre) => !/^(fiction|nonfiction)$/i.test(genre))) {
        details.push(['openlibrary', library.id, getWork(library.id).then((data) => sourceLabels(data.subjects))]);
      }
      if (google && googleKey && /^[\w-]{1,80}$/.test(google.id)) {
        details.push(['googlebooks', google.id, getVolumeInfo(google.id, googleKey).then((data) => sourceLabels(data?.categories))]);
      }
      await Promise.all(details.map(async ([source, id, promise]) => {
        const labels = await promise.catch(() => []);
        for (const match of enriched.filter((item) => item.genreEvidence?.[source]?.id === id)) {
          const original = match.genreEvidence[source];
          match.genreEvidence[source] = { id, labels: sourceLabels([...original.labels, ...labels]) };
          match.catalogGenres = bookGenreTags(match.genreEvidence);
        }
      }));
    }
    return respond(200, { matches: enriched });
  } catch {
    return respond(502, { error: 'The catalog is unavailable. Try again or enter genres manually.' });
  }
}

