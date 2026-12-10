import { bookText } from './book-catalog.mjs';

const genreRules = [
  ['Cozy Mystery', /co[sz]y.*myster|myster.*co[sz]y/],
  ['Crime Fiction', /crime fiction|police procedural|detective and mystery/],
  ['Psychological Thriller', /psychological.*thriller|thriller.*psychological|thrillers psychological/],
  ['Legal Thriller', /legal thriller|thrillers legal/],
  ['Historical Mystery', /historical mystery|mystery.*historical/],
  ['Historical Romance', /historical romance|romance historical/],
  ['Contemporary Romance', /contemporary romance|romance contemporary/],
  ['Romantic Comedy', /romantic comedy|rom com/],
  ['Romantasy', /romantasy|romantic fantasy|fantasy romance|romance fantasy/],
  ['Epic Fantasy', /epic fantasy|high fantasy|fantasy epic/],
  ['Urban Fantasy', /urban fantasy|fantasy urban/],
  ['Dark Fantasy', /dark fantasy|fantasy dark/],
  ['Magical Realism', /magi[cc].*realism/],
  ['Dystopian Fiction', /dystopi/],
  ['Space Opera', /space opera/],
  ['Cyberpunk', /cyberpunk/],
  ['Gothic Fiction', /gothic/],
  ['Supernatural Horror', /supernatural horror|horror supernatural/],
  ['Short Stories', /short stor/],
  ['Coming-of-Age Fiction', /coming of age|bildungsroman/],
  ['Western', /western fiction|western stories|fiction westerns/],
  ['Adventure', /adventure fiction|adventure stor|action adventure/],
  ['Satire', /satire|satirical fiction/],
  ['Humor', /humorous fiction|comic fiction|fiction humorous/],
  ['Folklore', /folklore|folk tales/],
  ['Fairy Tales', /fairy tales/],
  ['Science Fiction', /science fiction|sci fi/],
  ['Fantasy', /fantasy/],
  ['Mystery', /myster|detective/],
  ['Thriller', /thriller|suspense/],
  ['Romance', /romance/],
  ['Horror', /horror/],
  ['Historical Fiction', /historical fiction|^fiction historical(?: general)?$/],
  ['Literary Fiction', /literary fiction|^fiction literary$/],
  ['Women’s Fiction', /women s fiction|^fiction women(?: general)?$/],
  ['Memoir', /memoir|autobiograph/],
  ['Biography', /biograph/],
  ['Poetry', /poetry/],
  ['Graphic Novel', /graphic novel|comic books|comics graphic novels/],
  ['True Crime', /true crime/],
  ['Nonfiction', /non fiction|nonfiction/],
];

export const knownBookGenreKeys = new Set(['fiction', ...genreRules.map(([label]) => bookText(label))]);

export function sourceLabels(labels) {
  return [...new Set((Array.isArray(labels) ? labels : [])
    .filter((label) => typeof label === 'string' && label.trim())
    .map((label) => label.trim()))];
}

export function bookGenreTags({ openlibrary, googlebooks } = {}) {
  const google = googlebooks?.labels ?? [];
  const topics = [...google, ...(openlibrary?.labels ?? [])].map(bookText);
  const known = genreRules.filter(([, pattern]) => topics.some((topic) => pattern.test(topic)))
    .map(([genre]) => genre);
  const additional = google.flatMap((label) => label.split('/').map((part) => part.trim())
    .filter((part) => {
      const key = bookText(part);
      if (!key || key === 'general') return false;
      if (key === 'fiction') return true;
      const canonical = genreRules.some(([, pattern]) => pattern.test(key));
      const redundant = known.some((genre) => ` ${bookText(genre)} `.includes(` ${key} `));
      return !canonical && !redundant;
    }));
  const combined = [...known, ...additional];
  if (topics.some((topic) => /^fiction(?: general)?$/.test(topic))) combined.push('Fiction');
  return [...new Map(combined.map((label) => [bookText(label), label])).values()];
}

export function withCatalogGenres(entry) {
  return entry?.type === 'book' ? { ...entry, catalogGenres: bookGenreTags(entry.genreEvidence) } : entry;
}

export function combineBookGenres(matches) {
  return matches.map((book) => {
    const providers = ['openlibrary', 'googlebooks'].filter((provider) => provider !== book.provider);
    const author = bookText(book.creator ?? '');
    const title = bookText(book.title);
    const genreEvidence = { ...book.genreEvidence };
    for (const provider of providers) {
      const candidates = matches.filter((candidate) => candidate.provider === provider);
      const peer = candidates.find((candidate) => book.isbn && book.isbn === candidate.isbn) ??
        candidates.find((candidate) => author && author === bookText(candidate.creator ?? '') &&
          title === bookText(candidate.title) && (!book.isbn || !candidate.isbn));
      const source = peer?.genreEvidence?.[provider];
      if (source) {
        const earlier = genreEvidence[provider];
        genreEvidence[provider] = earlier?.id === source.id
          ? { id: source.id, labels: sourceLabels([...earlier.labels, ...source.labels]) } : source;
      }
    }
    return { ...book, genreEvidence, genres: book.genres ?? [], catalogGenres: bookGenreTags(genreEvidence) };
  });
}
