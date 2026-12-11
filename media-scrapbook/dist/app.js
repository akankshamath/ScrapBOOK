const storageKey = 'little-scrapbook';
const types = {
  book: ['Books', 'Book', '▤'],
  movie: ['Movies', 'Movie', '◉'],
  tv: ['TV shows', 'TV show', 'TV'],
  album: ['Albums & EPs', 'Album / EP', '♫'],
  single: ['Singles', 'Single', '♪'],
};
const repeatStatus = new Map([['book', 'Re-read'], ['movie', 'Re-watch'], ['tv', 'Re-watch']]);
const repeatStatuses = new Set(repeatStatus.values());
const completedStatuses = new Set(['Finished', ...repeatStatuses]);
const ratedStatuses = new Set(['Finished', 'Re-watch']);
const $ = (selector) => document.querySelector(selector);
const grid = $('#cardGrid');
const rightGrid = $('#rightCardGrid');
const collection = $('.collection');
const dialog = $('#entryDialog');
const form = $('#entryForm');
const moreDetails = $('#entryMoreDetails');
const pendingStatusChanges = new Set();
const bookSection = $('#bookSection');
const sections = Array.from(bookSection.options, ({ value, text }) => ({ value, text }));
const pagesPath = '/api/entries?collection=pages';
const frontPagePath = '/api/entries?collection=front-page';
const frontPageKey = 'little-scrapbook-front-page';
const pagesKey = 'little-scrapbook-pages';
const pageForm = $('#pageForm');
const pageTitle = $('#pageTitle');
const renamePage = $('#renamePage');
let pages = [];
let renamingPage = false;
let savingPage = false;
const search = $('#search');
let pastedCover = '';
let editingEntry;
let savingEntry = false;
let detailedEntry;
let catalog;
let genreEvidence;
let catalogGenres = [];
let releaseKind;
let tmdbKeywords;
const autofilledGenreKeys = new Set();
let pendingBookGenres;
let pendingScreenDetails;
let selectedSeasons = [];
const seasonStatuses = ['Not started', 'In progress', 'Finished'];
const seasonControls = $('#seasonControls');
let bookLookupMessage = '';
let lookupVersion = 0;
let lookupTimer;
let suggestions = [];
let highlighted = -1;
const titleInput = form.elements.title;
const lookupPanel = $('#lookupPanel');
const lookupResults = $('#lookupResults');
const lookupStatus = $('#lookupStatus');
const lookupSourceToggle = $('#lookupSourceToggle');
let active = 'front';
let activeSectionKey = 'little-scrapbook-active-section';
let activeSectionLoaded = false;
let leftPageCapacity = 8;
const previousPage = $('#previousPage');
const nextPage = $('#nextPage');
let items = [];
let storageMode = 'loading';
let clerk;
const storageStatus = $('#storageStatus');
const journalStartup = $('#journalStartup');
const pastedCoverCache = new Map();
const coverRequests = new Set();
const queuedCovers = new Set();
let activeCoverRequests = 0;
const coverObserver = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    coverObserver.unobserve(target);
    const id = target.dataset.pastedCover;
    if (!coverRequests.has(id)) queuedCovers.add(id);
  }
  requestVisibleCovers();
}, { rootMargin: '120px' });
const recommendationStatus = $('#recommendationStatus');
const recommendationSections = new Map([
  ['for-you', 'book'], ['for-you-movies', 'movie'], ['for-you-tv', 'tv'], ['for-you-music', 'music'],
]);
const recommendationResults = new Map();
const recommendationPending = new Set();
let recommendationVersion = 0;
let recommendationDay = localRecommendationDay();

function localRecommendationDay() {
  const now = new Date();
  return Math.floor((now.getTime() - now.getTimezoneOffset() * 60_000) / 86_400_000);
}

function refreshRecommendationDay() {
  const day = localRecommendationDay();
  if (day === recommendationDay) return false;
  recommendationDay = day;
  invalidateRecommendations();
  return true;
}

function checkRecommendationDay() {
  if (refreshRecommendationDay() && recommendationSections.has(active)) render();
}

window.addEventListener('focus', checkRecommendationDay);
setInterval(checkRecommendationDay, 60_000);

try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  // The old examples used IDs 1–6. User-created entries used timestamps.
  if (Array.isArray(saved)) items = saved.filter(({ id }) => !(id >= 1 && id <= 6));
  const savedPages = JSON.parse(localStorage.getItem(pagesKey));
  if (Array.isArray(savedPages)) pages = savedPages;
} catch (error) {
  console.error('Could not load the scrapbook', error);
}

function saveLocally(nextItems) {
  localStorage.setItem(storageKey, JSON.stringify(nextItems));
  items = nextItems;
}

async function persistEntry(entry, original, { keepRecommendations = false } = {}) {
  let saved = entry;
  if (storageMode === 'neon') {
    const preserveCover = Boolean(original?.hasPastedCover && !entry.cover && sameEntryTitle(original, entry));
    const response = await postJSON('/api/entries', { ...entry, preserveCover }, original ? 'PATCH' : 'POST');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Couldn’t save this entry. Try again.');
    saved = result.entry ?? entry;
    const id = String(saved.id);
    const uploaded = entry.cover?.startsWith('data:image/');
    if (uploaded) pastedCoverCache.set(id, entry.cover);
    else if (!preserveCover) pastedCoverCache.delete(id);
    if (uploaded || preserveCover) saved = { ...saved, cover: '', hasPastedCover: true };
    else if (saved.hasPastedCover) saved = { ...saved, hasPastedCover: false };
  }
  const updated = original ? items.map((item) => item.id === original.id ? saved : item) : [...items, saved];
  if (storageMode === 'neon') items = updated;
  else saveLocally(updated);
  if (!keepRecommendations) invalidateRecommendations();
  return saved;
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
  return postJSON('/api/entries', entry);
}

function postJSON(path, data, method = 'POST') {
  return entriesFetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

const frontPageForm = $('#frontPageForm');
const frontPageFields = frontPageForm.querySelector('fieldset');
const frontPageStatus = $('#frontPageStatus');
const frontPageToolbar = $('#frontPageToolbar');
const frontPageReading = $('#frontPageReading');
const editFrontPage = $('#editFrontPage');
const editFrontText = $('#editFrontText');
const drawingCanvases = new Map([...document.querySelectorAll('.front-page-canvas')]
  .map((canvas) => [canvas.dataset.leaf, canvas]));
const stickerLayers = new Map([...document.querySelectorAll('.front-page-stickers')]
  .map((layer) => [layer.dataset.leaf, layer]));
let stickers = [];
let stickerLeaf = 'right';
let addingSticker = false;
const penColor = $('#frontPageInk');
const eraser = $('#frontPageEraser');
const brushSize = $('#frontPageSize');
const undoStroke = $('#undoFrontPageStroke');
let erasing = false;
const brushWidths = { pen: 4, eraser: 28 };
let frontPageEditing = false;
let frontTextEditing = false;
let strokes = [];
let pointCount = 0;
let drawingPointer;
let frontPageLoaded = false;
let frontPageLoading = false;
let frontPageSaving = false;

function drawLine({ leaf, color, erase, width }, from, to = from) {
  const drawingCanvas = drawingCanvases.get(leaf);
  const ink = drawingCanvas.getContext('2d');
  const [x, y] = [drawingCanvas.width / 1000, drawingCanvas.height / 1000];
  ink.strokeStyle = color;
  ink.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  ink.lineWidth = width ?? (erase ? 28 : 4);
  ink.lineCap = 'round';
  ink.beginPath();
  ink.moveTo(from[0] * x, from[1] * y);
  ink.lineTo(to[0] * x + (to === from ? 0.01 : 0), to[1] * y);
  ink.stroke();
}

function redrawFrontPage() {
  for (const canvas of drawingCanvases.values()) canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
  pointCount = 0;
  for (const stroke of strokes) {
    stroke.points.forEach((point, index) => drawLine(stroke, stroke.points[index - 1] ?? point, point));
    pointCount += stroke.points.length;
  }
  undoStroke.disabled = !strokes.length;
}

function updateFrontPageText() {
  const { title, owner, note } = frontPageForm.elements;
  $('#frontPageDisplayTitle').textContent = title.value.trim() || 'My media scrapbook';
  $('#frontPageDisplayOwner').textContent = owner.value.trim() ? 'This book belongs to ' + owner.value.trim() : '';
  $('#frontPageDisplayNote').textContent = note.value.trim();
}

function placeSticker(element, sticker) {
  element.style.left = `${sticker.x / 10}%`;
  element.style.top = `${sticker.y / 10}%`;
}

function renderStickers() {
  for (const [leaf, layer] of stickerLayers) {
    layer.replaceChildren(...stickers.filter((sticker) => sticker.leaf === leaf).map((sticker) => {
      const element = document.createElement('div');
      element.className = 'front-page-sticker';
      placeSticker(element, sticker);
      const image = document.createElement('img');
      image.src = sticker.image;
      image.alt = 'Pasted sticker';
      image.draggable = false;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', 'Remove sticker');
      remove.addEventListener('click', () => {
        if (frontPageSaving) return;
        stickers = stickers.filter((item) => item !== sticker);
        frontPageStatus.textContent = 'Unsaved changes';
        renderStickers();
      });
      let drag;
      image.addEventListener('pointerdown', (event) => {
        if (!frontPageEditing || frontPageSaving || event.button !== 0) return;
        const rect = image.getBoundingClientRect();
        drag = { id: event.pointerId, x: event.clientX - (rect.left + rect.width / 2),
          y: event.clientY - (rect.top + rect.height / 2) };
        image.setPointerCapture(event.pointerId);
      });
      function moveSticker(event, destination) {
        const rect = stickerLayers.get(destination).getBoundingClientRect();
        sticker.x = Math.round(1000 * Math.min(.96, Math.max(.04, (event.clientX - drag.x - rect.left) / rect.width)));
        sticker.y = Math.round(1000 * Math.min(.96, Math.max(.04, (event.clientY - drag.y - rect.top) / rect.height)));
        placeSticker(element, sticker);
        frontPageStatus.textContent = 'Unsaved changes';
      }
      image.addEventListener('pointermove', (event) => {
        if (drag?.id === event.pointerId && !frontPageSaving) moveSticker(event, sticker.leaf);
      });
      image.addEventListener('pointerup', (event) => {
        if (drag?.id !== event.pointerId || frontPageSaving) return;
        for (const [destination, target] of stickerLayers) {
          const rect = target.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right ||
              event.clientY < rect.top || event.clientY > rect.bottom) continue;
          if (destination !== sticker.leaf) {
            moveSticker(event, destination);
            sticker.leaf = destination;
            renderStickers();
          }
          break;
        }
      });
      image.addEventListener('lostpointercapture', () => { drag = undefined; });
      element.append(image, remove);
      return element;
    }));
  }
}

async function stickerData(file) {
  if (file.size > 20 * 1024 * 1024) throw new Error('That image is too large.');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    for (const size of [520, 360, 240, 160]) {
      const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL('image/webp', .85);
      if (image.length <= 180000) return image;
    }
    throw new Error('That image is too large.');
  } finally {
    bitmap.close();
  }
}

document.addEventListener('paste', async (event) => {
  if (active !== 'front' || !frontPageEditing || frontPageSaving || frontPageForm.contains(event.target)) return;
  const file = [...(event.clipboardData?.files ?? [])].find((item) => item.type.startsWith('image/'));
  if (!file) return;
  event.preventDefault();
  if (addingSticker) return;
  if (stickers.length >= 6) {
    frontPageStatus.textContent = 'This spread can hold six stickers.';
    return;
  }
  const leaf = stickerLeaf;
  addingSticker = true;
  renderFrontPage();
  try {
    const image = await stickerData(file);
    const offset = stickers.length % 4 * 45;
    stickers.push({ leaf, x: 410 + offset, y: 430 + offset, image });
    renderStickers();
    frontPageStatus.textContent = 'Unsaved changes';
  } catch {
    frontPageStatus.textContent = 'Couldn’t paste that image. Try a smaller one.';
  } finally {
    addingSticker = false;
    renderFrontPage();
  }
});

