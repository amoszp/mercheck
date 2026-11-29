import { useCallback, useEffect, useState } from 'react';
import App from './App.jsx';
import Login from './components/Login.jsx';
import { api, isUnreachable } from './lib/api.js';
import { clearCopy, readCopy, saveLists } from './lib/offline.js';
import { markImported, readLocalLists } from './lib/storage.js';

/**
 * Loads the server's lists for the signed-in user. The first time an account
 * has no lists, the ones this browser kept before accounts existed are copied in.
 */
async function loadLists() {
  const state = await api.get('/api/state');
  if (state.lists.length > 0) return state;
  const local = readLocalLists();
  if (!local) return state;
  const result = await api.post('/api/import', local);
  markImported();
  return result.state;
}

/**
 * Decides between the sign-in screen and the app. With a copy of the lists on
 * this device the app opens on it straight away (and checks in with the server
 * from there), so it works with no connection. Without one, it waits for the server.
 */
export default function Root() {
  const [session, setSession] = useState({ phase: 'loading' });

  // `signedIn`: just signed in, so the copy is only reused if it's the same account.
  const start = useCallback(async (signedIn = false) => {
    const copy = readCopy();
    if (copy && !signedIn) {
      setSession({ phase: 'ready', user: copy.user, lists: copy.state });
      return;
    }
    setSession({ phase: 'loading' });
    try {
      const { user } = await api.get('/api/auth/me');
      if (copy && copy.user.id === user.id) {
        // Same account as before the session ran out: keep its waiting changes.
        setSession({ phase: 'ready', user, lists: copy.state });
        return;
      }
      clearCopy();
      const lists = await loadLists();
      saveLists(user, lists, true);
      setSession({ phase: 'ready', user, lists });
    } catch (err) {
      setSession({ phase: err.status === 401 ? 'login' : isUnreachable(err) ? 'offline' : 'error' });
    }
  }, []);

  useEffect(() => {
    start();
  }, [start]);

  // The session ran out: the copy stays, so changes still waiting aren't lost.
  const signedOut = useCallback(() => setSession({ phase: 'login' }), []);

  const signOut = useCallback(async () => {
    try {
      await api.post('/api/auth/logout');
    } catch {
      // Offline: the cookie stays, but this screen still signs out.
    }
    clearCopy();
    signedOut();
  }, [signedOut]);

  if (session.phase === 'login') return <Login onSignedIn={() => start(true)} />;
  if (session.phase === 'ready') {
    return <App key={session.user.id} user={session.user} initialState={session.lists} onSignOut={signOut} onSignedOut={signedOut} />;
  }

  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="aurora" aria-hidden>
        <i />
        <i />
        <i />
      </div>
      {session.phase === 'offline' || session.phase === 'error' ? (
        <div className="glass relative z-10 rounded-[28px] px-6 py-6">
          <p className="font-semibold">Can’t reach Mercheck</p>
          <p className="mt-1 text-sm text-fg/55">Check your connection and try again.</p>
          <button
            type="button"
            onClick={start}
            className="mt-4 h-11 rounded-2xl bg-accent px-6 font-semibold text-accent-ink active:scale-95"
          >
            Try again
          </button>
        </div>
      ) : (
        <span className="relative z-10 h-8 w-8 animate-spin rounded-full border-2 border-fg/20 border-t-accent" aria-label="Loading" />
      )}
    </div>
  );
}
