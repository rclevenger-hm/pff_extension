import { normalizeDirectory } from './players.js';
export const DIRECTORY_KEY = 'playerDirectoryV1';
export const DIRECTORY_ORIGIN = 'https://api.sleeper.app/*';
export const DIRECTORY_URL = 'https://api.sleeper.app/v1/players/nfl';
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
let inFlight, saving, clearing;
let generation = 0;
const removed = () => ({ directory: null, needsPermission: true });

// Fence the current download immediately, then wait only for a storage write
// that has already started, not for a stalled network response.
export function clearDirectory(storage, revokeAndClearSessions) {
  generation++;
  const previous = clearing;
  const pendingSave = saving;
  const operation = (async () => {
    await previous?.catch(() => {});
    await pendingSave?.catch(() => {});
    const result = await revokeAndClearSessions();
    await storage.remove(DIRECTORY_KEY);
    return result;
  })();
  clearing = operation;
  return operation.finally(() => { if (clearing === operation) clearing = null; });
}
async function readCache(storage) {
  const stored = (await storage.get(DIRECTORY_KEY))[DIRECTORY_KEY];
  return stored?.version === 1 && Array.isArray(stored.players) && stored.players.length && Number.isFinite(stored.fetchedAt) ? stored : null;
}
export async function loadDirectory({ storage, permissions, fetcher = fetch, now = Date.now() }) {
  const current = generation;
  const obsolete = () => current !== generation || Boolean(clearing);
  if (obsolete()) return removed();
  const cache = await readCache(storage);
  if (obsolete()) return removed();
  if (cache && now >= cache.fetchedAt && now - cache.fetchedAt < MAX_AGE_MS) return { directory: cache, stale: false };
  const allowed = await permissions.contains({ origins: [DIRECTORY_ORIGIN] });
  if (obsolete()) return removed();
  if (!allowed) return { directory: cache, stale: Boolean(cache), needsPermission: true };
  if (inFlight?.generation !== current) {
    const operation = (async () => {
      try {
        const response = await fetcher(DIRECTORY_URL, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(20000) });
        if (!response.ok) throw new Error('Directory download failed.');
        const maxBytes = 25 * 1024 * 1024;
        if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('Directory exceeds the size limit.');
        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) { await reader.cancel(); throw new Error('Directory exceeds the size limit.'); }
          chunks.push(value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        const players = normalizeDirectory(JSON.parse(new TextDecoder().decode(bytes)));
        const directory = { version: 1, fetchedAt: now, players };
        if (obsolete()) return removed();
        const canSave = await permissions.contains({ origins: [DIRECTORY_ORIGIN] });
        if (!canSave || obsolete()) return removed();
        const write = (async () => {
          await storage.set({ [DIRECTORY_KEY]: directory });
          if (obsolete()) return removed();
          const stillAllowed = await permissions.contains({ origins: [DIRECTORY_ORIGIN] });
          if (obsolete()) return removed();
          if (!stillAllowed) {
            await storage.remove(DIRECTORY_KEY);
            return removed();
          }
          return { directory, stale: false };
        })();
        saving = write;
        try { return await write; }
        finally { if (saving === write) saving = null; }
      } catch {
        // Another panel may have removed or replaced the cache while this request
        // was pending. Never restore a deleted snapshot through the error reply.
        if (obsolete()) return removed();
        const fallback = await readCache(storage);
        if (obsolete()) return removed();
        return { directory: fallback, stale: Boolean(fallback), error: 'Could not update the player directory. Check your connection and try again.' };
      }
    })().finally(() => { if (inFlight?.promise === operation) inFlight = null; });
    inFlight = { generation: current, promise: operation };
  }
  return inFlight.promise;
}

