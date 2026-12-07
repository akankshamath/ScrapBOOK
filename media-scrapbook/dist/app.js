const storageKey = 'little-scrapbook';
const types = {
  book: ['Books', 'Book', '▤'],
  movie: ['Movies', 'Movie', '◉'],
  tv: ['TV shows', 'TV show', 'TV'],
  album: ['Albums', 'Album', '♫'],
  single: ['Singles', 'Single', '♪'],
};
const $ = (selector) => document.querySelector(selector);
const grid = $('#cardGrid');
const dialog = $('#entryDialog');
const form = $('#entryForm');
const filters = [...document.querySelectorAll('.filter')];
const search = $('#search');
const coverFeedback = $('#coverFeedback');
let pastedCover = '';
let coverReadVersion = 0;
let active = 'all';
let items = [];
let storageMode = 'loading';
const storageStatus = $('#storageStatus');

try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  // The old examples used IDs 1–6. User-created entries used timestamps.
  if (Array.isArray(saved)) items = saved.filter(({ id }) => !(id >= 1 && id <= 6));
} catch (error) {
  console.error('Could not load the scrapbook', error);
}

function saveLocally(nextItems) {
  localStorage.setItem(storageKey, JSON.stringify(nextItems));
  items = nextItems;
}

function postEntry(entry) {
  return fetch('/api/entries', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entry),
  });
}

async function loadEntries() {
  try {
    const response = await fetch('/api/entries');
    const data = await response.json();
    if (response.status === 503 && data.code === 'neon_unconfigured') {
      storageMode = 'browser';
      storageStatus.textContent = 'Saved in this browser. Neon is not configured.';
      return;
    }
    if (!response.ok || !Array.isArray(data)) throw new Error('Database unavailable');

    const migrationKey = 'little-scrapbook-neon-imported';
    if (items.length && !localStorage.getItem(migrationKey)) {
      for (const entry of items) {
        if (!(await postEntry(entry)).ok) throw new Error('Import incomplete');
      }
      const refreshed = await fetch('/api/entries');
      if (!refreshed.ok) throw new Error('Could not reload imported entries');
      items = await refreshed.json();
      localStorage.setItem(migrationKey, 'yes');
    } else {
      items = data;
    }
    storageMode = 'neon';
    storageStatus.textContent = '';
  } catch {
    storageMode = 'unavailable';
    storageStatus.textContent = 'Could not load Neon entries. Reload to retry.';
  } finally {
    render();
  }
}

