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
const rightGrid = $('#rightCardGrid');
const collection = $('.collection');
const dialog = $('#entryDialog');
const form = $('#entryForm');
const bookSection = $('#bookSection');
const sections = Array.from(bookSection.options, ({ value, text }) => ({ value, text }));
const search = $('#search');
const coverFeedback = $('#coverFeedback');
let pastedCover = '';
let coverReadVersion = 0;
let active = 'all';
let leftPageCapacity = 8;
const previousPage = $('#previousPage');
const nextPage = $('#nextPage');
let items = [];
let storageMode = 'loading';
let clerk;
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

async function entriesFetch(path = '/api/entries', options = {}) {
  const headers = new Headers(options.headers);
  if (clerk) {
    const token = await clerk.session?.getToken();
    if (!token) throw new Error('Sign in first');
    headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(path, { ...options, headers });
}

function postEntry(entry) {
  return entriesFetch('/api/entries', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entry),
  });
}

async function loadEntries() {
  try {
    const response = await entriesFetch();
    if (response.status === 401 || response.status === 403) {
      storageMode = 'unavailable';
      items = [];
      storageStatus.textContent = response.status === 403
        ? 'This journal is only available to its owner.'
        : 'Your session could not be verified. Sign in again.';
      return;
    }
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
      const refreshed = await entriesFetch();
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

function ratingStars(rating) {
  const full = Math.floor(rating);
  const half = rating % 1 === 0.5;
  return '★'.repeat(full) + (half ? '<span class="half-star">☆</span>' : '') +
    '☆'.repeat(5 - Math.ceil(rating));
}

function card(entry) {
  const [, label, icon] = types[entry.type];
  const url = coverURL(entry.cover);
  const music = ['album', 'single'].includes(entry.type);
  return `<article class="media-card">
    <button type="button" class="cover open-entry ${music ? 'music' : ''}" data-entry-id="${escapeHTML(entry.id)}" aria-label="View details for ${escapeHTML(entry.title)}" style="--card:${/^#[0-9a-f]{6}$/i.test(entry.color) ? entry.color : '#687e75'}">
      <span class="cover-icon" aria-hidden="true">${icon}</span>
      ${url ? `<img src="${escapeHTML(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
    </button>
    <button class="delete" data-id="${escapeHTML(entry.id)}" aria-label="Delete ${escapeHTML(entry.title)}">×</button>
    <div class="card-body">
      <div class="stars" role="img" aria-label="${entry.rating} out of 5 stars">${ratingStars(entry.rating)}</div>
      <h3>${escapeHTML(entry.title)}</h3>
      <p class="media-format">${label}</p>
    </div>
  </article>`;
}

function render() {
  const term = search.value.trim().toLowerCase();
  const sort = $('#sort').value;
  const shown = items.filter((entry) =>
    (active === 'all' || entry.type === active ||
      (active === 'current' && entry.status === 'In progress')) &&
    [entry.title, entry.creator, entry.note, entry.format].join(' ').toLowerCase().includes(term)
  );
  shown.sort((a, b) => {
    if (sort === 'rating') return b.rating - a.rating;
    if (sort === 'title') return a.title.localeCompare(b.title);
    return sort === 'recent' ? b.date - a.date : a.date - b.date;
  });

  const middle = leftPageCapacity;
  grid.innerHTML = shown.slice(0, middle).map(card).join('');
  rightGrid.innerHTML = shown.slice(middle).map(card).join('');
  grid.scrollTop = 0;
  rightGrid.scrollTop = 0;
  const sectionIndex = sections.findIndex(({ value }) => value === active);
  previousPage.disabled = sectionIndex === 0;
  nextPage.disabled = sectionIndex === sections.length - 1;
  $('#leftPageNumber').textContent = sectionIndex * 2 + 1;
  $('#rightPageNumber').textContent = sectionIndex * 2 + 2;
  $('#empty').hidden = shown.length > 0;
  $('#empty').textContent = term ? 'No matching entries.' :
    active === 'current' ? 'Nothing in progress yet.' : 'Nothing pasted here yet.';
  $('#sectionTitle').textContent = sections[sectionIndex].text;
  bookSection.value = active;
}

new ResizeObserver(() => {
  if (!grid.clientWidth) return;
  const style = getComputedStyle(grid);
  const columns = style.gridTemplateColumns.trim().split(/\s+/).length;
  const rows = Number(style.getPropertyValue('--journal-rows'));
  const capacity = Math.max(1, columns * rows);
  if (capacity !== leftPageCapacity) {
    leftPageCapacity = capacity;
    render();
  }
}).observe(grid);

bookSection.addEventListener('change', () => {
  active = bookSection.value;
  search.value = '';
  render();
});
search.addEventListener('input', render);
$('#sort').addEventListener('change', render);

function turnPage(direction) {
  const trigger = direction > 0 ? nextPage : previousPage;
  if (trigger.disabled) return;
  const sectionIndex = sections.findIndex(({ value }) => value === active);
  active = sections[sectionIndex + direction].value;
  search.value = '';
  render();
  if (trigger.disabled) (direction > 0 ? previousPage : nextPage).focus();
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.querySelectorAll('.book-leaf').forEach((leaf) =>
      leaf.getAnimations().forEach((animation) => animation.cancel())
    );
    const leaf = $(direction > 0 ? '.right-leaf' : '.left-leaf');
    leaf.animate([
      { transform: `perspective(1400px) rotateY(${direction * -67}deg)`, filter: 'brightness(.82)' },
      { transform: 'perspective(1400px) rotateY(0deg)', filter: 'brightness(1)' },
    ], { duration: 420, easing: 'cubic-bezier(.2,.75,.3,1)' });
  }
}

previousPage.addEventListener('click', () => turnPage(-1));
nextPage.addEventListener('click', () => turnPage(1));
for (const button of document.querySelectorAll('#addTop, .add-empty')) {
  button.addEventListener('click', () => {
    if (!['browser', 'neon'].includes(storageMode)) return;
    form.reset();
    pastedCover = '';
    coverReadVersion++;
    coverFeedback.hidden = true;
    $('.submit').disabled = false;
    $('#saveError').hidden = true;
    if (active === 'current') form.elements.status.value = 'In progress';
    if (types[active]) form.elements.type.value = active;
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
collection.addEventListener('error', (event) => {
  if (event.target instanceof HTMLImageElement) event.target.remove();
}, true);

function showDetails(entry) {
  $('#detailsTitle').textContent = entry.title;
  const logged = new Date(entry.date);
  const fields = [
    ['Type', types[entry.type][1]],
    ['Rating', `${entry.rating} out of 5`],
    [{ book: 'Author', movie: 'Director', tv: 'Creator', album: 'Artist', single: 'Artist' }[entry.type], entry.creator],
    ['Release year', entry.year],
    ['Format', entry.format],
    ['Status', entry.status],
    ['Logged', Number.isFinite(logged.getTime()) ? logged.toLocaleDateString() : ''],
    ['Notes', entry.note],
  ];
  $('#detailsFields').innerHTML = fields.filter(([, value]) => value).map(([label, value]) =>
    `<dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd>`
  ).join('');
  $('#detailsDialog').showModal();
}

collection.addEventListener('click', (event) => {
  const tile = event.target.closest('.media-card');
  if (!tile || event.target.closest('.delete')) return;
  const id = tile.querySelector('.open-entry').dataset.entryId;
  const entry = items.find((item) => String(item.id) === id);
  if (entry) showDetails(entry);
});

collection.addEventListener('click', async (event) => {
  const button = event.target.closest('.delete');
  if (!button || !['browser', 'neon'].includes(storageMode) ||
      !confirm('Peel this one out of the scrapbook?')) return;
  button.disabled = true;
  try {
    if (storageMode === 'neon') {
      const response = await entriesFetch(`/api/entries?id=${encodeURIComponent(button.dataset.id)}`, {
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
  if (active === 'current' && entry.status !== 'In progress') active = entry.type;
  if (types[active]) active = entry.type;
  dialog.close();
  render();
});

storageStatus.textContent = 'Loading your scrapbook…';
function loadClerkScript(src, key) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.crossOrigin = 'anonymous';
    if (key) script.dataset.clerkPublishableKey = key;
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
}

async function start() {
  try {
    const response = await fetch('/api/auth-config');
    if (!response.ok) throw new Error('Could not load sign-in settings');
    const config = await response.json();
    if (config.enabled) {
      if (!config.publishableKey) throw new Error('Clerk setup is incomplete');
      const encodedHost = config.publishableKey.replace(/^pk_(test|live)_/, '');
      const domain = atob(encodedHost).replace(/\$$/, '');
      if (!/^[\w-]+(?:\.[\w-]+)+$/.test(domain)) throw new Error('Invalid Clerk domain');
      await Promise.all([
        loadClerkScript(`https://${domain}/npm/@clerk/ui@1/dist/ui.browser.js`),
        loadClerkScript(`https://${domain}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`, config.publishableKey),
      ]);
      clerk = window.Clerk;
      await clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });

      if (!clerk.session) {
        $('.desk').hidden = true;
        $('#addTop').hidden = true;
        const signIn = $('#clerkSignIn');
        signIn.hidden = false;
        clerk.mountSignIn($('#clerkSignInMount'), { routing: 'hash', forceRedirectUrl: '/' });
        return;
      }
      clerk.mountUserButton($('#clerkAccount'));
      const initialSessionId = clerk.session.id;
      clerk.addListener(({ session }) => {
        if (session?.id !== initialSessionId) location.reload();
      });
    }
    await loadEntries();
  } catch {
    storageMode = 'unavailable';
    storageStatus.textContent = 'Could not start sign-in. Check Clerk settings and reload.';
  }
}

start();
