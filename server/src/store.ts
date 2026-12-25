import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";

const VOICE_TOKEN_RE = /^[a-f0-9]{48}$/;

export interface Item {
  id: string;
  name: string;
  /** true = still to buy (same meaning as in the app). */
  checked: boolean;
  quantity: number;
  /** How many times the item has been marked "to buy" (sorts often-bought items up). */
  picks: number;
}

export interface List {
  id: string;
  name: string;
  items: Item[];
}

export interface State {
  lists: List[];
}

/** Thrown for a request that can't be applied (bad shape, unknown id, ...). */
export class OpError extends Error {}

const MAX_NAME = 200;
const MAX_ID = 64;
const MAX_QUANTITY = 999;

// ---------- input cleaning ----------

function cleanName(value: unknown, fallback?: string): string {
  const name = typeof value === "string" ? value.trim().slice(0, MAX_NAME) : "";
  if (name) return name;
  if (fallback !== undefined) return fallback;
  throw new OpError("name is required");
}

function cleanId(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > MAX_ID) throw new OpError("invalid id");
  return value;
}

function cleanQuantity(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(MAX_QUANTITY, Math.max(1, Math.round(n))) : 1;
}

function cleanIndex(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : Number.MAX_SAFE_INTEGER;
}

function cleanPicks(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 1_000_000) : 0;
}

/** An item as given (import, restore): its pick count is kept as it was. */
function cleanItem(raw: any): Item {
  return {
    id: cleanId(raw?.id),
    name: cleanName(raw?.name),
    checked: raw?.checked !== false,
    quantity: cleanQuantity(raw?.quantity ?? 1),
    picks: cleanPicks(raw?.picks),
  };
}

/** A new item: added "to buy", that's its first pick. */
function newItem(raw: any): Item {
  const item = cleanItem(raw);
  return { ...item, picks: item.checked ? 1 : 0 };
}

function cleanList(raw: any): List {
  const items = Array.isArray(raw?.items) ? raw.items : [];
  return { id: cleanId(raw?.id), name: cleanName(raw?.name, "Untitled"), items: items.map(cleanItem) };
}

// ---------- store ----------

/**
 * Lists and items per user (a user id from the accounts service). Ids are
 * created by the app, so an operation and its undo can name the same rows.
 */
