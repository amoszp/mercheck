import { useCallback, useEffect, useRef, useState } from 'react';
import { api, isUnreachable } from './api.js';
import { readCopy, saveLists, saveOutbox } from './offline.js';
import { createId } from './ids.js';

const insertAt = (array, index, value) => {
  const next = [...array];
  next.splice(Math.min(index, next.length), 0, value);
  return next;
};

const mapList = (state, listId, fn) => ({
  ...state,
  lists: state.lists.map((list) => (list.id === listId ? fn(list) : list)),
});

const mapItem = (state, listId, itemId, fn) =>
  mapList(state, listId, (list) => ({
    ...list,
    items: list.items.map((item) => (item.id === itemId ? fn(item) : item)),
  }));

const findItem = (state, listId, itemId) =>
  state.lists.find((l) => l.id === listId)?.items.find((item) => item.id === itemId);

const BATCH = 100;
const RETRY_MS = 60_000;

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * Owns the lists plus a single-slot toast. Every change shows at once, is
 * queued on the device and sent to the server in order; the server's answer
 * replaces the local copy once nothing else is waiting. When the server can't
 * be reached (no signal, or the domain blocked) the app keeps working on the
 * copy saved on the device and sends the queue when it's back: on reopening,
 * when the connection returns, and every minute. Reopening also reloads from
 * the server, so changes made elsewhere (another device, Siri) show up.
 *
 * A toast carrying `restore` (a pure `(state) => state`) and `undoOp` is an
 * undo offer for a destructive action.
 */