function escapeHTML(value = '') {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value).replace(/[&<>'"]/g, (character) => entities[character]);
}

function coverURL(value) {
  if (/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(value)) return value;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function card(entry) {
  const [, label, icon] = types[entry.type];
  const url = coverURL(entry.cover);
  const music = ['album', 'single'].includes(entry.type);
  const meta = [entry.creator, entry.year].filter(Boolean).map(escapeHTML).join(' · ');
  return `<article class="media-card">
    <div class="cover ${music ? 'music' : ''}" style="--card:${/^#[0-9a-f]{6}$/i.test(entry.color) ? entry.color : '#687e75'}">
      <span class="cover-icon" aria-hidden="true">${icon}</span>
      ${url ? `<img src="${escapeHTML(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
      <button class="delete" data-id="${escapeHTML(entry.id)}" aria-label="Delete ${escapeHTML(entry.title)}">×</button>
    </div>
    <div class="card-body">
      <div class="stars" role="img" aria-label="${entry.rating} out of 5 stars">${'★'.repeat(entry.rating)}${'☆'.repeat(5 - entry.rating)}</div>
      <p class="media-format">${label}${entry.format ? ` · ${escapeHTML(entry.format)}` : ''}</p>
      <h3>${escapeHTML(entry.title)}</h3>
      ${meta ? `<p class="meta">${meta}</p>` : ''}
      ${entry.note ? `<p class="note">${escapeHTML(entry.note)}</p>` : ''}
      <span class="status">${escapeHTML(entry.status)}</span>
    </div>
  </article>`;
}

function render() {
  const term = search.value.trim().toLowerCase();
  const sort = $('#sort').value;
  const shown = items.filter((entry) =>
    (active === 'all' || entry.type === active) &&
    [entry.title, entry.creator, entry.note, entry.format].join(' ').toLowerCase().includes(term)
  );
  shown.sort((a, b) => {
    if (sort === 'rating') return b.rating - a.rating;
    if (sort === 'title') return a.title.localeCompare(b.title);
    return b.date - a.date;
  });

  grid.innerHTML = shown.map(card).join('');
  $('#empty').hidden = shown.length > 0;
  $('#empty h3').textContent = term ? 'No matching entries.' : 'Nothing pasted here yet.';
  $('#totalCount').textContent = items.length;
  $('#sectionTitle').textContent = types[active]?.[0] ?? 'Everything';
  for (const button of filters) {
    const type = button.dataset.filter;
    button.classList.toggle('active', type === active);
    button.setAttribute('aria-pressed', String(type === active));
    button.querySelector('b').textContent = type === 'all'
      ? items.length : items.filter((entry) => entry.type === type).length;
  }
}

for (const button of filters) {
  button.addEventListener('click', () => {
    active = button.dataset.filter;
    render();
  });
}
search.addEventListener('input', render);
$('#sort').addEventListener('change', render);
for (const button of document.querySelectorAll('#addTop, .add-empty')) {
  button.addEventListener('click', () => {
    if (!['browser', 'neon'].includes(storageMode)) return;
    form.reset();
    pastedCover = '';
    coverReadVersion++;
    coverFeedback.hidden = true;
    $('.submit').disabled = false;
    $('#saveError').hidden = true;
    if (active !== 'all') form.elements.type.value = active;
    dialog.showModal();
  });
}
$('#coverPaste').addEventListener('paste', (event) => {
  event.preventDefault();
  const image = [...event.clipboardData.files].find((file) =>
    ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)
  );
  coverFeedback.hidden = false;
  if (!image || image.size > 1024 * 1024) {
    coverFeedback.textContent = image
      ? 'This image is over 1 MB. Try copying a smaller cover.'
      : 'No image found. Right-click the cover and choose “Copy Image” before pasting.';
    return;
  }

  const version = ++coverReadVersion;
  const reader = new FileReader();
  $('.submit').disabled = true;
  coverFeedback.textContent = 'Reading cover…';
  reader.addEventListener('loadend', () => {
    if (version !== coverReadVersion) return;
    $('.submit').disabled = false;
    if (typeof reader.result !== 'string') {
      coverFeedback.textContent = 'Couldn’t read the image. Try copying it again.';
      return;
    }
    pastedCover = reader.result;
    form.elements.cover.value = '';
    coverFeedback.textContent = 'Cover pasted. It will be saved with this entry.';
  });
  reader.readAsDataURL(image);
});
$('.close').addEventListener('click', () => dialog.close());
grid.addEventListener('error', (event) => {
  if (event.target instanceof HTMLImageElement) event.target.remove();
}, true);
grid.addEventListener('click', async (event) => {
  const button = event.target.closest('.delete');
  if (!button || !['browser', 'neon'].includes(storageMode) ||
      !confirm('Peel this one out of the scrapbook?')) return;
  button.disabled = true;
  try {
    if (storageMode === 'neon') {
      const response = await fetch(`/api/entries?id=${encodeURIComponent(button.dataset.id)}`, {
        method: 'DELETE',
      });
      if (!response.ok) throw new Error('Delete failed');
      items = items.filter((entry) => String(entry.id) !== button.dataset.id);
    } else {
      saveLocally(items.filter((entry) => String(entry.id) !== button.dataset.id));
    }
    render();
  } catch {
    button.disabled = false;
    alert('Couldn’t remove this entry. Try again.');
  }
});

form.elements.title.addEventListener('input', () => form.elements.title.setCustomValidity(''));
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if ($('.submit').disabled || !['browser', 'neon'].includes(storageMode)) return;
  const data = new FormData(form);
  const title = data.get('title').trim();
  if (!title) {
    form.elements.title.setCustomValidity('Enter a title.');
    form.elements.title.reportValidity();
    return;
  }

  const entry = {
    id: crypto.randomUUID(),
    date: Date.now(),
    type: data.get('type'),
    title,
    creator: data.get('creator').trim(),
    cover: coverURL(data.get('cover')) || pastedCover,
    format: data.get('format').trim(),
    year: data.get('year'),
    status: data.get('status'),
    note: data.get('note').trim(),
    rating: Number(data.get('rating')),
  };
  $('.submit').disabled = true;
  try {
    if (storageMode === 'neon') {
      const response = await postEntry(entry);
      if (!response.ok) throw new Error('Save failed');
      items = [...items, entry];
    } else {
      saveLocally([...items, entry]);
    }
  } catch {
    $('#saveError').hidden = false;
    return;
  } finally {
    $('.submit').disabled = false;
  }
  search.value = '';
  if (active !== 'all') active = entry.type;
  dialog.close();
  render();
});

storageStatus.textContent = 'Loading your scrapbook…';
loadEntries();
