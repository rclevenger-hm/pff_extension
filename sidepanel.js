import { cleanText, findPlayers, indexPlayers } from './lib/players.js';
import { DESTINATIONS, researchUrl, sanitizeFavorites } from './lib/destinations.js';
import { DIRECTORY_KEY, DIRECTORY_ORIGIN, MAX_AGE_MS } from './lib/directory.js';
import { icon, element, normalizeTheme, recentIds, directoryAge } from './lib/ui.js';
import { RESET_KEY, pffFailureKey } from './lib/sessions.js';

const $ = id => document.getElementById(id);
const views = ['research', 'sources', 'settings'];
const sourceMarks = { pff: 'PFF', pfr: 'PFR', espn: 'E', news: 'N', youtube: 'YT' };
let index = [], selected = null, favorites = sanitizeFavorites(), recents = [];
let directory = { needsPermission: true }, filters = { position: '', team: '' };
let windowId, debounce, expiryTimer, ready = false, busy = false;
let view = 'research', lastRequestAt = null, restoreId = null, selectOnLoad = false;
let sessionGeneration = null, resetVersion = 0, removing = false, pendingRequest;
let pffFailure, pffPending = false;
const scrollPositions = new Map();
const query = () => cleanText($('query').value);
const metadata = player => `${player.team || 'No team listed'} · ${player.position || 'Unknown position'}`;
const initials = player => player.name.split(/\s/).map(part => part[0]).slice(0, 2).join('');
function feedback(message = '') { $('feedback-text').textContent = message; $('feedback').hidden = !message; }
function announce(message) { $('announcement').textContent = message; }
function renderPffFailure(failure) {
  const notice = $('pff-recovery');
  const restoreFocus = !failure && notice.contains(document.activeElement);
  pffFailure = failure;
  notice.hidden = !failure;
  const snippet = cleanText(failure?.query, 70);
  const suffix = failure?.query && Array.from(failure.query).length > 70 ? '…' : '';
  $('pff-recovery-text').textContent = failure ? `PFF search could not open for “${snippet}${suffix}”.` : '';
  if (restoreFocus) (view === 'settings' ? $('main') : $('query')).focus({ preventScroll: true });
}
async function handlePffRecovery(type) {
  if (!pffFailure || pffPending) return;
  const id = pffFailure.id;
  pffPending = true;
  const controls = ['retry-pff-search', 'dismiss-pff-search'].map($);
  controls.forEach(button => button.setAttribute('aria-disabled', 'true'));
  feedback();
  try {
    const result = await chrome.runtime.sendMessage({ type, windowId, id });
    if (!result) throw new Error('No response');
    if (result.error && pffFailure?.id === id) feedback(result.error);
    if ((result.ok || result.obsolete) && pffFailure?.id === id) renderPffFailure(null);
  } catch {
    if (pffFailure?.id === id) feedback('Could not update PFF search recovery. Try again.');
  } finally {
    pffPending = false;
    controls.forEach(button => button.removeAttribute('aria-disabled'));
  }
}
function saveSession() {
  if (windowId === undefined || !ready) return;
  chrome.runtime.sendMessage({ type: 'saveResearchSession', windowId, generation: sessionGeneration,
    state: { query: query(), selectedId: selected?.id || null, recentIds: [...recents], lastRequestAt } })
    .then(result => { if (!result || result.error) throw new Error('Session save failed'); })
    .catch(() => feedback('Could not save your session. Your research links still work.'));
}
function resetResearch(generation) {
  if (generation === sessionGeneration) return;
  sessionGeneration = generation; resetVersion++;
  recents = []; selected = null; restoreId = null; selectOnLoad = false;
  if (ready) search();
}
function showView(next, focus = false) {
  if (!views.includes(next)) return;
  scrollPositions.set(view, window.scrollY); view = next;
  for (const name of views) $('view-' + name).hidden = name !== view;
  for (const button of document.querySelectorAll('[data-view]')) {
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('search-bar').hidden = view === 'settings'; $('filters').open = false;
  window.scrollTo(0, scrollPositions.get(view) || 0);
  if (focus) $('main').focus({ preventScroll: true });
}
function applyTheme(value) {
  const theme = normalizeTheme(value); $('theme').value = theme;
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}
function sourceLink(source, name) {
  const link = element('a'); link.href = researchUrl(source.id, name, selected);
  link.target = '_blank'; link.rel = 'noopener noreferrer'; link.title = `${source.note} Opens in a new tab.`;
  return link;
}
function renderSources() {
  const name = selected?.name || query();
  $('research-links').hidden = !name;
  $('research-context').textContent = selected ? `${name} · Your favorites` : `Search your favorites for “${name}”`;
  $('source-context').textContent = selected ? `${name} · ${metadata(selected)}` : name ? `Searching for “${name}”` : 'Search for a player to open sources. You can choose favorites now.';
  $('quick-sources').replaceChildren(); $('sources').replaceChildren();
  $('no-favorites').hidden = favorites.length > 0;
  for (const source of DESTINATIONS) {
    const favorite = favorites.includes(source.id);
    if (favorite && name) {
      const link = sourceLink(source, name); link.className = 'quick-source';
      const top = element('span', undefined, 'quick-source-top'); top.append(element('span', sourceMarks[source.id], 'source-mark'), icon('sources'));
      const text = element('span'); text.append(element('strong', source.name), element('small', source.category));
      link.append(top, text); $('quick-sources').append(link);
    }
    const row = element('div', undefined, 'source-row');
    const content = element('div', undefined, 'source-content');
    const label = name ? sourceLink(source, name) : element('strong'); label.append(document.createTextNode(source.name));
    if (name) label.append(icon('sources'));
    content.append(label, element('small', source.category), element('small', source.note, 'source-note'));
    const button = element('button', undefined, 'favorite'); button.type = 'button'; button.dataset.source = source.id;
    button.setAttribute('aria-label', `Favorite ${source.name}`); button.setAttribute('aria-pressed', String(favorite)); button.append(icon('star'));
    button.addEventListener('click', async () => {
      const next = favorite ? favorites.filter(id => id !== source.id) : [...favorites, source.id];
      try {
        await chrome.storage.local.set({ favoriteSources: next }); favorites = next; renderSources();
        document.querySelector(`[data-source="${source.id}"]`)?.focus({ preventScroll: true });
        announce(`${source.name} ${favorite ? 'removed from' : 'added to'} favorites.`);
      } catch { feedback('Could not save your favorite sources. Try again.'); }
    });
    row.append(element('span', sourceMarks[source.id], 'source-mark'), content, button); $('sources').append(row);
  }
}
function renderRecents() {
  const players = recents.map(id => index.find(item => item.player.id === id)?.player).filter(Boolean);
  $('recent-section').hidden = Boolean(query()) || !players.length; $('recents').replaceChildren();
  for (const player of players) {
    const button = element('button', undefined, 'recent-player'); button.type = 'button';
    const identity = element('span'); identity.append(element('strong', player.name), element('small', metadata(player)));
    button.append(element('span', initials(player), 'avatar'), identity, icon('chevron'));
    button.addEventListener('click', () => { $('query').value = player.name; showProfile(player, true); }); $('recents').append(button);
  }
}
function showProfile(player, focus = false, remember = true) {
  selected = player; restoreId = null;
  $('welcome').hidden = true; $('recent-section').hidden = true; $('results-section').hidden = true; $('profile').hidden = false; $('clear-search').hidden = false;
  $('player-name').textContent = player.name; $('player-context').textContent = metadata(player);
  $('player-status').textContent = player.active ? 'Listed active' : 'Listed inactive';
  $('player-status').title = 'Status in the downloaded directory; not a live injury report.';
  $('player-number').textContent = player.number ? `#${player.number}` : '';
  $('player-facts').replaceChildren();
  const height = player.height && /^\d+$/.test(player.height) ? `${Math.floor(Number(player.height) / 12)}′ ${Number(player.height) % 12}″` : player.height;
  const experience = player.experience === '0' ? 'Rookie' : player.experience ? `${player.experience} ${player.experience === '1' ? 'year' : 'years'}` : null;
  for (const [label, value, className] of [['Age', player.age], ['Height', height], ['Weight', player.weight ? `${player.weight} lb` : null], ['College', player.college, 'wide'], ['Experience', experience]]) {
    const cell = element('div', undefined, className); cell.append(element('dt', label), element('dd', value || '—')); $('player-facts').append(cell);
  }
  $('profile-provenance').textContent = `Sleeper · ${directoryAge(directory.directory?.fetchedAt)}. Not a live injury report.`;
  if (remember) recents = recentIds(recents, player.id);
  renderSources(); saveSession();
  if (focus) { $('back').focus(); $('profile').scrollIntoView({ block: 'start' }); }
}
function activeFilterCount() { return Number($('inactive').checked) + Number(Boolean(filters.position)) + Number(Boolean(filters.team)); }
function renderFilters() {
  const count = activeFilterCount(); $('filter-label').textContent = count ? `Filters · ${count}` : 'Filters'; $('filters').dataset.active = String(count > 0);
  for (const [field, id, label] of [['position', 'position-filter', 'All positions'], ['team', 'team-filter', 'All teams']]) {
    const select = $(id); const values = [...new Set(index.map(item => item.player[field]).filter(Boolean))].sort();
    // Keep the saved filter visible even if its team no longer occurs in the latest snapshot.
    if (filters[field] && !values.includes(filters[field])) values.push(filters[field]);
    select.replaceChildren(new Option(label, ''), ...values.map(value => new Option(value, value))); select.value = filters[field];
  }
}
function saveFilters() {
  chrome.storage.local.set({ researchFilters: filters, includeInactive: $('inactive').checked }).catch(() => feedback('Could not save your filters.'));
}
function resetFilters() {
  filters = { position: '', team: '' }; $('inactive').checked = false; renderFilters(); search(); saveFilters();
}
function search(autoSelect = false, focus = false) {
  restoreId = null; selected = null; $('profile').hidden = true;
  const name = query(); $('clear-search').hidden = !name; $('welcome').hidden = Boolean(name); $('results-section').hidden = !name;
  $('results').replaceChildren(); $('no-results').hidden = true;
  renderRecents();
  if (!name) { renderSources(); saveSession(); return; }
  const filtered = index.filter(item => (!filters.position || item.player.position === filters.position) && (!filters.team || item.player.team === filters.team));
  const result = findPlayers(filtered, name, { includeInactive: $('inactive').checked });
  if (autoSelect && result.exact) { showProfile(result.exact, focus); return; }
  $('result-count').textContent = String(result.total);
  $('result-status').textContent = result.total ? `${result.total > 20 ? `Showing 20 of ${result.total} matches. Refine your search.` : 'Choose by team and position.'}` : index.length ? 'Try another name or open a research source below.' : 'Enable profiles above, or open a research source below.';
  $('no-results').hidden = result.total > 0 || !index.length;
  $('no-results-help').textContent = activeFilterCount() ? 'Your filters may be hiding this player. Reset them, or try a different name.' : 'Try a full name, check the spelling, or include inactive players in Filters.';
  $('empty-reset').hidden = !activeFilterCount();
  for (const match of result.matches) {
    const button = element('button', undefined, 'candidate'); button.type = 'button';
    button.dataset.playerId = match.player.id;
    const identity = element('span', undefined, 'identity');
    identity.append(element('strong', match.player.name), element('small', `${metadata(match.player)}${match.player.active ? '' : ' · Inactive'}`), element('span', match.kind, 'match-kind'));
    button.append(element('span', initials(match.player), 'avatar'), identity, icon('chevron'));
    button.addEventListener('click', () => showProfile(match.player, true));
    const li = element('li'); li.append(button); $('results').append(li);
  }
  renderSources(); saveSession();
}
function returnToMatches() {
  const playerId = selected?.id;
  search();
  const previous = [...$('results').querySelectorAll('.candidate')].find(button => button.dataset.playerId === playerId);
  (previous || $('query')).focus();
}
function renderDirectory() {
  const cached = directory.directory, fresh = cached && Date.now() - cached.fetchedAt < MAX_AGE_MS;
  const problem = directory.error || directory.stale || (cached && !fresh);
  $('onboarding').hidden = Boolean(index.length);
  $('directory-shortcut').dataset.status = busy ? 'loading' : problem ? 'stale' : cached ? 'ready' : 'setup';
  $('connection-label').textContent = busy ? 'Loading' : problem ? 'Review' : cached ? 'Profiles' : 'Set up';
  $('directory-count').textContent = index.length ? index.length.toLocaleString() : 'Not enabled';
  $('directory-status').textContent = busy ? 'Downloading player profiles…' : directory.error || (cached ? 'Ready for local searches. Listings may lag roster changes.' : 'Enable free player profiles. No account needed.');
  $('directory-time').textContent = cached ? `${directoryAge(cached.fetchedAt)} · ${new Date(cached.fetchedAt).toLocaleString()}` : 'Your searches stay on this device.';
  $('directory-warning').hidden = !problem;
  $('directory-warning-text').textContent = cached ? 'Using the last download. Player details may be out of date.' : directory.error || 'Player profiles are unavailable. Research links still work.';
  $('load-directory').textContent = busy ? 'Loading profiles…' : directory.needsPermission ? 'Enable player profiles' : directory.error ? 'Retry download' : fresh ? 'Up to date' : 'Refresh profiles';
  $('load-directory').disabled = busy || removing || Boolean(fresh && !directory.error && !directory.needsPermission);
  $('enable-directory').disabled = busy || removing; $('enable-directory').textContent = busy ? 'Loading profiles…' : 'Enable player profiles';
  $('clear-directory').disabled = busy || removing || !cached;
  $('remove-details').hidden = !cached;
  clearTimeout(expiryTimer);
  if (fresh && !busy) expiryTimer = setTimeout(renderDirectory, Math.max(1, cached.fetchedAt + MAX_AGE_MS - Date.now()));
}
async function refreshDirectory() {
  if (busy || removing) return;
  const startedAtReset = resetVersion;
  busy = true; renderDirectory();
  try {
    const result = await chrome.runtime.sendMessage({ type: 'loadDirectory' });
    if (!result) throw new Error('No response');
    // A completed response may arrive after another window removed its data.
    if (startedAtReset !== resetVersion) return;
    directory = result; index = result.directory ? indexPlayers(result.directory.players) : []; renderFilters();
    const player = index.find(item => item.player.id === (selected?.id || restoreId))?.player;
    if (player) showProfile(player, false, false); else search(selectOnLoad);
    selectOnLoad = false;
  } catch { if (startedAtReset === resetVersion) directory = { ...directory, error: 'Could not load player profiles. Retry from Settings. Research links still work.' }; }
  finally { busy = false; renderDirectory(); }
}
async function enableDirectory() {
  feedback();
  try {
    // Keep the optional permission request inside the user's click handler.
    const granted = await chrome.permissions.request({ origins: [DIRECTORY_ORIGIN] });
    if (granted) await refreshDirectory(); else feedback('Profiles were not enabled. You can still use every research source.');
  } catch { feedback('Could not enable player profiles. Try again.'); }
}
async function acceptRequest(request) {
  if (!request?.query || (request.requestedAt && request.requestedAt === lastRequestAt)) return;
  clearTimeout(debounce); lastRequestAt = request.requestedAt || null;
  filters = { position: '', team: '' }; renderFilters(); saveFilters();
  $('query').value = cleanText(request.query); showView('research'); selectOnLoad = !index.length; search(true);
  $('query').focus({ preventScroll: true });
}
for (const node of document.querySelectorAll('[data-icon]')) node.replaceChildren(icon(node.dataset.icon));
for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => showView(button.dataset.view, true));
for (const id of ['directory-shortcut', 'review-directory']) $(id).addEventListener('click', () => showView('settings', true));
$('all-sources').addEventListener('click', () => showView('sources', true));
for (const id of ['load-directory', 'enable-directory']) $(id).addEventListener('click', enableDirectory);
$('retry-pff-search').addEventListener('click', () => handlePffRecovery('retryPffSearch'));
$('dismiss-pff-search').addEventListener('click', () => handlePffRecovery('dismissPffSearch'));
$('dismiss-feedback').addEventListener('click', () => { feedback(); $('query').focus(); });
$('clear-directory').addEventListener('click', async () => {
  if (removing) return;
  removing = true; renderDirectory();
  let removed = false;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'clearDirectory' });
    if (!result || result.error) throw new Error('Directory removal failed');
    resetResearch(result.generation);
    recents = []; directory = { needsPermission: true }; index = []; selected = null; restoreId = null; selectOnLoad = false;
    renderFilters(); search(); renderDirectory();
    removed = true; announce('Downloaded directory and recently viewed players removed from every window.');
  } catch { feedback('Could not remove the downloaded directory. Try again.'); }
  finally { removing = false; renderDirectory(); if (removed) $('load-directory').focus(); }
});
$('search-form').addEventListener('submit', event => { event.preventDefault(); clearTimeout(debounce); if (ready) { showView('research'); search(true, true); } });
$('query').addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(() => { if (ready) search(); }, 150); });
$('clear-search').addEventListener('click', () => { clearTimeout(debounce); $('query').value = ''; search(); $('query').focus(); });
$('back').addEventListener('click', returnToMatches);
for (const button of document.querySelectorAll('[data-example]')) button.addEventListener('click', () => { $('query').value = button.dataset.example; search(true, true); });
for (const id of ['inactive', 'position-filter', 'team-filter']) $(id).addEventListener('change', () => {
  filters = { position: $('position-filter').value, team: $('team-filter').value }; renderFilters(); search(); saveFilters();
});
for (const id of ['reset-filters', 'empty-reset']) $(id).addEventListener('click', () => { resetFilters(); if (id === 'empty-reset') $('query').focus(); });
$('clear-recents').addEventListener('click', () => { recents = []; renderRecents(); saveSession(); $('query').focus(); announce('Recently viewed players cleared.'); });
$('theme').addEventListener('change', () => {
  applyTheme($('theme').value); chrome.storage.local.set({ uiTheme: $('theme').value }).catch(() => feedback('Could not save your appearance preference.'));
});
document.addEventListener('click', event => { if (!$('filters').contains(event.target)) $('filters').open = false; });
document.addEventListener('keydown', event => {
  const editing = event.target.matches('input, textarea, select, [contenteditable="true"]');
  if (event.key === '/' && !editing && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); showView('research'); $('query').focus(); $('query').select(); }
  if (event.key === 'Escape') {
    if ($('filters').open) { $('filters').open = false; $('filters').querySelector('summary').focus(); }
    else if (view === 'research' && selected) { returnToMatches(); }
    else if (event.target === $('query') && query()) { clearTimeout(debounce); $('query').value = ''; search(); }
    else return;
    event.preventDefault();
  }
  if (view !== 'research' || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
  const buttons = [...$('results').querySelectorAll('button')]; const current = buttons.indexOf(event.target);
  if (event.target === $('query') && event.key === 'ArrowDown' && buttons.length) { event.preventDefault(); buttons[0].focus(); }
  else if (current >= 0) { event.preventDefault(); (buttons[current + (event.key === 'ArrowDown' ? 1 : -1)] || (event.key === 'ArrowUp' ? $('query') : buttons[current])).focus(); }
});
async function initialize() {
  try {
    const win = await chrome.windows.getCurrent(); windowId = win.id;
    const recoveryKey = pffFailureKey(windowId);
    let recoveryChanged = false;
    // Listen before loading state so a concurrent removal cannot restore an old snapshot.
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'session' && changes[recoveryKey]) {
        recoveryChanged = true;
        // A retry briefly consumes the record before opening the tab. Keep the
        // controls stable until its reply in case the same record is restored.
        const next = changes[recoveryKey].newValue;
        if (next || !pffPending) renderPffFailure(next);
      }
      if (area === 'session' && changes[RESET_KEY]) resetResearch(changes[RESET_KEY].newValue ?? null);
      if (area === 'session' && changes[`research:${windowId}`]) {
        const request = changes[`research:${windowId}`].newValue;
        if (ready) acceptRequest(request); else pendingRequest = request;
      }
      if (area === 'local' && changes.favoriteSources) {
        const focusedSource = document.activeElement?.dataset.source;
        favorites = sanitizeFavorites(changes.favoriteSources.newValue); renderSources();
        if (DESTINATIONS.some(source => source.id === focusedSource)) document.querySelector(`[data-source="${focusedSource}"]`)?.focus({ preventScroll: true });
      }
      if (area === 'local' && changes.uiTheme) applyTheme(changes.uiTheme.newValue);
      if (area === 'local' && changes[DIRECTORY_KEY] && !changes[DIRECTORY_KEY].newValue) {
        resetVersion++; // Also invalidate reads started between the session reset and cache deletion.
        index = []; selected = null; restoreId = null; recents = []; selectOnLoad = false;
        directory = { needsPermission: true }; renderFilters(); search(); renderDirectory();
      }
    });
    // Do not let a failed recovery lookup block normal player research.
    chrome.storage.session.get(recoveryKey).then(data => {
      if (!recoveryChanged) renderPffFailure(data[recoveryKey]);
    }).catch(() => {});
    const prefs = await chrome.storage.local.get(['favoriteSources', 'includeInactive', 'researchFilters', 'uiTheme']);
    favorites = sanitizeFavorites(prefs.favoriteSources); $('inactive').checked = prefs.includeInactive === true;
    filters = { position: cleanText(prefs.researchFilters?.position, 20), team: cleanText(prefs.researchFilters?.team, 20) }; applyTheme(prefs.uiTheme);
    $('version').textContent = chrome.runtime.getManifest().version;
    const startedAtReset = resetVersion;
    const loaded = await chrome.runtime.sendMessage({ type: 'loadResearchSession', windowId });
    if (!loaded || loaded.error) throw new Error('Session load failed');
    const saved = loaded.state;
    if (startedAtReset === resetVersion) {
      sessionGeneration = loaded.generation;
      recents = recentIds(saved?.recentIds); restoreId = saved?.selectedId || null;
    }
    if (saved) { $('query').value = cleanText(saved.query); lastRequestAt = saved.lastRequestAt; }
    const selectedBeforeSearch = restoreId;
    ready = true; renderFilters(); search(); restoreId = selectedBeforeSearch;
    await acceptRequest(pendingRequest || loaded.request);
    await chrome.action.setBadgeText({ text: '' }); await chrome.action.setTitle({ title: 'PFF Search · Player research' });
    await refreshDirectory();
    if (!$('pff-recovery').contains(document.activeElement)) $('query').focus({ preventScroll: true });
  } catch { feedback('Could not initialize the panel. Reload the extension and try again.'); }
}
initialize();
