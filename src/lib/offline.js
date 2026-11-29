// The copy of the lists kept on this device, so the app still opens and works
// when the server can't be reached (no signal, or the domain blocked). It holds
// the signed-in user, the lists as last shown, the changes not yet sent (in
// order) and when the server last confirmed the lists.
const KEY = 'mercheck-offline-v1';

const read = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (!saved?.user?.id || !Array.isArray(saved.state?.lists)) return null;
    return { ...saved, outbox: Array.isArray(saved.outbox) ? saved.outbox : [] };
  } catch {
    return null;
  }
};

const write = (value) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the app keeps working, just without the copy.
  }
};

/** The saved copy, or null when there is none. */
export const readCopy = read;

/** Saves the user and lists; `synced` = they came straight from the server. */
export const saveLists = (user, state, synced) => {
  const saved = read();
  const sameUser = saved?.user.id === user.id;
  write({
    user,
    state,
    outbox: sameUser ? saved.outbox : [],
    syncedAt: synced ? new Date().toISOString() : sameUser ? saved.syncedAt : null,
  });
};

/** Replaces the queue of changes waiting to be sent. */
export const saveOutbox = (outbox) => {
  const saved = read();
  if (saved) write({ ...saved, outbox });
};

export const clearCopy = () => {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
};