function renderFrontPage() {
  const front = active === 'front';
  const editing = front && frontPageEditing;
  const textEditing = editing && frontTextEditing;
  frontPageToolbar.hidden = !front;
  $('#frontPagePrivacy').hidden = !front || items.length > 0;
  frontPageReading.hidden = !front || textEditing;
  frontPageForm.hidden = !textEditing;
  editFrontPage.hidden = editing;
  editFrontPage.disabled = !frontPageLoaded;
  editFrontText.setAttribute('aria-expanded', String(textEditing));
  $('#frontPageActions').hidden = !editing;
  $('#saveFrontPage').disabled = frontPageSaving || addingSticker;
  eraser.setAttribute('aria-pressed', String(erasing));
  $('#frontPageSizeLabel').textContent = erasing ? 'Eraser size' : 'Pen size';
  brushSize.min = erasing ? 4 : 1;
  brushSize.max = erasing ? 80 : 24;
  brushSize.value = brushWidths[erasing ? 'eraser' : 'pen'];
  $('#frontPageSizeValue').value = brushSize.value;
  for (const canvas of drawingCanvases.values()) {
    canvas.hidden = !front;
    canvas.classList.toggle('drawing-enabled', editing);
    canvas.classList.toggle('erasing', editing && erasing);
  }
  for (const layer of stickerLayers.values()) {
    layer.hidden = !front;
    layer.classList.toggle('stickers-editable', editing && !frontPageSaving);
  }
}

editFrontPage.addEventListener('click', () => {
  if (!frontPageLoaded) return;
  frontPageEditing = true;
  renderFrontPage();
  editFrontText.focus();
});
editFrontText.addEventListener('click', () => {
  frontTextEditing = !frontTextEditing;
  updateFrontPageText();
  renderFrontPage();
  if (frontTextEditing) frontPageForm.elements.title.focus();
});
eraser.addEventListener('click', () => {
  erasing = !erasing;
  renderFrontPage();
});
penColor.addEventListener('input', () => {
  erasing = false;
  renderFrontPage();
});
brushSize.addEventListener('input', () => {
  brushWidths[erasing ? 'eraser' : 'pen'] = Number(brushSize.value);
  $('#frontPageSizeValue').value = brushSize.value;
});

async function loadFrontPage() {
  if (frontPageLoaded || frontPageLoading || !['neon', 'browser'].includes(storageMode)) return;
  frontPageLoading = true;
  frontPageFields.disabled = true;
  frontPageStatus.textContent = 'Loading front page…';
  try {
    let saved;
    if (storageMode === 'neon') {
      const response = await entriesFetch(frontPagePath);
      if (!response.ok) throw new Error('Front page unavailable');
      saved = await response.json();
    } else {
      saved = JSON.parse(localStorage.getItem(frontPageKey));
    }
    for (const field of ['title', 'owner', 'note']) frontPageForm.elements[field].value = saved?.[field] ?? '';
    strokes = (saved?.strokes ?? []).map((stroke) => stroke.leaf ? stroke : {
      ...stroke,
      leaf: 'right',
      points: stroke.points.map(([x, y]) => [Math.round(60 + x * 0.88), Math.round(220 + y * 0.52)]),
    });
    stickers = saved?.stickers ?? [];
    renderStickers();
    updateFrontPageText();
    redrawFrontPage();
    frontPageLoaded = true;
    frontPageStatus.textContent = '';
  } catch {
    frontPageStatus.textContent = 'Couldn’t load the front page. Reopen it to try again.';
  } finally {
    frontPageLoading = false;
    frontPageFields.disabled = !frontPageLoaded;
    renderFrontPage();
  }
}

function drawingPoint(event, drawingCanvas) {
  const rect = drawingCanvas.getBoundingClientRect();
  return [[event.clientX - rect.left, rect.width], [event.clientY - rect.top, rect.height]]
    .map(([distance, size]) => Math.round(Math.min(1, Math.max(0, distance / size)) * 1000));
}

for (const [leaf, drawingCanvas] of drawingCanvases) {
  drawingCanvas.addEventListener('pointerenter', () => { stickerLeaf = leaf; });
  drawingCanvas.addEventListener('pointerdown', (event) => {
    if (!frontPageEditing || !frontPageLoaded || frontPageSaving || drawingPointer !== undefined || event.button !== 0) return;
    if (strokes.length >= 200 || pointCount >= 8000) {
      frontPageStatus.textContent = 'Drawing is full. Undo a stroke to make room.';
      return;
    }
    drawingPointer = event.pointerId;
    drawingCanvas.setPointerCapture(drawingPointer);
    const point = drawingPoint(event, drawingCanvas);
    const stroke = {
      leaf, color: penColor.value, erase: erasing,
      width: brushWidths[erasing ? 'eraser' : 'pen'], points: [point],
    };
    strokes.push(stroke);
    pointCount++;
    drawLine(stroke, point);
    frontPageStatus.textContent = 'Unsaved changes';
    undoStroke.disabled = false;
  });
  drawingCanvas.addEventListener('pointermove', (event) => {
    if (event.pointerId !== drawingPointer || pointCount >= 8000 || frontPageSaving) return;
    const stroke = strokes.at(-1);
    const point = drawingPoint(event, drawingCanvas);
    const last = stroke.points.at(-1);
    if (point[0] === last[0] && point[1] === last[1]) return;
    drawLine(stroke, last, point);
    stroke.points.push(point);
    pointCount++;
  });
  drawingCanvas.addEventListener('lostpointercapture', (event) => {
    if (event.pointerId === drawingPointer) drawingPointer = undefined;
  });
}
undoStroke.addEventListener('click', () => {
  if (drawingPointer !== undefined || frontPageSaving || !strokes.length) return;
  strokes.pop();
  redrawFrontPage();
  frontPageStatus.textContent = 'Unsaved changes';
});
frontPageForm.addEventListener('input', () => { frontPageStatus.textContent = 'Unsaved changes'; });
frontPageForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!frontPageEditing || !frontPageLoaded || frontPageSaving || addingSticker || drawingPointer !== undefined) return;
  const page = {
    ...Object.fromEntries(new FormData(frontPageForm)),
    strokes,
    stickers,
  };
  frontPageSaving = true;
  frontPageFields.disabled = true;
  frontPageStatus.textContent = 'Saving…';
  renderFrontPage();
  try {
    if (storageMode === 'neon') {
      const response = await postJSON(frontPagePath, page);
      if (!response.ok) throw new Error('Front page save failed');
    } else {
      localStorage.setItem(frontPageKey, JSON.stringify(page));
    }
    frontPageEditing = frontTextEditing = false;
    updateFrontPageText();
    frontPageStatus.textContent = '';
  } catch {
    frontPageStatus.textContent = 'Couldn’t save the front page. Try again.';
  } finally {
    frontPageSaving = false;
    frontPageFields.disabled = false;
    renderFrontPage();
    if (active === 'front' && !frontPageEditing) editFrontPage.focus();
  }
});