export function useLists(user, initialState, { startOffline = false, onSignedOut }) {
  const [data, setData] = useState(initialState);
  const [toast, setToast] = useState(null);
  const dataRef = useRef(data);
  dataRef.current = data;

  const saved = useRef(null);
  if (saved.current === null) saved.current = readCopy();
  const sameUser = saved.current?.user.id === user.id;

  const outbox = useRef(sameUser ? saved.current.outbox : []);
  const [pending, setPending] = useState(outbox.current.length);
  const [offline, setOffline] = useState(startOffline);
  const offlineRef = useRef(startOffline);
  const [syncedAt, setSyncedAt] = useState(sameUser ? saved.current.syncedAt : null);

  const running = useRef(null);
  const rerun = useRef(false);

  const setQueue = useCallback((next) => {
    outbox.current = next;
    saveOutbox(next);
    setPending(next.length);
  }, []);

  const markOffline = useCallback((value) => {
    offlineRef.current = value;
    setOffline(value);
  }, []);

  const notify = useCallback((message) => setToast({ id: createId(), message }), []);

  // Every change to what's shown is kept on the device.
  useEffect(() => {
    saveLists(user, data, false);
  }, [user, data]);

  const adopt = useCallback(
    (state) => {
      setData(state);
      saveLists(user, state, true);
      setSyncedAt(new Date().toISOString());
    },
    [user],
  );

  // Sends what's queued, then reloads. Resolves true when everything reached
  // the server. Calls made while one is running join it (it goes round again).
  const sync = useCallback(() => {
    if (running.current) {
      rerun.current = true;
      return running.current;
    }
    const wasOffline = offlineRef.current;
    const run = async () => {
      let sent = 0;
      let skipped = 0;
      try {
        do {
          rerun.current = false;
          while (outbox.current.length > 0) {
            const batch = outbox.current.slice(0, BATCH);
            let result;
            try {
              result = await api.post('/api/ops/batch', { ops: batch });
            } catch (err) {
              if (err.status === 401 || isUnreachable(err)) throw err;
              // Refused as a whole (shouldn't happen): drop it, keep the rest.
              setQueue(outbox.current.slice(batch.length));
              notify('Couldn’t save some changes');
              continue;
            }
            setQueue(outbox.current.slice(batch.length));
            sent += result.applied;
            skipped += result.skipped;
            markOffline(false);
            if (outbox.current.length === 0) adopt(result.state);
          }
          if (sent === 0) {
            const state = await api.get('/api/state');
            markOffline(false);
            if (outbox.current.length === 0) adopt(state);
          }
        } while (rerun.current || outbox.current.length > 0);
        if (wasOffline && sent > 0) {
          notify(
            skipped > 0
              ? `Back online: ${plural(sent, 'change', 'changes')} saved, ${skipped} no longer applied`
              : `Back online: ${plural(sent, 'change', 'changes')} saved`,
          );
        }
        return true;
      } catch (err) {
        if (err.status === 401) onSignedOut();
        else if (isUnreachable(err)) markOffline(true);
        return false;
      } finally {
        running.current = null;
      }
    };
    running.current = run();
    return running.current;
  }, [adopt, markOffline, notify, onSignedOut, setQueue]);

  const send = useCallback(
    (op) => {
      setQueue([...outbox.current, op]);
      sync();
    },
    [setQueue, sync],
  );

  // Check in on open, on coming back to the app, when the connection returns,
  // and every minute while offline or while changes are waiting.
  useEffect(() => {
    sync();
    const onVisible = () => {
      if (document.visibilityState === 'visible') sync();
    };
    const timer = setInterval(() => {
      if (offlineRef.current || outbox.current.length > 0) sync();
    }, RETRY_MS);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', sync);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', sync);
    };
  }, [sync]);

  const offerUndo = useCallback((message, restore, undoOp) => {
    setToast({ id: createId(), message, restore, undoOp });
  }, []);

  const dismissToast = useCallback(() => setToast(null), []);

  const runUndo = useCallback(() => {
    if (!toast?.restore) return;
    setData(toast.restore);
    send(toast.undoOp);
    setToast(null);
  }, [toast, send]);

  const addList = useCallback(() => {
    const id = createId();
    const name = 'New List';
    setData((prev) => ({ ...prev, lists: [...prev.lists, { id, name, items: [] }] }));
    send({ type: 'addList', list: { id, name } });
    return id;
  }, [send]);

  const renameList = useCallback(
    (listId, name) => {
      const clean = name.trim() || 'Untitled';
      setData((prev) => mapList(prev, listId, (list) => ({ ...list, name: clean })));
      send({ type: 'renameList', listId, name: clean });
    },
    [send],
  );

  const deleteList = useCallback(
    (listId) => {
      const index = dataRef.current.lists.findIndex((list) => list.id === listId);
      if (index === -1) return;
      const removed = dataRef.current.lists[index];
      setData((prev) => ({ ...prev, lists: prev.lists.filter((list) => list.id !== listId) }));
      send({ type: 'deleteList', listId });
      offerUndo(
        `Deleted “${removed.name}”`,
        (state) => ({ ...state, lists: insertAt(state.lists, index, removed) }),
        { type: 'restoreList', list: removed, index },
      );
    },
    [send, offerUndo],
  );

  // Marks every item as "to buy" again, ready for the next shopping trip.
  const restartList = useCallback(
    (listId) => {
      const list = dataRef.current.lists.find((l) => l.id === listId);
      if (!list) return;
      const previous = new Map(list.items.map((item) => [item.id, item.checked]));
      setData((prev) =>
        mapList(prev, listId, (l) => ({
          ...l,
          items: l.items.map((item) => ({ ...item, checked: true })),
        })),
      );
      send({ type: 'restartList', listId });
      offerUndo(
        `Restarted “${list.name}”`,
        (state) =>
          mapList(state, listId, (l) => ({
            ...l,
            items: l.items.map((item) => ({ ...item, checked: previous.get(item.id) ?? item.checked })),
          })),
        { type: 'setChecked', listId, checked: Object.fromEntries(previous) },
      );
    },
    [send, offerUndo],
  );

  const addItem = useCallback(
    (listId, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const item = { id: createId(), name: trimmed, checked: true, quantity: 1, picks: 1 };
      setData((prev) => mapList(prev, listId, (list) => ({ ...list, items: [...list.items, item] })));
      send({ type: 'addItem', listId, item });
    },
    [send],
  );

  const renameItem = useCallback(
    (listId, itemId, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      setData((prev) => mapItem(prev, listId, itemId, (item) => ({ ...item, name: trimmed })));
      send({ type: 'renameItem', listId, itemId, name: trimmed });
    },
    [send],
  );

  const toggleItem = useCallback(
    (listId, itemId) => {
      const item = findItem(dataRef.current, listId, itemId);
      if (!item) return;
      const checked = !item.checked;
      // Marking it "to buy" is one more pick (the server counts the same way).
      setData((prev) =>
        mapItem(prev, listId, itemId, (i) => ({
          ...i,
          checked,
          picks: (i.picks ?? 0) + (checked && !i.checked ? 1 : 0),
        })),
      );
      send({ type: 'setItemChecked', listId, itemId, checked });
    },
    [send],
  );

  const changeQuantity = useCallback(
    (listId, itemId, delta) => {
      const item = findItem(dataRef.current, listId, itemId);
      if (!item) return;
      const quantity = Math.max(1, item.quantity + delta);
      setData((prev) => mapItem(prev, listId, itemId, (i) => ({ ...i, quantity })));
      send({ type: 'setQuantity', listId, itemId, quantity });
    },
    [send],
  );

  const deleteItem = useCallback(
    (listId, itemId) => {
      const list = dataRef.current.lists.find((l) => l.id === listId);
      const index = list?.items.findIndex((item) => item.id === itemId) ?? -1;
      if (index === -1) return;
      const removed = list.items[index];
      setData((prev) =>
        mapList(prev, listId, (l) => ({ ...l, items: l.items.filter((item) => item.id !== itemId) })),
      );
      send({ type: 'deleteItem', listId, itemId });
      offerUndo(
        `Removed “${removed.name}”`,
        (state) =>
          state.lists.some((l) => l.id === listId)
            ? mapList(state, listId, (l) => ({ ...l, items: insertAt(l.items, index, removed) }))
            : state,
        { type: 'restoreItem', listId, item: removed, index },
      );
    },
    [send, offerUndo],
  );

  return {
    data,
    toast,
    notify,
    offline,
    pending,
    syncedAt,
    sync,
    dismissToast,
    runUndo,
    addList,
    renameList,
    deleteList,
    restartList,
    addItem,
    renameItem,
    toggleItem,
    changeQuantity,
    deleteItem,
  };
}
