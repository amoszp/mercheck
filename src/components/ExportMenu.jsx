import { useCallback, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, FileDown, Loader2 } from 'lucide-react';
import { exportListPdf } from '../lib/exportPdf.js';
import { useDismiss } from '../lib/useDismiss.js';

/**
 * Round glass button next to Settings that hands a list off to someone else:
 * pick the list, pick which items to include, edit the title that will show
 * on the PDF, then export it (shared as a file when the browser can, else a
 * plain download).
 */
export default function ExportMenu({ lists, activeListId }) {
  const [open, setOpen] = useState(false);
  const [listId, setListId] = useState(null);
  const [title, setTitle] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const rootRef = useRef(null);

  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef);

  const list = lists.find((l) => l.id === listId) ?? null;

  // Switching lists (including the first pick on open) resets the title to
  // the list's own name and the selection to whatever's still pending (not
  // yet collected) — what you'd actually want someone else to go buy.
  const pickList = (id) => {
    const next = lists.find((l) => l.id === id) ?? null;
    setListId(next?.id ?? null);
    setTitle(next?.name ?? '');
    setSelected(new Set((next?.items ?? []).filter((item) => item.checked).map((item) => item.id)));
  };

  const openMenu = () => {
    setOpen(true);
    pickList(activeListId ?? lists[0]?.id ?? null);
  };

  const toggleItem = (itemId) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const selectAll = () => setSelected(new Set((list?.items ?? []).map((item) => item.id)));
  const selectNone = () => setSelected(new Set());

  const chosenItems = (list?.items ?? []).filter((item) => selected.has(item.id));
  const canExport = !busy && title.trim().length > 0 && chosenItems.length > 0;

  const handleExport = async () => {
    if (!canExport) return;
    setBusy(true);
    try {
      const done = await exportListPdf(title.trim(), chosenItems);
      if (done) setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  if (lists.length === 0) {
    return (
      <button
        type="button"
        aria-label="Export a list to PDF"
        disabled
        className="glass flex h-12 w-12 items-center justify-center rounded-full text-fg/80 opacity-30"
      >
        <FileDown size={20} />
      </button>
    );
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-label="Export a list to PDF"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close() : openMenu())}
        className="glass flex h-12 w-12 items-center justify-center rounded-full text-fg/80 transition hover:text-fg active:scale-90"
      >
        <FileDown size={20} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="Export to PDF"
            initial={{ opacity: 0, scale: 0.94, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.14 }}
            style={{ transformOrigin: 'bottom center' }}
            className="glass glass-strong fixed inset-x-4 bottom-[calc(max(1rem,env(safe-area-inset-bottom))+4rem)] z-40 mx-auto flex max-h-[70vh] max-w-sm flex-col rounded-2xl p-3"
          >
            {lists.length > 1 && (
              <>
                <p className="px-1 pb-2 text-xs font-medium uppercase tracking-wider text-fg/50">List</p>
                <div
                  role="radiogroup"
                  aria-label="List to export"
                  className="mb-1 flex shrink-0 gap-2 overflow-x-auto pb-1 scrollbar-none"
                >
                  {lists.map((l) => {
                    const isSelected = l.id === listId;
                    return (
                      <button
                        key={l.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => pickList(l.id)}
                        className={`flex min-h-[44px] shrink-0 items-center whitespace-nowrap rounded-full border px-3.5 text-sm transition active:scale-95 ${
                          isSelected
                            ? 'border-accent bg-accent/15 font-semibold'
                            : 'border-fg/10 text-fg/70 hover:bg-fg/10'
                        }`}
                      >
                        {l.name}
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            <label
              htmlFor="export-title"
              className="block px-1 pb-2 pt-3 text-xs font-medium uppercase tracking-wider text-fg/50"
            >
              Title on the PDF
            </label>
            <input
              id="export-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="List title"
              autoComplete="off"
              className="field shrink-0 px-3 py-2.5"
            />

            <div className="mb-1 mt-4 flex shrink-0 items-center justify-between gap-2 px-1">
              <p className="text-xs font-medium uppercase tracking-wider text-fg/50">
                Items ({chosenItems.length}/{list?.items.length ?? 0})
              </p>
              <div className="flex shrink-0 gap-1">
                <button
                  type="button"
                  onClick={selectAll}
                  className="rounded-full px-2 py-1 text-xs font-medium text-accent-text transition hover:bg-fg/10 active:scale-95"
                >
                  Select all
                </button>
                <button
                  type="button"
                  onClick={selectNone}
                  className="rounded-full px-2 py-1 text-xs font-medium text-accent-text transition hover:bg-fg/10 active:scale-95"
                >
                  Select none
                </button>
              </div>
            </div>

            <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-0.5 scrollbar-none">
              {(list?.items ?? []).map((item) => {
                const isChosen = selected.has(item.id);
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isChosen}
                      aria-label={item.name}
                      onClick={() => toggleItem(item.id)}
                      className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-1 text-left transition hover:bg-fg/10 active:scale-[0.99]"
                    >
                      <span aria-hidden className={`check shrink-0 ${isChosen ? 'check--on' : ''}`}>
                        {isChosen && <Check size={13} strokeWidth={3.5} />}
                      </span>
                      <span
                        className={`min-w-0 flex-1 truncate text-[15px] ${
                          item.checked ? 'text-fg' : 'text-fg/60 line-through decoration-fg/40'
                        }`}
                      >
                        {item.name}
                      </span>
                    </button>
                  </li>
                );
              })}

              {(list?.items.length ?? 0) === 0 && (
                <li className="px-2 py-8 text-center text-sm text-fg/45">This list has no items yet.</li>
              )}
            </ul>

            <button
              type="button"
              onClick={handleExport}
              disabled={!canExport}
              className="mt-3 flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-accent-ink transition active:scale-95 disabled:opacity-40"
            >
              {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <FileDown size={16} aria-hidden />}
              Export PDF
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