async function loadEntries() {
  try {
    const [response, initialPages] = await Promise.all([
      entriesFetch(), entriesFetch(pagesPath).catch(() => null),
    ]);
    if (response.status === 401 || response.status === 403) {
      storageMode = 'unavailable';
      items = [];
      pages = [];
      journalStartup.textContent = response.status === 403
        ? 'This journal is only available to its owner.'
        : 'Your session could not be verified. Sign in again.';
      return;
    }
    const data = await response.json();
    if (!clerk && response.status === 503 && data.code === 'neon_unconfigured') {
      storageMode = 'browser';
      storageStatus.textContent = 'Saved in this browser. Neon is not configured.';
      return;
    }
    if (!response.ok || !Array.isArray(data)) throw new Error('Database unavailable');

    const migrationKey = 'little-scrapbook-neon-imported-v2';
    const canImportLegacy = !clerk || response.headers.get('X-Scrapbook-Legacy-Owner') === '1';
    const migrating = canImportLegacy && (items.length || pages.length) && !localStorage.getItem(migrationKey);
    if (migrating) {
      for (const page of pages) {
        if (!(await postJSON(pagesPath, page)).ok) throw new Error('Page import incomplete');
      }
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
    const pagesResponse = migrating ? await entriesFetch(pagesPath) : initialPages;
    if (!pagesResponse?.ok) throw new Error('Could not load pages');
    pages = await pagesResponse.json();
    storageMode = 'neon';
    storageStatus.textContent = '';
  } catch {
    storageMode = 'unavailable';
    journalStartup.textContent = 'Could not load Neon entries. Reload to retry.';
  } finally {
    const canOpenJournal = storageMode === 'neon' || storageMode === 'browser';
    if (canOpenJournal) {
      restoreActiveSection();
      render();
    }
    journalStartup.hidden = canOpenJournal;
    $('.desk').hidden = !canOpenJournal;
  }
}

function hydrateCover(placeholder) {
  const url = pastedCoverCache.get(placeholder.dataset.pastedCover);
  if (!url || placeholder.dataset.coverLoaded) return;
  const image = document.createElement('img');
  image.alt = '';
  image.decoding = 'async';
  image.src = url;
  placeholder.dataset.coverLoaded = 'true';
  placeholder.append(image);
}

function requestVisibleCovers() {
  while (activeCoverRequests < 3 && queuedCovers.size) {
    const ids = [...queuedCovers].slice(0, 2);
    for (const id of ids) {
      queuedCovers.delete(id);
      coverRequests.add(id);
    }
    activeCoverRequests++;
    const query = new URLSearchParams(ids.map((id) => ['id', id]));
    entriesFetch(`/api/entry-covers?${query}`).then(async (response) => {
      if (!response.ok) return;
      for (const { id, cover } of await response.json()) {
        if (cover?.startsWith('data:image/') && coverURL(cover) && !pastedCoverCache.has(String(id))) {
          pastedCoverCache.set(String(id), cover);
        }
      }
      collection.querySelectorAll('[data-pasted-cover]').forEach(hydrateCover);
    }).catch(() => {}).finally(() => {
      activeCoverRequests--;
      for (const id of ids) coverRequests.delete(id);
      requestVisibleCovers();
    });
  }
}

function observePastedCovers() {
  coverObserver.disconnect();
  queuedCovers.clear();
  for (const placeholder of collection.querySelectorAll('.card-grid [data-pasted-cover]')) {
    if (placeholder.closest('.page-turn-stage')) continue;
    if (pastedCoverCache.has(placeholder.dataset.pastedCover)) hydrateCover(placeholder);
    else coverObserver.observe(placeholder);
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

function tileCoverURL(value) {
  return coverURL(value).replace(/^https:\/\/image\.tmdb\.org\/t\/p\/w500\//, 'https://image.tmdb.org/t/p/w185/');
}

function hasRating(entry) {
  return ratedStatuses.has(entry.status) && Number.isFinite(entry.rating);
}

function ratingStars(rating) {
  const full = Math.floor(rating);
  const half = rating % 1 === 0.5;
  return '★'.repeat(full) + (half ? '<span class="half-star">☆</span>' : '') +
    '☆'.repeat(5 - Math.ceil(rating));
}

function entryTypeLabel(entry) {
  if (entry.type !== 'album') return types[entry.type][1];
  return entry.releaseKind ?? (/\s[-–—]\s+ep$/i.test(entry.title) ? 'EP' : 'Album');
}

function card(entry) {
  const [, , icon] = types[entry.type];
  const label = entryTypeLabel(entry);
  const url = tileCoverURL(entry.cover);
  const music = ['album', 'single'].includes(entry.type);
  const quickStatus = active === 'current' && entry.status === 'In progress' ? 'Finished' :
    active === 'want-to-try' && entry.status === 'Want to try' ? 'In progress' : '';
  const quickLabel = quickStatus === 'Finished' ? 'Mark finished' : 'Start';
  return `<article class="media-card">
    <button type="button" class="cover open-entry ${music ? 'music' : ''}" data-entry-id="${escapeHTML(entry.id)}"
      ${entry.hasPastedCover && !url ? `data-pasted-cover="${escapeHTML(entry.id)}"` : ''}
      aria-label="View details for ${escapeHTML(entry.title)}" style="--card:${/^#[0-9a-f]{6}$/i.test(entry.color) ? entry.color : '#687e75'}">
      <span class="cover-icon" aria-hidden="true">${icon}</span>
      ${url ? `<img src="${escapeHTML(url)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ''}
    </button>
    <button class="delete" data-id="${escapeHTML(entry.id)}" aria-label="Delete ${escapeHTML(entry.title)}">×</button>
    <div class="card-body">
      ${hasRating(entry) ? `<div class="stars" role="img" aria-label="${entry.rating} out of 5 stars">${ratingStars(entry.rating)}</div>` : ''}
      <h3>${escapeHTML(entry.title)}</h3>
      <p class="media-format">${label}</p>
      ${quickStatus && ['browser', 'neon'].includes(storageMode)
        ? `<button type="button" class="quick-status page-label-button" data-status="${quickStatus}"
          aria-label="${quickLabel} · ${escapeHTML(entry.title)}">${quickLabel}</button>` : ''}
    </div>
  </article>`;
}

function journalSections() {
  return [...sections, ...pages.map(({ id, title }) => ({ value: id, text: title })),
    ...(active === 'blank' ? [{ value: 'blank', text: 'New page' }] : [])];
}

function restoreActiveSection() {
  if (activeSectionLoaded) return;
  activeSectionLoaded = true;
  try {
    const saved = localStorage.getItem(activeSectionKey);
    if (journalSections().some(({ value }) => value === saved)) active = saved;
  } catch {
    // The journal still works when the browser blocks preference storage.
  }
}

function rememberActiveSection() {
  if (!activeSectionLoaded) return;
  try {
    localStorage.setItem(activeSectionKey, active);
  } catch {
    // The spread remains usable for this session.
  }
}

function updatePageIndex() {
  const book = journalSections();
  const options = Array.from(bookSection.options);
  if (options.length === book.length && book.every(({ text, value }, index) =>
    options[index].text === text && options[index].value === value)) return;
  bookSection.replaceChildren(...book.map(({ text, value }) => new Option(text, value)));
}

async function savePage(title) {
  if (savingPage || !['browser', 'neon'].includes(storageMode)) throw new Error('Storage unavailable');
  const rename = pages.some(({ id }) => id === active);
  const page = { id: rename ? active : crypto.randomUUID(), title };
  savingPage = true;
  try {
    const next = rename ? pages.map((old) => old.id === page.id ? page : old) : [...pages, page];
    if (storageMode === 'neon') {
      if (!(await postJSON(pagesPath, { ...page, rename })).ok) throw new Error('Save failed');
    } else {
      localStorage.setItem(pagesKey, JSON.stringify(next));
    }
    pages = next;
    return page.id;
  } finally {
    savingPage = false;
  }
}

function allGenres(entry) {
  return [...new Map([...(entry.catalogGenres ?? []), ...(entry.genres ?? [])]
    .map((genre) => [matchText(genre), genre]).filter(([key]) => key)).values()];
}

function invalidateRecommendations() {
  recommendationVersion++;
  recommendationPending.clear();
  recommendationResults.clear();
}

async function loadRecommendations(type) {
  if (recommendationPending.has(type) || recommendationResults.has(type) || storageMode !== 'neon') return;
  const version = recommendationVersion;
  recommendationPending.add(type);
  try {
    const response = await entriesFetch(`/api/recommendations?type=${type}&day=${recommendationDay}`);
    if (response.status === 404) throw new Error('Recommendations aren’t on this server version. Restart the local app or redeploy.');
    if (response.status === 401 || response.status === 403) throw new Error('Sign in again to load your recommendations.');
    const result = await response.json();
    const titles = type === 'book' ? result.books : result.titles;
    if (!response.ok || !Array.isArray(titles)) {
      throw new Error(result.error || 'Couldn’t load recommendations.');
    }
    if (version === recommendationVersion) recommendationResults.set(type, { ...result, titles });
  } catch (cause) {
    if (version === recommendationVersion) {
      recommendationResults.set(type, {
        titles: [],
        error: cause instanceof Error && !(cause instanceof SyntaxError)
          ? cause.message : 'Couldn’t load recommendations.',
      });
    }
  } finally {
    if (version === recommendationVersion) {
      recommendationPending.delete(type);
      if (recommendationSections.get(active) === type) render();
    }
  }
}

function recommendationCard(item, index) {
  const cover = tileCoverURL(item.cover);
  const icon = types[item.type]?.[2] ?? '▤';
  const type = recommendationSections.get(active);
  const { label: action, disabled } = recommendationAction(item, type);
  const caption = item.releaseKind ? [item.creator, item.releaseKind].filter(Boolean).join(' · ') :
    item.creator || item.year || '';
  return `<article class="media-card recommendation-card">
    <button type="button" class="cover recommendation-preview ${item.releaseKind ? 'music' : ''}" data-recommendation="${index}"
      aria-label="Preview ${escapeHTML(item.title)}" style="--card:#687e75">
      <span class="cover-icon" aria-hidden="true">${icon}</span>
      ${cover ? `<img src="${escapeHTML(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
    </button>
    <div class="card-body">
      <h3 title="${escapeHTML(item.title)}">${escapeHTML(item.title)}</h3>
      <p class="media-format">${escapeHTML(caption)}</p>
      <p class="recommendation-reason" title="Because you like ${escapeHTML(item.reason)}">${escapeHTML(item.reason)}</p>
      <button type="button" class="page-label-button recommendation-pick" data-recommendation="${index}" ${disabled ? 'disabled' : ''}>${action}</button>
      <button type="button" class="page-label-button recommendation-dismiss" data-recommendation="${index}"
        aria-label="Not interested in ${escapeHTML(item.title)}">Not interested</button>
    </div>
  </article>`;
}

function renderRecommendations(type) {
  refreshRecommendationDay();
  const [plural, singular] = type === 'music' ? ['Music', 'release'] : types[type];
  const recommendationResult = recommendationResults.get(type);
  $('#recommendationTmdbCredits').hidden = !['movie', 'tv'].includes(type) || !recommendationResult?.titles.length;
  if (storageMode === 'browser') {
    recommendationStatus.textContent = 'Connect Neon to get recommendations.';
    return;
  }
  if (storageMode !== 'neon') {
    recommendationStatus.textContent = '';
    return;
  }
  if (!recommendationResult) {
    recommendationStatus.textContent = `Finding ${plural.toLowerCase()} you might like…`;
    loadRecommendations(type);
    return;
  }
  const { titles, trainingCount, error } = recommendationResult;
  if (error) {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'page-label-button';
    retry.textContent = 'Try again';
    retry.addEventListener('click', () => {
      invalidateRecommendations();
      render();
    });
    recommendationStatus.replaceChildren(`${error} `, retry);
    return;
  }
  recommendationStatus.textContent = type === 'music'
    ? (titles.length ? 'Based on your ratings and the genres you log.' : 'Log music with genres or rate a release to get picks.')
    : titles.length ? `Based on the ${plural.toLowerCase()} you’ve finished and rated.` :
    trainingCount ? `No matches yet. Rate more finished ${plural.toLowerCase()} with a genre to refine your picks.` :
      `Rate a finished ${singular.toLowerCase()} with genre tags to get your first recommendations.`;
  const cards = titles.map(recommendationCard);
  const midpoint = Math.ceil(cards.length / 2);
  grid.innerHTML = cards.slice(0, midpoint).join('');
  rightGrid.innerHTML = cards.slice(midpoint).join('');
}

const refreshScreenGenres = $('#refreshScreenGenres');
const screenGenreRefreshStatus = $('#screenGenreRefreshStatus');

refreshScreenGenres.addEventListener('click', async () => {
  const entries = items.filter(({ type }) => type === 'movie' || type === 'tv');
  if (!entries.length || refreshScreenGenres.disabled || storageMode !== 'neon') return;
  refreshScreenGenres.disabled = true;
  screenGenreRefreshStatus.hidden = false;
  let updated = 0;
  let skipped = 0;
  let failed = 0;
  try {
    for (let offset = 0; offset < entries.length; offset += 3) {
      screenGenreRefreshStatus.textContent = `Refreshing genres · ${offset} of ${entries.length} checked`;
      const batch = entries.slice(offset, offset + 3);
      const response = await postJSON('/api/entries?action=refresh-screen-genres', { ids: batch.map(({ id }) => String(id)) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Try running the refresh again.');
      const patches = new Map(result.updated.map((patch) => [patch.id, patch]));
      items = items.map((entry) => {
        const patch = patches.get(String(entry.id));
        return patch && batch.includes(entry)
          ? {
            ...entry,
            catalog: patch.catalog,
            catalogGenres: patch.catalogGenres ?? entry.catalogGenres,
            tmdbKeywords: patch.tmdbKeywords ?? entry.tmdbKeywords,
          } : entry;
      });
      updated += patches.size;
      skipped += result.skipped;
      failed += result.failed;
    }
    screenGenreRefreshStatus.textContent = `${updated} refreshed · ${skipped} skipped · ${failed} failed`;
  } catch (error) {
    screenGenreRefreshStatus.textContent = `Refresh stopped after updating ${updated}. ${error.message}`;
  } finally {
    refreshScreenGenres.disabled = false;
    if (updated) {
      invalidateRecommendations();
      render();
    }
  }
});

function renderSummary() {
  const logged = items.filter((entry) => entry.status !== 'Want to try');
  refreshScreenGenres.hidden = storageMode !== 'neon' ||
    !items.some(({ type }) => type === 'movie' || type === 'tv');
  const finished = logged.filter((entry) => completedStatuses.has(entry.status));
  const inProgress = logged.filter((entry) => entry.status === 'In progress').length;
  const tagged = logged.filter((entry) => allGenres(entry).length).length;
  const today = new Date();
  const months = Array.from({ length: 12 }, (_, index) => {
    const month = new Date(today.getFullYear(), today.getMonth() - 11 + index, 1);
    const key = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`;
    return {
      label: month.toLocaleDateString(undefined, { month: 'short', year: '2-digit' }),
      count: finished.filter((entry) => entry.finishedOn?.startsWith(`${key}-`)).length,
    };
  });
  const max = Math.max(1, ...months.map(({ count }) => count));
  const typeTotals = Object.entries(types).map(([type, [label]]) =>
    `<li>${label} <strong>${logged.filter((entry) => entry.type === type).length}</strong></li>`).join('');
  $('#reviewTotals').innerHTML = `<p><strong>${logged.length}</strong> logged · <strong>${finished.length}</strong> finished · <strong>${inProgress}</strong> in progress</p>
    <h2>By media type</h2><ul>${typeTotals}</ul>
    <h2>Finished in the last 12 months</h2>
    <p>Includes entries with a finish date.</p>
    <ul class="review-months">${months.map(({ label, count }) =>
      `<li><span>${escapeHTML(label)}</span><meter min="0" max="${max}" value="${count}" aria-hidden="true"></meter><span>${count}</span></li>`).join('')}</ul>`;

  const groups = Object.entries(types).map(([type, [label]]) => {
    const genres = new Map();
    for (const entry of logged.filter((item) => item.type === type)) {
      for (const genre of allGenres(entry)) {
        const key = matchText(genre);
        const group = genres.get(key) ?? { genre, count: 0, score: 0, rated: 0 };
        group.count++;
        if (hasRating(entry)) {
          group.score += entry.rating;
          group.rated++;
        }
        genres.set(key, group);
      }
    }
    const ranked = [...genres.values()].sort((a, b) => b.count - a.count || a.genre.localeCompare(b.genre));
    if (!ranked.length) return '';
    const rows = ranked.map(({ genre, count, score, rated }) =>
      `<li>${escapeHTML(genre)} <small>· ${count}${rated ? ` · ${(score / rated).toFixed(1)}★ avg` : ''}</small></li>`);
    return `<h3>${label}</h3><ul>${rows.slice(0, 5).join('')}</ul>${rows.length > 5 ?
      `<details><summary>Show ${rows.length - 5} more genres</summary><ul>${rows.slice(5).join('')}</ul></details>` : ''}`;
  }).join('');
  $('#reviewGenres').innerHTML = `<h2>Top genres</h2><p>${tagged} of ${logged.length} entries tagged</p>${groups || '<p>No genres tagged yet.</p>'}`;
}

function measureLeftPageCapacity() {
  if (!grid.clientWidth || grid.classList.contains('recommendation-grid')) return leftPageCapacity;
  const style = getComputedStyle(grid);
  const columns = style.gridTemplateColumns.trim().split(/\s+/).length;
  const rows = Number(style.getPropertyValue('--journal-rows'));
  return Math.max(1, columns * rows);
}

function render() {
  const recommendationType = recommendationSections.get(active);
  const forYou = Boolean(recommendationType);
  const wasForYou = grid.classList.contains('recommendation-grid');
  grid.classList.toggle('recommendation-grid', forYou);
  rightGrid.classList.toggle('recommendation-grid', forYou);
  if (wasForYou && !forYou) leftPageCapacity = measureLeftPageCapacity();
  const term = search.value.trim().toLowerCase();
  const sort = $('#sort').value;
  const shown = items.filter((entry) =>
    (entry.status === 'Want to try' ? active === 'want-to-try' :
      active === 'all' || entry.type === active || entry.pageId === active ||
      (active === 'current' && entry.status === 'In progress') ||
      (active === 'repeats' && repeatStatuses.has(entry.status))) &&
    [entry.title, entry.creator, entry.note, entry.format, ...allGenres(entry)]
      .join(' ').toLowerCase().includes(term)
  );
  shown.sort((a, b) => {
    if (sort === 'rating') return (hasRating(b) ? b.rating : 0) - (hasRating(a) ? a.rating : 0);
    if (sort === 'title') return a.title.localeCompare(b.title);
    return sort === 'recent' ? b.date - a.date : a.date - b.date;
  });

  const middle = leftPageCapacity;
  grid.innerHTML = shown.slice(0, middle).map(card).join('');
  rightGrid.innerHTML = shown.slice(middle).map(card).join('');
  grid.scrollTop = 0;
  rightGrid.scrollTop = 0;
  const book = journalSections();
  const sectionIndex = book.findIndex(({ value }) => value === active);
  const draft = active === 'blank';
  const front = active === 'front';
  const review = active === 'review';
  $('#reviewOverview').hidden = !review;
  $('#reviewGenres').hidden = !review;
  $('#addTop').hidden = review || forYou || draft || front;
  renderFrontPage();
  grid.hidden = rightGrid.hidden = front;
  if (front) loadFrontPage();
  $('#newPage').hidden = draft || !['browser', 'neon'].includes(storageMode);
  recommendationStatus.hidden = !forYou;
  renderDismissalUndo(recommendationType);
  if (forYou) renderRecommendations(recommendationType);
  else $('#recommendationTmdbCredits').hidden = true;
  if (review) renderSummary();
  const custom = pages.some(({ id }) => id === active);
  previousPage.disabled = sectionIndex === 0;
  nextPage.disabled = sectionIndex === book.length - 1;
  $('#leftPageNumber').textContent = sectionIndex * 2 + 1;
  $('#rightPageNumber').textContent = sectionIndex * 2 + 2;
  $('#empty').hidden = shown.length > 0 || draft || review || forYou || front;
  $('#empty').textContent = term ? 'No matching entries.' :
    active === 'current' ? 'Nothing in progress yet.' :
      active === 'want-to-try' ? 'Nothing on your want-to-try list yet.' :
      active === 'repeats' ? 'No re-reads or re-watches yet.' : 'Nothing pasted here yet.';
  $('#sectionTitle').textContent = book[sectionIndex].text;
  $('#sectionTitle').hidden = custom;
  $('#sectionHeading').hidden = front || draft || renamingPage;
  renamePage.textContent = book[sectionIndex].text;
  renamePage.setAttribute('aria-label', `Rename page: ${book[sectionIndex].text}`);
  pageForm.hidden = !(draft || renamingPage);
  renamePage.hidden = !custom || renamingPage;
  updatePageIndex();
  bookSection.value = active;
  observePastedCovers();
  rememberActiveSection();
}

new ResizeObserver(() => {
  const capacity = measureLeftPageCapacity();
  if (capacity !== leftPageCapacity) {
    leftPageCapacity = capacity;
    render();
  }
}).observe(grid);

let cancelPageTurn;

function openSection(section) {
  cancelPageTurn?.();
  active = section;
  renamingPage = false;
  pageForm.reset();
  $('#pageError').hidden = true;
  search.value = '';
  render();
}

bookSection.addEventListener('change', () => openSection(bookSection.value));
$('#newPage').addEventListener('click', () => {
  $('.book-index').open = false;
  openSection('blank');
  pageTitle.focus();
});
search.addEventListener('input', render);
$('#sort').addEventListener('change', render);

function snapshotLeaf(leaf) {
  const copy = leaf.cloneNode(true);
  const canvas = leaf.querySelector('.front-page-canvas:not([hidden])');
  if (canvas) copy.querySelector('canvas').getContext('2d').drawImage(canvas, 0, 0);
  // IDs are reserved for the live controls. Snapshot appearance is class-based.
  copy.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
  const scrollTop = leaf.querySelector('.card-grid').scrollTop;
  return { copy, scrollTop };
}

function animatePageTurn(direction, outgoing, stationary, incoming) {
  // The front is the old page; the back is the opposite page of the next spread.
  const stage = document.createElement('div');
  stage.className = `page-turn-stage ${direction > 0 ? 'turn-forward' : 'turn-backward'}`;
  stage.inert = true;
  stage.setAttribute('aria-hidden', 'true');
  const sheet = document.createElement('div');
  sheet.className = 'page-turn-sheet';

  function face(name, snapshot) {
    const element = document.createElement('div');
    element.className = name;
    element.append(snapshot.copy);
    return element;
  }

  sheet.append(face('page-turn-face page-turn-front', outgoing), face('page-turn-face page-turn-back', incoming));
  stage.append(face('page-turn-stationary', stationary), sheet);
  collection.append(stage);
  for (const snapshot of [outgoing, stationary, incoming]) {
    snapshot.copy.querySelector('.card-grid').scrollTop = snapshot.scrollTop;
  }

  const animation = sheet.animate([
    { transform: 'rotateY(0deg)' },
    { transform: `rotateY(${direction * -88}deg)`, offset: 0.48 },
    { transform: `rotateY(${direction * -180}deg)` },
  ], { duration: 680, easing: 'cubic-bezier(.46,.08,.37,1)', fill: 'both' });
  function removeStage() {
    stage.remove();
    if (cancelPageTurn === cancel) cancelPageTurn = undefined;
  }
  function cancel() {
    animation.cancel();
    removeStage();
  }
  cancelPageTurn = cancel;
  animation.finished.then(removeStage, removeStage);
}

function turnPage(direction) {
  const trigger = direction > 0 ? nextPage : previousPage;
  if (trigger.disabled) return;
  cancelPageTurn?.();
  const book = journalSections();
  const index = book.findIndex(({ value }) => value === active);
  const turningLeaf = $(direction > 0 ? '.right-leaf' : '.left-leaf');
  const otherLeaf = $(direction > 0 ? '.left-leaf' : '.right-leaf');
  const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches &&
    typeof turningLeaf.animate === 'function';
  const outgoing = animate ? snapshotLeaf(turningLeaf) : null;
  const stationary = animate ? snapshotLeaf(otherLeaf) : null;
  openSection(book[index + direction].value);
  if (trigger.disabled) (direction > 0 ? previousPage : nextPage).focus();
  if (animate) animatePageTurn(direction, outgoing, stationary, snapshotLeaf(otherLeaf));
}

previousPage.addEventListener('click', () => turnPage(-1));
nextPage.addEventListener('click', () => turnPage(1));
renamePage.addEventListener('click', () => {
  renamingPage = true;
  pageTitle.value = pages.find(({ id }) => id === active).title;
  render();
  pageTitle.focus();
});
pageForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const title = pageTitle.value.trim();
  if (savingPage || !title) return;
  const button = pageForm.querySelector('button');
  button.disabled = true;
  $('#pageError').hidden = true;
  try {
    openSection(await savePage(title));
    renamePage.focus();
  } catch {
    $('#pageError').hidden = false;
  } finally {
    button.disabled = false;
  }
});
function clearLookup() {
  lookupVersion++;
  clearTimeout(lookupTimer);
  suggestions = [];
  highlighted = -1;
  titleInput.removeAttribute('aria-activedescendant');
  if (titleInput.getAttribute('role') === 'combobox') titleInput.setAttribute('aria-expanded', 'false');
  lookupPanel.hidden = true;
  lookupResults.replaceChildren();
  lookupStatus.textContent = '';
  lookupSourceToggle.hidden = true;
  lookupSourceToggle.dataset.source = 'googlebooks';
  $('#tmdbCredits').hidden = true;
}

function splitGenreField(value) {
  return value.split(',').map((tag) => tag.trim()).filter(Boolean);
}

function fillCatalogGenreField() {
  const field = form.elements.genres;
  const tags = splitGenreField(field.value);
  const keys = new Set(tags.map((tag) => tag.toLowerCase()));
  for (const genre of catalogGenres) {
    const key = genre.toLowerCase();
    if (!genre.includes(',') && !keys.has(key) && !autofilledGenreKeys.has(key)) {
      tags.push(genre);
      keys.add(key);
      autofilledGenreKeys.add(key);
    }
  }
  field.value = tags.join(', ');
  field.setCustomValidity('');
}

function clearAutofilledGenres() {
  const field = form.elements.genres;
  field.value = splitGenreField(field.value).filter((tag) =>
    !autofilledGenreKeys.has(tag.toLowerCase())).join(', ');
  autofilledGenreKeys.clear();
}

function syncStatusOptions(select, type) {
  const repeat = repeatStatus.get(type);
  const selected = select.value;
  for (const option of select.options) {
    if (repeatStatuses.has(option.value)) {
      option.disabled = option.hidden = option.value !== repeat;
    }
  }
  if (repeatStatuses.has(selected)) select.value = repeat ?? 'Finished';
}

function syncEntryFields() {
  const type = form.elements.type.value;
  const music = ['album', 'single'].includes(type);
  titleInput.placeholder = {
    book: 'Title, author, or ISBN',
    movie: 'Title or director',
    tv: 'Title or creator',
    album: 'Album or artist',
    single: 'Track or artist',
  }[type] ?? 'Title';
  const musicFields = $('#musicFields');
  const creatorField = $('#entryCreatorField');
  const genresField = $('#entryGenresField');
  if (music && creatorField.parentElement !== musicFields) {
    musicFields.append(creatorField, genresField);
  } else if (!music && creatorField.parentElement === musicFields) {
    form.elements.isbn.before(creatorField);
    $('#autoGenreHint').before(genresField);
  }
  musicFields.hidden = !music;
  $('#entryStatusField').hidden = music;
  form.elements.status.disabled = music;
  moreDetails.hidden = music;
  $('#entryCreatorLabel').textContent = music ? 'Artist' : 'Creator';
  form.elements.creator.placeholder = music ? 'Artist name' : 'Author, director, or artist';
  form.elements.genres.placeholder = music ? 'e.g. Pop, Jazz' : 'e.g. Mystery, Thriller (separate with commas)';
  syncStatusOptions(form.elements.status, type);
  if (types[form.elements.type.value]) {
    titleInput.setAttribute('role', 'combobox');
    titleInput.setAttribute('aria-autocomplete', 'list');
    titleInput.setAttribute('aria-controls', 'lookupResults');
    titleInput.setAttribute('aria-expanded', String(suggestions.length > 0));
  } else {
    for (const attribute of ['role', 'aria-autocomplete', 'aria-controls', 'aria-expanded']) {
      titleInput.removeAttribute(attribute);
    }
  }
  $('#autoGenreHint').hidden = Boolean(editingEntry || catalog || pendingBookGenres || bookLookupMessage) ||
    form.elements.type.value !== 'book';
  const book = form.elements.type.value === 'book';
  form.elements.isbn.disabled = !book;
  const preview = $('#catalogGenrePreview');
  const keywordPreview = $('#tmdbKeywordPreview');
  keywordPreview.hidden = !tmdbKeywords?.length;
  keywordPreview.textContent = tmdbKeywords?.length ? `TMDB keywords: ${tmdbKeywords.join(', ')}` : '';
  preview.hidden = !catalogGenres.length && !(book && (pendingBookGenres || bookLookupMessage));
  const specific = catalogGenres.some((genre) => !/^(fiction|nonfiction)$/i.test(genre));
  preview.textContent = !book ? `TMDB genres: ${catalogGenres.join(', ')}` :
    pendingBookGenres ? 'Checking both catalogs for book details…' : specific
    ? `Catalog genres: ${catalogGenres.join(', ')}`
    : catalogGenres.length ? `Catalog genre: ${catalogGenres.join(', ')}. You can add subgenres below.`
      : bookLookupMessage;
  const finished = completedStatuses.has(form.elements.status.value);
  $('#finishedField').hidden = !finished;
  form.elements.finishedOn.disabled = !finished;
  const showRating = music || ratedStatuses.has(form.elements.status.value);
  $('#ratingField').hidden = !showRating;
  form.elements.rating.disabled = !showRating;
}

function openEntryForm(entry) {
  if (savingEntry || !['browser', 'neon'].includes(storageMode)) return;
  form.reset();
  moreDetails.open = false;
  autofilledGenreKeys.clear();
  form.elements.title.setCustomValidity('');
  form.elements.genres.setCustomValidity('');
  editingEntry = entry;
  selectedSeasons = entry?.seasons ?? [];
  catalog = entry?.catalog;
  releaseKind = entry?.releaseKind;
  genreEvidence = entry?.genreEvidence;
  catalogGenres = entry?.catalogGenres ?? [];
  tmdbKeywords = entry?.tmdbKeywords;
  pendingBookGenres = undefined;
  pendingScreenDetails = undefined;
  bookLookupMessage = '';
  pastedCover = '';
  $('.submit').disabled = false;
  $('.submit').textContent = entry ? 'Save changes' : 'Save entry';
  $('#saveError').hidden = true;
  $('#entrySaveStatus').hidden = true;
  $('#entryForm h2').textContent = entry ? 'Edit entry' : 'Paste in a memory';

  if (entry) {
    for (const key of ['type', 'title', 'creator', 'isbn', 'format', 'year', 'status', 'note', 'finishedOn']) {
      form.elements[key].value = entry[key] ?? '';
    }
    if (entry.rating != null) form.elements.rating.value = entry.rating;
    form.elements.genres.value = (entry.genres ?? []).join(', ');
    if (entry.hasPastedCover || entry.cover?.startsWith('data:')) {
      pastedCover = entry.cover ?? '';
    } else {
      form.elements.cover.value = entry.cover ?? '';
    }
  } else {
    if (active === 'current') form.elements.status.value = 'In progress';
    if (active === 'want-to-try') form.elements.status.value = 'Want to try';
    if (active === 'repeats') form.elements.status.value = 'Re-read';
    if (types[active]) form.elements.type.value = active;
  }
  clearLookup();
  fillCatalogGenreField();
  syncEntryFields();
  dialog.showModal();
  titleInput.focus();
}

$('#addTop').addEventListener('click', () => openEntryForm());
form.addEventListener('change', (event) => {
  if (event.target.name === 'type') {
    clearEntryCover();
    clearAutofilledGenres();
    catalog = undefined;
    releaseKind = undefined;
    genreEvidence = undefined;
    catalogGenres = [];
    tmdbKeywords = undefined;
    pendingBookGenres = undefined;
    pendingScreenDetails = undefined;
    bookLookupMessage = '';
    clearLookup();
  }
  syncEntryFields();
});
titleInput.addEventListener('input', (event) => {
  clearEntryCover();
  clearAutofilledGenres();
  catalog = undefined;
  releaseKind = undefined;
  genreEvidence = undefined;
  catalogGenres = [];
  tmdbKeywords = undefined;
  pendingBookGenres = undefined;
  pendingScreenDetails = undefined;
  bookLookupMessage = '';
  syncEntryFields();
  clearLookup();
  if (!event.isComposing) scheduleLookup();
});
titleInput.addEventListener('compositionend', scheduleLookup);
titleInput.addEventListener('focus', () => {
  const broadOnly = !catalogGenres.some((genre) => !/^(fiction|nonfiction)$/i.test(genre));
  if (lookupPanel.hidden && !pendingBookGenres && !pendingScreenDetails &&
      (!catalog || (editingEntry && broadOnly))) scheduleLookup();
});
$('#titleField').addEventListener('focusout', (event) => {
  if (!event.currentTarget.contains(event.relatedTarget)) clearLookup();
});
dialog.addEventListener('close', clearLookup);
form.elements.genres.addEventListener('input', () => form.elements.genres.setCustomValidity(''));

async function catalogMatches(type, q, options = {}) {
  const query = new URLSearchParams({ type, q, ...options });
  const response = await entriesFetch(`/api/lookup?${query}`);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Catalog lookup is unavailable.');
  const { matches } = result;
  const providers = type === 'book' ? ['openlibrary', 'googlebooks', 'private'] :
    ['album', 'single'].includes(type) ? ['itunes', 'musicbrainz'] : ['tmdb'];
  if (!Array.isArray(matches) || matches.some((match) => !providers.includes(match?.provider) ||
      typeof match.title !== 'string' || !Array.isArray(match.genres))) {
    throw new Error('The catalog returned an unexpected response. Try again after redeploying.');
  }
  return matches;
}

function matchText(value) {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function sameEntryTitle(a, b) {
  return a?.type === b.type && matchText(a.title) === matchText(b.title);
}

function clearEntryCover() {
  form.elements.cover.value = '';
  pastedCover = '';
}

function savedBookMatches(query) {
  const words = matchText(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const unique = new Map();
  const books = items.filter((entry) => entry.type === 'book').sort((a, b) => b.date - a.date);
  const isbnQuery = query.replace(/[\s-]/g, '');
  for (const { id, title, creator, year, cover, genres, catalog, isbn, bookId, genreEvidence, catalogGenres } of books) {
    const searchable = matchText(`${title} ${creator ?? ''}`);
    if (isbn !== isbnQuery && !words.every((word) => searchable.includes(word))) continue;
    const key = isbn || `${matchText(title)}|${matchText(creator ?? '')}`;
    if (!unique.has(key)) unique.set(key, {
      id, title, creator, year, cover, genres: genres ?? [], catalog, isbn, bookId, genreEvidence, catalogGenres,
      provider: 'journal',
    });
    if (unique.size >= 4) break;
  }
  return [...unique.values()];
}

function savedScreenMatches(type, query) {
  const words = matchText(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const matching = items.filter((entry) => entry.type === type &&
    (type !== 'album' || !/\s[-–—]\s+single$/i.test(entry.title)) &&
    words.every((word) => matchText(`${entry.title} ${entry.creator ?? ''}`).includes(word)))
    .sort((a, b) => b.date - a.date);
  const seen = new Set();
  const results = [];
  for (const { id, title, creator, year, cover, genres, catalog, catalogGenres, seasons, releaseKind } of matching) {
    const key = catalog?.id || `${matchText(title)}|${matchText(creator ?? '')}|${year || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      id, title, creator, year, cover, genres: genres ?? [], catalog, catalogGenres, releaseKind, provider: 'journal',
      seasons: seasons?.map(({ number, title, episodes }) => ({ number, title, episodes })),
    });
    if (results.length === 4) break;
  }
  return results;
}

function mergeScreenMatches(saved, external) {
  const used = new Set();
  const remembered = saved.map((entry) => {
    const candidates = external.filter((match) =>
      entry.catalog?.id ? match.id === entry.catalog.id && match.provider === entry.catalog.provider :
        matchText(match.title) === matchText(entry.title) && (!entry.year || Number(entry.year) === match.year) &&
        (match.provider !== 'itunes' || (entry.creator && matchText(entry.creator) === matchText(match.creator ?? ''))));
    if (candidates.length !== 1) return entry;
    const [match] = candidates;
    used.add(match.id);
    return {
      ...entry,
      releaseKind: match.releaseKind ?? entry.releaseKind,
      year: entry.year || match.year,
      cover: entry.cover || match.cover,
      catalogGenres: allGenres({ catalogGenres: entry.catalogGenres, genres: match.genres }),
      catalog: { provider: match.provider, id: match.id },
    };
  });
  return [...remembered, ...external.filter((match) => !used.has(match.id))];
}

async function getScreenDetails(type, id) {
  const [details] = await catalogMatches(type, '', { id });
  return details;
}

async function suggestScreenDetails(entry) {
  if (entry.title.length < 2 || entry.title.length > 180) return;
  let match;
  if (!entry.catalog) {
    const query = entry.year ? `${entry.title} (${entry.year})` : entry.title;
    const results = await catalogMatches(entry.type, query.length <= 180 ? query : entry.title);
    const exact = results.filter((result) => matchText(result.title) === matchText(entry.title) &&
      (!entry.year || Number(entry.year) === result.year));
    if (exact.length !== 1) return;
    [match] = exact;
    entry.catalog = { provider: 'tmdb', id: match.id };
  }
  const details = await getScreenDetails(entry.type, entry.catalog.id).catch(() => undefined) ?? match;
  if (!details) return;
  entry.catalogGenres = allGenres({ catalogGenres: entry.catalogGenres, genres: [...(match?.genres ?? []), ...details.genres] });
  entry.tmdbKeywords = details.tmdbKeywords ?? entry.tmdbKeywords;
  entry.creator ||= details.creator ?? '';
  if (!entry.year && validPublicationYear(details.year)) entry.year = details.year;
  entry.cover ||= coverURL(details.cover);
  if (entry.type === 'tv') entry.seasons = mergeSeasons(entry.seasons, details.seasons);
}

async function suggestBookGenres(entry) {
  const title = matchText(entry.title);
  const author = matchText(entry.creator);
  if (!title || entry.title.length < 2 || entry.title.length > 180) return;
  const search = [entry.title, entry.creator].filter(Boolean).join(' ');
  const exact = (matches) => matches.filter((match) => matchText(match.title) === title &&
    (!author || (match.creator ?? '').split(', ').some((name) => matchText(name) === author)));
  const saved = exact(savedBookMatches(entry.title));
  if (saved.length === 1 && allGenres(saved[0]).some((genre) => !/^(fiction|nonfiction)$/i.test(genre))) {
    entry.genres = saved[0].genres;
    entry.catalog = saved[0].catalog;
    entry.genreEvidence = saved[0].genreEvidence;
    entry.catalogGenres = saved[0].catalogGenres;
    return;
  }
  const matches = exact(await catalogMatches('book', entry.isbn || (search.length <= 180 ? search : entry.title)));
  const people = new Set(matches.map((match) => matchText(match.creator ?? '')));
  const editions = new Set(matches.map((match) => match.isbn).filter(Boolean));
  if (matches.length === 1 || (people.size === 1 && !people.has('') && editions.size <= 1 &&
      new Set(matches.map((match) => match.provider)).size > 1)) {
    const book = matches.find((match) => allGenres(match).length);
    if (!book) return;
    entry.genres = book.genres;
    entry.genreEvidence = book.genreEvidence;
    entry.catalogGenres = book.catalogGenres;
    if (book.provider !== 'private') entry.catalog = { provider: book.provider, id: book.id };
  }
}

function scheduleLookup() {
  const type = form.elements.type.value;
  const q = titleInput.value.trim();
  clearLookup();
  if (savingEntry || !types[type] || q.length < (type === 'single' ? 2 : 3) || q.length > 180) return;
  const version = lookupVersion;
  const saved = type === 'book' ? savedBookMatches(q) : savedScreenMatches(type, q);
  if (saved.length) {
    lookupPanel.hidden = false;
    renderSuggestions(type, q, type === 'book' ? 'openlibrary' : null, saved, [], true);
  }
  lookupTimer = setTimeout(() => showSuggestions(type, q, version), 350);
}

function validPublicationYear(year) {
  const value = Number(year);
  return Number.isInteger(value) && value >= 1800 && value <= 2100;
}

function bookDetailsFromMatches(selected, related) {
  const year = [selected, ...related].map((match) => match.year).find(validPublicationYear);
  const isbns = [...new Set(related.map((match) => match.isbn).filter(Boolean))];
  return { year, isbn: selected.isbn || (isbns.length === 1 ? isbns[0] : undefined) };
}

function enrichSelectedBook(match) {
  const work = genreEvidence?.openlibrary?.id;
  const volume = genreEvidence?.googlebooks?.id;
  const q = match.isbn || match.title;
  if (q.length > 180) return;
  const options = {};
  if (work) options.work = work;
  if (volume) options.volume = volume;
  const task = catalogMatches('book', q, options).then((matches) => {
    if (pendingBookGenres !== task) return;
    const same = matches.filter((candidate) =>
      (match.isbn && candidate.isbn === match.isbn) ||
      (work && candidate.genreEvidence?.openlibrary?.id === work) ||
      (volume && candidate.genreEvidence?.googlebooks?.id === volume) ||
      (match.creator && candidate.creator && matchText(candidate.creator) === matchText(match.creator) &&
        matchText(candidate.title) === matchText(match.title) && (!match.isbn || !candidate.isbn)));
    const enriched = same.find((candidate) => candidate.provider === match.provider && candidate.id === match.id)
      ?? same.find((candidate) => candidate.catalogGenres?.length);
    if (!enriched) {
      bookLookupMessage = 'No additional details found. You can enter the year and genres yourself.';
      return;
    }
    genreEvidence = { ...genreEvidence, ...enriched.genreEvidence };
    catalogGenres = allGenres({ catalogGenres, genres: enriched.catalogGenres });
    fillCatalogGenreField();
    const { year, isbn } = bookDetailsFromMatches(match, same);
    if (year && !form.elements.year.value) form.elements.year.value = year;
    if (isbn && !form.elements.isbn.value) form.elements.isbn.value = isbn;
    if (!catalogGenres.length) bookLookupMessage = 'The matching catalogs have no genres for this book. You can add tags below.';
  }).catch(() => {
    if (pendingBookGenres === task) bookLookupMessage = 'Catalog details are unavailable. You can still save this entry.';
  }).finally(() => {
    if (pendingBookGenres === task) {
      pendingBookGenres = undefined;
      syncEntryFields();
    }
  });
  pendingBookGenres = task;
}

function mergeSeasons(existing = [], incoming = []) {
  const merged = new Map(existing.map((season) => [season.number, season]));
  for (const season of incoming) {
    const previous = merged.get(season.number);
    merged.set(season.number, {
      number: season.number,
      title: season.title || previous?.title || '',
      episodes: season.episodes ?? previous?.episodes,
      status: previous?.status ?? 'Not started',
    });
  }
  return [...merged.values()].sort((a, b) => a.number - b.number);
}

function enrichSelectedScreen(type, id) {
  const task = getScreenDetails(type, id).then((details) => {
    if (pendingScreenDetails !== task || !details) return;
    releaseKind = details.releaseKind ?? releaseKind;
    if (!form.elements.creator.value && details.creator) form.elements.creator.value = details.creator;
    if (!form.elements.year.value && validPublicationYear(details.year)) form.elements.year.value = details.year;
    if (!form.elements.cover.value && !pastedCover && !(editingEntry?.hasPastedCover &&
        sameEntryTitle(editingEntry, { type, title: titleInput.value }))) {
      form.elements.cover.value = coverURL(details.cover);
    }
    catalogGenres = allGenres({ catalogGenres, genres: details.genres });
    tmdbKeywords = details.tmdbKeywords ?? tmdbKeywords;
    fillCatalogGenreField();
    syncEntryFields();
    if (type === 'tv') selectedSeasons = mergeSeasons(selectedSeasons, details.seasons);
  }).catch(() => {}).finally(() => {
    if (pendingScreenDetails === task) pendingScreenDetails = undefined;
  });
  pendingScreenDetails = task;
}

function selectSuggestion(match) {
  if (savingEntry) return;
  const type = form.elements.type.value;
  const nextCatalog = ['private', 'journal'].includes(match.provider)
    ? match.catalog : { provider: match.provider, id: match.id };
  const sameSelection = sameEntryTitle({ type, title: titleInput.value }, { type, title: match.title }) &&
    catalog?.id === nextCatalog?.id && catalog?.provider === nextCatalog?.provider;
  if (!sameSelection) clearEntryCover();
  pendingScreenDetails = undefined;
  pendingBookGenres = undefined;
  clearAutofilledGenres();
  catalog = nextCatalog;
  releaseKind = match.releaseKind;
  if (form.elements.type.value === 'tv') {
    const sameShow = editingEntry?.catalog?.id
      ? editingEntry.catalog.id === catalog?.id
      : editingEntry && matchText(editingEntry.title) === matchText(match.title) &&
        (!editingEntry.year || !match.year || Number(editingEntry.year) === Number(match.year));
    selectedSeasons = mergeSeasons(sameShow ? selectedSeasons : [], match.seasons);
  }
  genreEvidence = match.genreEvidence;
  catalogGenres = match.catalogGenres ?? [];
  tmdbKeywords = match.tmdbKeywords;
  if (['tmdb', 'itunes', 'musicbrainz'].includes(match.provider)) catalogGenres = match.genres;
  bookLookupMessage = '';
  titleInput.value = match.title;
  titleInput.setCustomValidity('');
  if (match.creator && (['album', 'single'].includes(type) || !form.elements.creator.value)) {
    form.elements.creator.value = match.creator;
  }
  if (match.isbn && !form.elements.isbn.value) form.elements.isbn.value = match.isbn;
  if (validPublicationYear(match.year) && !form.elements.year.value) {
    form.elements.year.value = match.year;
  }
  const cover = coverURL(match.cover);
  if (cover && !form.elements.cover.value && !pastedCover &&
      !(sameSelection && editingEntry?.hasPastedCover)) {
    if (cover.startsWith('data:')) {
      pastedCover = cover;
    } else {
      form.elements.cover.value = cover;
    }
  }
  const tags = [...splitGenreField(form.elements.genres.value),
    ...(['tmdb', 'itunes', 'musicbrainz'].includes(match.provider) ? [] : match.genres)];
  form.elements.genres.value = [...new Map(tags.map((tag) => [tag.toLowerCase(), tag])).values()].slice(0, 15).join(', ');
  fillCatalogGenreField();
  form.elements.genres.setCustomValidity('');
  clearLookup();
  if (form.elements.type.value === 'book') enrichSelectedBook(match);
  else if (['tmdb', 'musicbrainz'].includes(catalog?.provider)) enrichSelectedScreen(form.elements.type.value, catalog.id);
  syncEntryFields();
  titleInput.focus();
}

titleInput.addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (event.key === 'Escape' && !lookupPanel.hidden) {
    event.preventDefault();
    clearLookup();
  } else if (suggestions.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const count = suggestions.length;
    highlighted = highlighted < 0 && direction < 0 ? count - 1 : (highlighted + direction + count) % count;
    const options = lookupResults.querySelectorAll('[role="option"]');
    options.forEach((option, index) => {
      option.setAttribute('aria-selected', String(index === highlighted));
    });
    const option = options[highlighted];
    titleInput.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  } else if (event.key === 'Enter' && highlighted >= 0) {
    event.preventDefault();
    selectSuggestion(suggestions[highlighted]);
  }
});

function groupBookMatches(matches, query) {
  const works = new Map();
  const isbns = new Map();
  const isbnSearch = /^(?:\d{9}[\dXx]|\d{13})$/.test(query.replace(/[\s-]/g, ''));
  for (const match of matches) {
    const author = matchText(match.creator ?? '');
    const key = author ? `${matchText(match.title)}|${author}` : `${match.provider}:${match.id}`;
    const group = (match.isbn && isbns.get(match.isbn)) || works.get(key) ||
      { book: { ...match }, editions: new Set() };
    works.set(key, group);
    if (match.isbn) {
      isbns.set(match.isbn, group);
      group.editions.add(match.isbn);
    }
    // Keep the saved record as the representative, and borrow only missing work-level metadata.
    group.book.creator ||= match.creator;
    group.book.cover ||= match.cover;
    if (!validPublicationYear(group.book.year) && validPublicationYear(match.year)) group.book.year = match.year;
    group.book.genreEvidence = { ...match.genreEvidence, ...group.book.genreEvidence };
    group.book.catalogGenres = allGenres({ catalogGenres: group.book.catalogGenres, genres: match.catalogGenres });
    group.book.genres = allGenres({ genres: [...(group.book.genres ?? []), ...(match.genres ?? [])] }).slice(0, 15);
  }
  return [...new Set(works.values())].map(({ book, editions }) => ({
    ...book,
    isbn: isbnSearch || editions.size === 1 ? (book.isbn || [...editions][0]) : undefined,
    editions: editions.size,
  }));
}

function renderSuggestions(type, query, provider, saved, external, pending, error) {
  const selected = suggestions[highlighted];
  const mainBookSearch = type === 'book' && provider !== 'googlebooks';
  suggestions = mainBookSearch ? groupBookMatches([...external, ...saved], query) :
    type === 'book' ? external : mergeScreenMatches(saved, external);
  highlighted = selected ? suggestions.findIndex((match) => match.id === selected.id && match.provider === selected.provider) : -1;
  titleInput.setAttribute('aria-expanded', String(suggestions.length > 0));
  titleInput.removeAttribute('aria-activedescendant');
  lookupStatus.textContent = suggestions.length
    ? `${suggestions.length} suggestions${pending ? ' · searching…' : ''}`
    : pending ? 'Searching…' : error ? error.message :
      mainBookSearch ? 'No matches in your catalog or Open Library.'
        : type === 'book' ? 'No Google Books matches. Try an ISBN or enter the book manually.'
        : type === 'album' ? 'No matches. Try the album title and artist, or paste an Apple Music album link.'
          : type === 'single' ? 'No matches. Try the title and artist, or paste an Apple Music track link.'
          : 'No matches. Try a title with its release year, an IMDb link, or enter the details yourself.';
  lookupSourceToggle.hidden = type !== 'book';
  lookupSourceToggle.dataset.source = mainBookSearch ? 'googlebooks' : 'openlibrary';
  lookupSourceToggle.textContent = mainBookSearch ? 'Search Google Books' : 'Back to book search';
  $('#tmdbCredits').hidden = !['movie', 'tv'].includes(type) || !external.length;
  lookupResults.replaceChildren();
  let group = lookupResults;
  if (!mainBookSearch && suggestions.length) {
    const source = provider === 'googlebooks' ? 'Google Books search results' :
      external.some(({ provider }) => provider === 'musicbrainz') ? 'MusicBrainz and iTunes' :
        ['album', 'single'].includes(type) ? (saved.length ? 'Your journal and iTunes' : 'iTunes') :
        saved.length ? 'Your journal and TMDB' : 'TMDB';
    const section = document.createElement('li');
    section.className = 'lookup-group';
    section.setAttribute('role', 'group');
    section.setAttribute('aria-label', source);
    const heading = document.createElement('div');
    heading.className = 'lookup-source';
    heading.textContent = source;
    if (provider === 'googlebooks') {
      const logo = document.createElement('img');
      logo.src = 'https://books.google.com/googlebooks/images/poweredby.png';
      logo.alt = 'Powered by Google';
      heading.append(logo);
    }
    group = document.createElement('ul');
    group.setAttribute('role', 'presentation');
    section.append(heading, group);
    lookupResults.append(section);
  }
  for (const [index, match] of suggestions.entries()) {
    const listItem = document.createElement('li');
    listItem.id = `title-match-${index}`;
    listItem.setAttribute('role', 'option');
    listItem.setAttribute('aria-selected', String(index === highlighted));
    if (index === highlighted) titleInput.setAttribute('aria-activedescendant', listItem.id);
    const cover = coverURL(match.cover);
    if (cover) {
      const image = document.createElement('img');
      image.src = cover;
      image.alt = '';
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
      listItem.append(image);
    }
    const label = document.createElement('span');
    label.textContent = [match.title, match.creator, match.year].filter(Boolean).join(' · ');
    if (type !== 'book' && match.provider === 'journal') {
      const note = document.createElement('small');
      note.className = 'lookup-edition-note';
      note.textContent = 'Previously logged';
      label.append(note);
    }
    if (match.editions > 1) {
      const note = document.createElement('small');
      note.className = 'lookup-edition-note';
      note.textContent = `${match.editions} known editions · search by ISBN to pick one`;
      label.append(note);
    }
    listItem.append(label);
    if (match.provider === 'googlebooks') {
      const link = document.createElement('a');
      link.href = `https://books.google.com/books?id=${encodeURIComponent(match.id)}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'View on Google Books';
      link.addEventListener('click', (event) => event.stopPropagation());
      listItem.append(link);
    }
    listItem.addEventListener('mousedown', (event) => event.preventDefault());
    listItem.addEventListener('click', () => selectSuggestion(match));
    group.append(listItem);
  }
}

async function showSuggestions(type, q, version, provider = type === 'book' ? 'openlibrary' : null) {
  if (version !== lookupVersion || !dialog.open || savingEntry) return;
  lookupPanel.hidden = false;
  const saved = type === 'book' ? (provider === 'googlebooks' ? [] : savedBookMatches(q)) :
    savedScreenMatches(type, q);
  let matches = [];
  let error;
  renderSuggestions(type, q, provider, saved, matches, true);
  try {
    const options = provider ? { provider } : {};
    if (provider === 'openlibrary') options.autocomplete = '1';
    matches = await catalogMatches(type, q, options);
  } catch (reason) {
    error = reason instanceof SyntaxError ? new Error('Lookup unavailable. You can save manually.') : reason;
  }
  if (version === lookupVersion && dialog.open && !savingEntry) {
    renderSuggestions(type, q, provider, saved, matches, false, error);
  }
}

lookupSourceToggle.addEventListener('click', () => {
  const q = titleInput.value.trim();
  if (savingEntry || form.elements.type.value !== 'book' || q.length < 3 || q.length > 180) return;
  const provider = lookupSourceToggle.dataset.source;
  const version = ++lookupVersion;
  suggestions = [];
  highlighted = -1;
  showSuggestions('book', q, version, provider);
  titleInput.focus();
});
$('.close').addEventListener('click', () => dialog.close());
collection.addEventListener('error', (event) => {
  if (event.target instanceof HTMLImageElement) event.target.remove();
}, true);

async function showLatestDetails(entry) {
  showDetails(entry);
  if (storageMode !== 'neon' || !['movie', 'tv'].includes(entry.type)) return;
  try {
    const response = await entriesFetch(`/api/entries?id=${encodeURIComponent(entry.id)}`);
    if (!response.ok) return;
    const latest = await response.json();
    if (latest.id !== entry.id || !items.includes(entry)) return;
    if (JSON.stringify(latest.catalogGenres) === JSON.stringify(entry.catalogGenres) &&
        JSON.stringify(latest.tmdbKeywords) === JSON.stringify(entry.tmdbKeywords) &&
        latest.catalog?.id === entry.catalog?.id) return;
    const updated = {
      ...entry, catalog: latest.catalog, catalogGenres: latest.catalogGenres, tmdbKeywords: latest.tmdbKeywords,
    };
    items = items.map((item) => item === entry ? updated : item);
    invalidateRecommendations();
    if (active === 'review') renderSummary();
    if ($('#detailsDialog').open && detailedEntry === entry && !seasonControls.disabled) showDetails(updated);
  } catch {
    // Keep the loaded entry visible if the refresh is unavailable.
  }
}

let synopsisRequest = 0;

async function fetchSynopsis(entry) {
  const params = new URLSearchParams({ type: entry.type, view: 'synopsis', q: entry.title });
  const { catalog, genreEvidence } = entry;
  const values = {
    creator: entry.creator, year: entry.year, isbn: entry.isbn,
    id: catalog?.provider === 'tmdb' ? catalog.id : undefined,
    work: genreEvidence?.openlibrary?.id ?? (catalog?.provider === 'openlibrary' ? catalog.id : undefined),
    volume: genreEvidence?.googlebooks?.id ?? (catalog?.provider === 'googlebooks' ? catalog.id : undefined),
  };
  for (const [key, value] of Object.entries(values)) if (value) params.set(key, value);
  const response = await entriesFetch(`/api/lookup?${params}`);
  if (!response.ok) throw new Error('Synopsis lookup failed');
  return (await response.json()).synopsis;
}

async function loadSynopsis(entry) {
  const request = ++synopsisRequest;
  const section = $('#detailsSynopsis');
  const message = $('#synopsisText');
  section.hidden = !['book', 'movie', 'tv'].includes(entry.type);
  if (section.hidden) return;
  message.textContent = 'Loading synopsis…';
  try {
    const synopsis = await fetchSynopsis(entry);
    if (request === synopsisRequest) message.textContent = synopsis || 'No synopsis available.';
  } catch {
    if (request === synopsisRequest) message.textContent = 'Couldn’t load the synopsis.';
  }
}

const recommendationDialog = $('#recommendationDialog');
let previewedRecommendation;
const recommendationSaveDrafts = new Map();
const pendingRecommendationSaves = new Set();
const pendingRecommendationDismissals = new Set();
const recentRecommendationDismissals = new Map();
const undoDismissalButton = $('#undoRecommendationDismissal');

function renderDismissalUndo(type) {
  const dismissal = recentRecommendationDismissals.get(type);
  $('#recommendationUndo').hidden = !dismissal;
  $('#recommendationUndoMessage').textContent = dismissal?.error ??
    (dismissal ? `Hidden: ${dismissal.item.title}` : '');
  undoDismissalButton.disabled = Boolean(dismissal?.pending);
}

function recommendationKey(item, type) {
  return `${type}:${item.provider}:${item.id}`;
}

function savedRecommendationEntry(item, type) {
  return items.find((entry) => entry.type === type && entry.status === 'Want to try' &&
    (entry.catalog && item.provider && item.id
      ? entry.catalog.provider === item.provider && entry.catalog.id === item.id
      : matchText(entry.title) === matchText(item.title) &&
        (!entry.year || !item.year || Number(entry.year) === Number(item.year)) &&
        (!entry.creator || !item.creator || matchText(entry.creator) === matchText(item.creator))));
}

function recommendationAction(item, type) {
  const dismissing = pendingRecommendationDismissals.has(recommendationKey(item, type));
  if (type === 'music') return { label: 'Log this', disabled: dismissing };
  const saved = savedRecommendationEntry(item, type);
  const pending = pendingRecommendationSaves.has(recommendationKey(item, type));
  return { label: pending ? (saved ? 'Removing…' : 'Saving…') : saved ? 'Saved · Undo' : 'Want to try',
    disabled: pending || dismissing };
}

function setRecommendationAction(button, item, type) {
  const { label, disabled } = recommendationAction(item, type);
  button.textContent = label;
  button.disabled = disabled;
}

function updateRecommendationActions(item, type) {
  if (recommendationSections.get(active) === type) {
    const index = recommendationResults.get(type)?.titles.indexOf(item);
    collection.querySelectorAll(`.recommendation-pick[data-recommendation="${index}"]`)
      .forEach((button) => setRecommendationAction(button, item, type));
  }
  if (previewedRecommendation?.item === item && previewedRecommendation.type === type) {
    setRecommendationAction($('#saveRecommendation'), item, type);
  }
}

async function previewRecommendation(item, type) {
  const preview = { item, type };
  previewedRecommendation = preview;
  const message = $('#recommendationSynopsis');
  $('#recommendationTitle').textContent = item.title;
  $('#recommendationByline').textContent = [item.creator, item.releaseKind, item.year].filter(Boolean).join(' · ');
  setRecommendationAction($('#saveRecommendation'), item, type);
  $('#dismissRecommendation').disabled = pendingRecommendationDismissals.has(recommendationKey(item, type));
  $('#recommendationSaveStatus').textContent = '';
  message.textContent = type === 'music'
    ? [item.collectionName && `From ${item.collectionName}`, item.trackCount && `${item.trackCount} tracks`,
      item.releaseDate && `Released ${item.releaseDate}`, ...(item.genres ?? [])].filter(Boolean).join(' · ') ||
      'No release summary available.'
    : 'Loading synopsis…';
  recommendationDialog.showModal();
  if (type === 'music') return;
  try {
    const catalog = item.id && item.provider ? { id: item.id, provider: item.provider } : undefined;
    const synopsis = await fetchSynopsis({ ...item, type, catalog });
    if (previewedRecommendation === preview) message.textContent = synopsis || 'No synopsis available.';
  } catch {
    if (previewedRecommendation === preview) message.textContent = 'Couldn’t load the synopsis.';
  }
}

async function logRecommendation(item, type) {
  if (recommendationAction(item, type).disabled) return;
  if (type === 'music') {
    openEntryForm();
    if (!dialog.open) return;
    form.elements.type.value = item.type;
    form.elements.status.value = 'Finished';
    selectSuggestion(item);
    return;
  }
  if (recommendationAction(item, type).disabled || !['browser', 'neon'].includes(storageMode)) return;
  const key = recommendationKey(item, type);
  const saved = savedRecommendationEntry(item, type);
  pendingRecommendationSaves.add(key);
  updateRecommendationActions(item, type);
  const announce = (message) => {
    if (recommendationDialog.open && previewedRecommendation?.item === item) {
      $('#recommendationSaveStatus').textContent = message;
    } else if (recommendationSections.get(active) === type) {
      recommendationStatus.textContent = message;
    }
  };
  try {
    if (saved) {
      await removeEntry(String(saved.id), 'undo-want-to-try');
      announce(`Removed ${item.title} from Want to Try.`);
      return;
    }
    const id = recommendationSaveDrafts.get(key) ?? crypto.randomUUID();
    recommendationSaveDrafts.set(key, id);
    await persistEntry({
      id, date: Date.now(), type, status: 'Want to try', rating: null,
      title: item.title, creator: item.creator ?? '', year: validPublicationYear(item.year) ? item.year : '',
      format: '', note: '',
      cover: coverURL(item.cover), catalog: { provider: item.provider, id: item.id },
      genres: type === 'book' ? (item.genres ?? []).slice(0, 15) : [],
      genreEvidence: item.genreEvidence,
      catalogGenres: type === 'book' ? item.catalogGenres : item.genres,
      tmdbKeywords: item.tmdbKeywords,
    }, undefined, { keepRecommendations: true });
    recommendationSaveDrafts.delete(key);
    announce(`Saved ${item.title} to Want to Try.`);
  } catch {
    announce(saved ? 'Couldn’t undo this save. Try again.' : 'Couldn’t save this recommendation. Try again.');
  } finally {
    pendingRecommendationSaves.delete(key);
    updateRecommendationActions(item, type);
  }
}

async function dismissRecommendation(item, type, button) {
  const key = recommendationKey(item, type);
  if (pendingRecommendationSaves.has(key) || pendingRecommendationDismissals.has(key)) return;
  pendingRecommendationDismissals.add(key);
  button.disabled = true;
  updateRecommendationActions(item, type);
  try {
    const payload = {
      type: type === 'music' ? item.type : type,
      title: item.title, creator: item.creator ?? '', year: validPublicationYear(item.year) ? item.year : '',
      catalog: { provider: item.provider, id: item.id },
      genres: (item.genres ?? []).slice(0, 15),
      catalogGenres: item.catalogGenres,
      genreEvidence: item.genreEvidence,
      tmdbKeywords: item.tmdbKeywords,
    };
    const response = await postJSON('/api/entries?action=dismiss-recommendation', payload);
    if (!response.ok) throw new Error('Dismissal failed');
    recentRecommendationDismissals.set(type, { item, payload });
    if (recommendationDialog.open && previewedRecommendation?.item === item) recommendationDialog.close();
    invalidateRecommendations();
    render();
    if (recommendationSections.get(active) === type) undoDismissalButton.focus();
  } catch {
    const status = recommendationDialog.open && previewedRecommendation?.item === item
      ? $('#recommendationSaveStatus') : recommendationStatus;
    status.textContent = 'Couldn’t hide this recommendation. Try again.';
  } finally {
    pendingRecommendationDismissals.delete(key);
    button.disabled = false;
    updateRecommendationActions(item, type);
  }
}

undoDismissalButton.addEventListener('click', async () => {
  const type = recommendationSections.get(active);
  const dismissal = recentRecommendationDismissals.get(type);
  if (!dismissal || dismissal.pending) return;
  dismissal.pending = true;
  dismissal.error = undefined;
  renderDismissalUndo(type);
  try {
    const response = await postJSON('/api/entries?action=undo-dismiss-recommendation', dismissal.payload);
    if (!response.ok) throw new Error('Undo failed');
    if (recentRecommendationDismissals.get(type) === dismissal) recentRecommendationDismissals.delete(type);
    invalidateRecommendations();
    render();
  } catch {
    dismissal.pending = false;
    dismissal.error = 'Couldn’t undo the dismissal. Try again.';
    renderDismissalUndo(recommendationSections.get(active));
  }
});

$('#dismissRecommendation').addEventListener('click', (event) => {
  if (!previewedRecommendation) return;
  const { item, type } = previewedRecommendation;
  dismissRecommendation(item, type, event.currentTarget);
});

$('#saveRecommendation').addEventListener('click', () => {
  if (!previewedRecommendation) return;
  const { item, type } = previewedRecommendation;
  if (type === 'music') recommendationDialog.close();
  logRecommendation(item, type);
});

function showDetails(entry) {
  detailedEntry = entry;
  const source = $('#googleBookSource');
  const googleId = entry.genreEvidence?.googlebooks?.id ??
    (entry.catalog?.provider === 'googlebooks' ? entry.catalog.id : undefined);
  source.hidden = !googleId;
  if (!source.hidden) {
    source.querySelector('a').href = `https://books.google.com/books?id=${encodeURIComponent(googleId)}`;
  }
  const screenSource = $('#tmdbDetailsSource');
  screenSource.hidden = entry.catalog?.provider !== 'tmdb';
  if (!screenSource.hidden) {
    screenSource.href = `https://www.themoviedb.org/${entry.type}/${encodeURIComponent(entry.catalog.id)}`;
  }
  $('#editEntry').hidden = !['browser', 'neon'].includes(storageMode);
  $('#detailsTitle').textContent = entry.title;
  const logged = new Date(entry.date);
  const fields = [
    ['Type', entryTypeLabel(entry)],
    ['Rating', hasRating(entry) ? `${entry.rating} out of 5` : ''],
    [{ book: 'Author', movie: 'Director', tv: 'Creator', album: 'Artist', single: 'Artist' }[entry.type], entry.creator],
    ['Release year', entry.year],
    ['Format', entry.format],
    ['Genres', allGenres(entry).join(', ')],
    ['TMDB keywords', entry.tmdbKeywords?.join(', ')],
    ['Finished on', entry.finishedOn],
    ['Status', ['album', 'single'].includes(entry.type) ? '' : entry.status],
    ['Logged', Number.isFinite(logged.getTime()) ? logged.toLocaleDateString() : ''],
    ['Notes', entry.note],
  ];
  $('#detailsFields').innerHTML = fields.filter(([, value]) => value).map(([label, value]) =>
    `<dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd>`
  ).join('');
  $('#seasonNumber').value = '';
  $('#seasonError').hidden = true;
  renderSeasonTracker(entry);
  $('#detailsDialog').showModal();
  loadSynopsis(entry);
}

function renderSeasonTracker(entry) {
  $('#seasonTracker').hidden = entry.type !== 'tv';
  if (entry.type !== 'tv') return;
  const seasons = entry.seasons ?? [];
  const finished = seasons.filter((season) => season.status === 'Finished').length;
  $('#seasonCount').textContent = seasons.length
    ? `${finished} of ${seasons.length} seasons finished` : 'No seasons added yet.';
  $('#loadSeasons').hidden = entry.catalog?.provider !== 'tmdb';
  $('#seasonList').replaceChildren(...seasons.map((season) => {
    const row = document.createElement('li');
    const info = document.createElement('span');
    const fallback = season.number === 0 ? 'Specials' : `Season ${season.number}`;
    const title = season.title && season.title !== fallback ? `${fallback} · ${season.title}` : fallback;
    info.textContent = [title, season.episodes ? `${season.episodes} episodes` : ''].filter(Boolean).join(' · ');
    const select = document.createElement('select');
    select.setAttribute('aria-label', `${fallback} status`);
    select.dataset.season = String(season.number);
    select.replaceChildren(...seasonStatuses.map((status) => new Option(status, status)));
    select.value = season.status ?? 'Not started';
    row.append(info, select);
    return row;
  }));
}

async function updateSeasons(getSeasons, focusSeason) {
  if (seasonControls.disabled || detailedEntry?.type !== 'tv' ||
      !['browser', 'neon'].includes(storageMode)) return;
  const original = detailedEntry;
  const error = $('#seasonError');
  seasonControls.disabled = true;
  $('#editEntry').disabled = true;
  error.hidden = true;
  try {
    const seasons = await getSeasons(original);
    detailedEntry = await persistEntry({ ...original, seasons }, original);
    render();
    renderSeasonTracker(detailedEntry);
    $('#seasonNumber').value = '';
  } catch (cause) {
    renderSeasonTracker(original);
    error.textContent = cause instanceof Error ? cause.message : 'Couldn’t save season progress. Try again.';
    error.hidden = false;
  } finally {
    seasonControls.disabled = false;
    $('#editEntry').disabled = false;
    if (focusSeason != null) $('#seasonList').querySelector(`[data-season="${focusSeason}"]`)?.focus();
  }
}

$('#seasonList').addEventListener('change', (event) => {
  const select = event.target.closest('select[data-season]');
  if (!select) return;
  const number = Number(select.dataset.season);
  const status = select.value;
  updateSeasons((entry) => entry.seasons.map((season) =>
    season.number === number ? { ...season, status } : season), number);
});

$('#loadSeasons').addEventListener('click', () => updateSeasons(async (entry) => {
  const details = await getScreenDetails('tv', entry.catalog.id);
  if (!details?.seasons?.length) throw new Error('TMDB has no seasons for this show.');
  return mergeSeasons(entry.seasons, details.seasons);
}));

function addSeason() {
  const input = $('#seasonNumber');
  if (!input.value || !input.reportValidity()) {
    input.focus();
    return;
  }
  const number = Number(input.value);
  if (!Number.isInteger(number) || number < 0 || number > 1000) return;
  updateSeasons((entry) => {
    if (entry.seasons?.some((season) => season.number === number)) throw new Error('That season is already listed.');
    return mergeSeasons(entry.seasons, [{ number }]);
  }, number);
}

$('#addSeason').addEventListener('click', addSeason);
$('#seasonNumber').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  addSeason();
});
$('#detailsDialog').addEventListener('submit', (event) => {
  if (seasonControls.disabled) event.preventDefault();
});
$('#detailsDialog').addEventListener('cancel', (event) => {
  if (seasonControls.disabled) event.preventDefault();
});

$('#editEntry').addEventListener('click', () => {
  $('#detailsDialog').close();
  openEntryForm(detailedEntry);
});

async function changeEntryStatus(entry, status, button) {
  if (pendingStatusChanges.has(entry.id)) return;
  const updated = { ...entry, status };
  if (status === 'Finished') {
    const today = new Date();
    updated.finishedOn = [
      today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    ].join('-');
  }
  pendingStatusChanges.add(entry.id);
  button.disabled = true;
  try {
    await persistEntry(updated, entry);
    render();
    if (document.activeElement === document.body && !$('#addTop').hidden) $('#addTop').focus();
  } catch {
    alert('Couldn’t change the status. Try again.');
  } finally {
    pendingStatusChanges.delete(entry.id);
    button.disabled = false;
  }
}

collection.addEventListener('click', (event) => {
  const pick = event.target.closest('.recommendation-pick, .recommendation-dismiss') ??
    event.target.closest('.recommendation-card')?.querySelector('.recommendation-preview');
  if (pick) {
    const type = recommendationSections.get(active);
    const item = recommendationResults.get(type)?.titles[Number(pick.dataset.recommendation)];
    if (!item || savingEntry) return;
    if (pick.classList.contains('recommendation-preview')) previewRecommendation(item, type);
    else if (pick.classList.contains('recommendation-dismiss')) dismissRecommendation(item, type, pick);
    else logRecommendation(item, type);
    return;
  }
  const tile = event.target.closest('.media-card');
  if (!tile || event.target.closest('.delete')) return;
  const id = tile.querySelector('.open-entry').dataset.entryId;
  const entry = items.find((item) => String(item.id) === id);
  if (!entry) return;
  const statusButton = event.target.closest('.quick-status');
  if (statusButton) changeEntryStatus(entry, statusButton.dataset.status, statusButton);
  else showLatestDetails(entry);
});

async function removeEntry(id, action) {
  const remaining = () => items.filter((entry) => String(entry.id) !== id);
  if (storageMode === 'neon') {
    const query = new URLSearchParams({ id });
    if (action) query.set('action', action);
    const response = await entriesFetch(`/api/entries?${query}`, { method: 'DELETE' });
    if (!response.ok) throw new Error('Delete failed');
    items = remaining();
  } else {
    saveLocally(remaining());
  }
  pastedCoverCache.delete(id);
}

collection.addEventListener('click', async (event) => {
  const button = event.target.closest('.delete');
  if (!button || !['browser', 'neon'].includes(storageMode) ||
      !confirm('Peel this one out of the scrapbook?')) return;
  button.disabled = true;
  try {
    await removeEntry(button.dataset.id);
    invalidateRecommendations();
    render();
  } catch {
    button.disabled = false;
    alert('Couldn’t remove this entry. Try again.');
  }
});

form.elements.title.addEventListener('input', () => form.elements.title.setCustomValidity(''));
form.addEventListener('invalid', (event) => {
  if (moreDetails.contains(event.target)) moreDetails.open = true;
}, true);
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (savingEntry || $('.submit').disabled || !['browser', 'neon'].includes(storageMode)) return;
  const data = new FormData(form);
  const title = data.get('title').trim();
  if (!title) {
    form.elements.title.setCustomValidity('Enter a title.');
    form.elements.title.reportValidity();
    return;
  }
  const genres = splitGenreField(data.get('genres')).filter((genre) =>
    !autofilledGenreKeys.has(genre.toLowerCase()));
  if (genres.length > 15 || genres.some((genre) => genre.length > 60)) {
    moreDetails.open = true;
    form.elements.genres.setCustomValidity('Use up to 15 genres, each 60 characters or fewer.');
    form.elements.genres.reportValidity();
    return;
  }

  const original = editingEntry;
  const status = data.get('status') ?? 'Finished';
  const entry = {
    id: original?.id ?? crypto.randomUUID(),
    date: original?.date ?? Date.now(),
    type: data.get('type'),
    title,
    creator: data.get('creator').trim(),
    isbn: data.get('isbn')?.trim() || undefined,
    cover: coverURL(data.get('cover')) || pastedCover,
    format: data.get('format').trim(),
    year: data.get('year'),
    status,
    note: data.get('note').trim(),
    rating: ratedStatuses.has(status)
      ? (data.get('rating') ? Number(data.get('rating')) : null) : original?.rating ?? null,
    genres: [...new Map(genres.map((genre) => [genre.toLowerCase(), genre])).values()],
    finishedOn: data.get('finishedOn') || undefined,
    catalog,
    releaseKind,
    seasons: data.get('type') === 'tv' ? selectedSeasons : undefined,
    genreEvidence,
    catalogGenres,
    tmdbKeywords,
    color: original?.color,
    pageId: original?.pageId,
  };
  savingEntry = true;
  clearLookup();
  $('.submit').disabled = true;
  $('#saveError').hidden = true;
  $('#saveError').textContent = 'Couldn’t save this entry. Check the details and try again.';
  const saveStatus = $('#entrySaveStatus');
  try {
    if (pendingBookGenres) {
      saveStatus.hidden = false;
      saveStatus.textContent = 'Finishing the genre lookup…';
      await pendingBookGenres;
      entry.genreEvidence = genreEvidence;
      entry.catalogGenres = catalogGenres;
      entry.year ||= form.elements.year.value;
      entry.isbn ||= form.elements.isbn.value.trim() || undefined;
      saveStatus.textContent = 'Saving entry…';
    }
    const screenLookup = pendingScreenDetails;
    if (screenLookup) {
      saveStatus.hidden = false;
      saveStatus.textContent = 'Finishing the movie or TV lookup…';
      await screenLookup;
      entry.creator ||= form.elements.creator.value.trim();
      entry.year ||= form.elements.year.value;
      entry.cover ||= coverURL(form.elements.cover.value);
      entry.catalogGenres = catalogGenres;
      entry.tmdbKeywords = tmdbKeywords;
      entry.releaseKind = releaseKind;
      if (entry.type === 'tv') entry.seasons = selectedSeasons;
      saveStatus.textContent = 'Saving entry…';
    }
    if (!original && entry.type === 'book' && !entry.genres.length && !entry.catalog) {
      saveStatus.hidden = false;
      saveStatus.textContent = 'Checking book catalogs for genres…';
      // A missing or unavailable catalog match should never stop a journal entry from saving.
      await suggestBookGenres(entry).catch(() => {});
      saveStatus.textContent = 'Saving entry…';
    }
    if (!screenLookup && ['movie', 'tv'].includes(entry.type)) {
      saveStatus.hidden = false;
      saveStatus.textContent = 'Checking TMDB for a title match…';
      await suggestScreenDetails(entry).catch(() => {});
      saveStatus.textContent = 'Saving entry…';
    }
    if (!original && pages.some(({ id }) => id === active)) entry.pageId = active;
    await persistEntry(entry, original);
  } catch (error) {
    if (error instanceof Error) $('#saveError').textContent = error.message;
    $('#saveError').hidden = false;
    return;
  } finally {
    savingEntry = false;
    saveStatus.hidden = true;
    $('.submit').disabled = false;
  }
  search.value = '';
  if (active === 'current' && entry.status !== 'In progress') active = entry.type;
  if (active === 'want-to-try' && entry.status !== 'Want to try') active = entry.type;
  if (active === 'repeats' && !repeatStatuses.has(entry.status)) active = entry.type;
  if (types[active]) active = entry.type;
  if (entry.status === 'Want to try') active = 'want-to-try';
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
        journalStartup.hidden = true;
        signIn.hidden = false;
        const mount = $('#clerkSignInMount');
        const appearance = {
          variables: { colorPrimary: '#80485c', colorBackground: '#fffbf1', borderRadius: '12px' },
        };
        const options = { routing: 'hash', forceRedirectUrl: '/', appearance };
        if (new URLSearchParams(location.search).get('auth') === 'signup') {
          clerk.mountSignUp(mount, { ...options, signInUrl: '/' });
        } else {
          clerk.mountSignIn(mount, { ...options, signUpUrl: '/?auth=signup' });
        }
        return;
      }
      clerk.mountUserButton($('#clerkAccount'));
      const accountId = clerk.user?.id ?? clerk.session.user?.id;
      if (accountId) activeSectionKey += `:${accountId}`;
      const initialSessionId = clerk.session.id;
      clerk.addListener(({ session }) => {
        if (session?.id !== initialSessionId) location.reload();
      });
    }
    await loadEntries();
  } catch {
    storageMode = 'unavailable';
    journalStartup.hidden = false;
    journalStartup.textContent = 'Could not start sign-in. Check Clerk settings and reload.';
  }
}

start();