export class Store {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS lists (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        position INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS lists_user ON lists(user_id, position);
      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        checked INTEGER NOT NULL,
        quantity INTEGER NOT NULL,
        position INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS items_list ON items(list_id, position);
      CREATE TABLE IF NOT EXISTS voice_tokens (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );
    `);
    // Added 2026-11: databases created before then get the column with 0 for every item.
    const columns = this.db.prepare("PRAGMA table_info(items)").all() as { name: string }[];
    if (!columns.some((c) => c.name === "picks")) {
      this.db.exec("ALTER TABLE items ADD COLUMN picks INTEGER NOT NULL DEFAULT 0");
    }
  }

  // ---------- Siri voice token ----------
  // A dedicated, revocable token for the GET /siri/say and /siri/answer shortcuts,
  // separate from the account's real API key so the key itself never has to sit in a URL.

  voiceToken(userId: number): string | null {
    return (this.db.prepare("SELECT token FROM voice_tokens WHERE user_id = ?").get(userId) as { token: string } | undefined)?.token ?? null;
  }

  enableVoice(userId: number): string {
    const existing = this.voiceToken(userId);
    if (existing) return existing;
    const token = randomBytes(24).toString("hex");
    this.db
      .prepare("INSERT INTO voice_tokens (token, user_id, created_at) VALUES (?, ?, ?)")
      .run(token, userId, new Date().toISOString());
    return token;
  }

  /** Revokes the old token; the next enableVoice() issues a fresh one. */
  rotateVoice(userId: number): string {
    this.db.prepare("DELETE FROM voice_tokens WHERE user_id = ?").run(userId);
    return this.enableVoice(userId);
  }

  userIdForVoiceToken(token: string): number | null {
    if (!VOICE_TOKEN_RE.test(token)) return null;
    return (this.db.prepare("SELECT user_id FROM voice_tokens WHERE token = ?").get(token) as { user_id: number } | undefined)?.user_id ?? null;
  }

  getState(userId: number): State {
    const lists = this.db
      .prepare("SELECT id, name FROM lists WHERE user_id = ? ORDER BY position, created_at")
      .all(userId) as { id: string; name: string }[];
    const itemsStmt = this.db.prepare(
      "SELECT id, name, checked, quantity, picks FROM items WHERE list_id = ? ORDER BY position"
    );
    return {
      lists: lists.map((list) => ({
        id: list.id,
        name: list.name,
        items: (itemsStmt.all(list.id) as any[]).map((row) => ({
          id: row.id,
          name: row.name,
          checked: row.checked === 1,
          quantity: row.quantity,
          picks: row.picks,
        })),
      })),
    };
  }

  /** Copies lists kept in a browser into an account that has none yet. */
  importState(userId: number, raw: unknown): boolean {
    if (this.countLists(userId) > 0) return false;
    const lists = Array.isArray((raw as any)?.lists) ? (raw as any).lists.map(cleanList) : null;
    if (!lists) throw new OpError("lists are required");
    this.transaction(() => {
      lists.forEach((list: List) => this.insertList(userId, list, Number.MAX_SAFE_INTEGER));
    });
    return true;
  }

  /** Applies one change made in the app. Each kind mirrors one action there. */
  apply(userId: number, op: any): void {
    const type = op?.type;
    this.transaction(() => {
      switch (type) {
        case "addList":
          this.insertList(userId, { ...cleanList(op.list), items: [] }, Number.MAX_SAFE_INTEGER);
          break;
        case "restoreList":
          this.insertList(userId, cleanList(op.list), cleanIndex(op.index));
          break;
        case "renameList":
          this.ownList(userId, op.listId);
          this.db.prepare("UPDATE lists SET name = ? WHERE id = ?").run(cleanName(op.name, "Untitled"), op.listId);
          break;
        case "deleteList":
          this.ownList(userId, op.listId);
          this.db.prepare("DELETE FROM lists WHERE id = ?").run(op.listId);
          this.renumber("lists", "user_id", userId);
          break;
        case "restartList":
          this.ownList(userId, op.listId);
          this.db.prepare("UPDATE items SET checked = 1 WHERE list_id = ?").run(op.listId);
          break;
        case "setChecked": {
          // Undo of a restart: puts back each item's previous state (not a pick).
          this.ownList(userId, op.listId);
          const stmt = this.db.prepare("UPDATE items SET checked = ? WHERE id = ? AND list_id = ?");
          for (const [itemId, checked] of Object.entries(op.checked ?? {})) {
            stmt.run(checked === false ? 0 : 1, itemId, op.listId);
          }
          break;
        }
        case "addItem":
          this.ownList(userId, op.listId);
          this.insertItem(op.listId, newItem(op.item), Number.MAX_SAFE_INTEGER);
          break;
        case "restoreItem":
          this.ownList(userId, op.listId);
          this.insertItem(op.listId, cleanItem(op.item), cleanIndex(op.index));
          break;
        case "renameItem":
          this.ownItem(userId, op.listId, op.itemId);
          this.db.prepare("UPDATE items SET name = ? WHERE id = ?").run(cleanName(op.name), op.itemId);
          break;
        case "setItemChecked":
          this.ownItem(userId, op.listId, op.itemId);
          if (op.checked === false) {
            this.db.prepare("UPDATE items SET checked = 0 WHERE id = ?").run(op.itemId);
          } else {
            // A pick only when it actually goes from collected to "to buy".
            this.db
              .prepare("UPDATE items SET picks = picks + (1 - checked), checked = 1 WHERE id = ?")
              .run(op.itemId);
          }
          break;
        case "setQuantity":
          this.ownItem(userId, op.listId, op.itemId);
          this.db.prepare("UPDATE items SET quantity = ? WHERE id = ?").run(cleanQuantity(op.quantity), op.itemId);
          break;
        case "deleteItem":
          this.ownItem(userId, op.listId, op.itemId);
          this.db.prepare("DELETE FROM items WHERE id = ?").run(op.itemId);
          this.renumber("items", "list_id", op.listId);
          break;
        default:
          throw new OpError("unknown operation");
      }
    });
  }

  /**
   * Applies changes the app queued while it couldn't reach the server, in
   * order, each on its own. One that no longer fits (its item was deleted
   * elsewhere, or it already arrived before the answer was lost) is skipped,
   * so the rest still go through and sending the same queue twice is harmless.
   */
  applyBatch(userId: number, ops: unknown): { applied: number; skipped: number } {
    if (!Array.isArray(ops)) throw new OpError("ops are required");
    let applied = 0;
    for (const op of ops) {
      try {
        this.apply(userId, op);
        applied += 1;
      } catch (err) {
        if (!(err instanceof OpError)) throw err;
      }
    }
    return { applied, skipped: ops.length - applied };
  }

  close(): void {
    this.db.close();
  }

  // ---------- helpers ----------

  private countLists(userId: number): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM lists WHERE user_id = ?").get(userId) as any).n;
  }

  private ownList(userId: number, listId: unknown): void {
    const row = this.db.prepare("SELECT user_id FROM lists WHERE id = ?").get(cleanId(listId)) as any;
    if (!row || row.user_id !== userId) throw new OpError("list not found");
  }

  private ownItem(userId: number, listId: unknown, itemId: unknown): void {
    this.ownList(userId, listId);
    const row = this.db.prepare("SELECT list_id FROM items WHERE id = ?").get(cleanId(itemId)) as any;
    if (!row || row.list_id !== listId) throw new OpError("item not found");
  }

  private insertList(userId: number, list: List, index: number): void {
    if (this.db.prepare("SELECT 1 FROM lists WHERE id = ?").get(list.id)) throw new OpError("list already exists");
    const position = this.openSlot("lists", "user_id", userId, index);
    this.db
      .prepare("INSERT INTO lists (id, user_id, name, position, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(list.id, userId, list.name, position, new Date().toISOString());
    list.items.forEach((item) => this.insertItem(list.id, item, Number.MAX_SAFE_INTEGER));
  }

  private insertItem(listId: string, item: Item, index: number): void {
    if (this.db.prepare("SELECT 1 FROM items WHERE id = ?").get(item.id)) throw new OpError("item already exists");
    const position = this.openSlot("items", "list_id", listId, index);
    this.db
      .prepare("INSERT INTO items (id, list_id, name, checked, quantity, picks, position) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(item.id, listId, item.name, item.checked ? 1 : 0, item.quantity, item.picks, position);
  }

  /** Makes room at `index` (clamped to the end) and returns the position to use. */
  private openSlot(table: "lists" | "items", key: string, owner: number | string, index: number): number {
    const count = (this.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${key} = ?`).get(owner) as any).n;
    const position = Math.min(index, count);
    this.db.prepare(`UPDATE ${table} SET position = position + 1 WHERE ${key} = ? AND position >= ?`).run(owner, position);
    return position;
  }

  private renumber(table: "lists" | "items", key: string, owner: number | string): void {
    const rows = this.db.prepare(`SELECT id FROM ${table} WHERE ${key} = ? ORDER BY position`).all(owner) as any[];
    const stmt = this.db.prepare(`UPDATE ${table} SET position = ? WHERE id = ?`);
    rows.forEach((row, index) => stmt.run(index, row.id));
  }

  private transaction(fn: () => void): void {
    this.db.exec("BEGIN");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  // ---------- used by the Siri endpoint ----------

  findItems(userId: number): { listId: string; listName: string; item: Item }[] {
    const state = this.getState(userId);
    return state.lists.flatMap((list) => list.items.map((item) => ({ listId: list.id, listName: list.name, item })));
  }
}
