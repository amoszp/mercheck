import { CloudOff } from 'lucide-react';

const sameDay = (a, b) => a.toDateString() === b.toDateString();

/** "14:05" today, "Fri 18:40" another day, or null when never synced. */
export function formatSynced(iso, now = new Date()) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return sameDay(date, now) ? time : `${date.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
}

/**
 * Round glass button next to the dock, shown only while the server can't be
 * reached. The number counts changes waiting to be uploaded; tapping it says
 * how old the lists on screen are.
 */
export default function OfflineBadge({ pending, syncedAt, onPress }) {
  const when = formatSynced(syncedAt);
  const waiting = pending > 0 ? `${pending} ${pending === 1 ? 'change' : 'changes'} will upload later` : null;
  const message = [when ? `Offline · lists as of ${when}` : 'Offline', waiting].filter(Boolean).join(' · ');

  return (
    <button
      type="button"
      aria-label={message}
      onClick={() => onPress(message)}
      className="glass relative flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-fg/80 transition hover:text-fg active:scale-90"
    >
      <CloudOff size={20} />
      {pending > 0 && (
        <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1 text-[11px] font-bold leading-none text-accent-ink">
          {pending > 99 ? '99+' : pending}
        </span>
      )}
    </button>
  );
}
