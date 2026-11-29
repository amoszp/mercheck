import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { OpError, Store } from "../src/store";

const ME = 1;
const OTHER = 2;

function seeded(): Store {
  const store = new Store(":memory:");
  store.importState(ME, {
    lists: [
      {
        id: "l1",
        name: "Shop",
        items: [
          { id: "i1", name: "Milk", checked: true, quantity: 1 },
          { id: "i2", name: "Bread", checked: false, quantity: 2 },
        ],
      },
      { id: "l2", name: "Pets", items: [] },
    ],
  });
  return store;
}

test("import fills an empty account once", () => {
  const store = seeded();
  assert.equal(store.getState(ME).lists.length, 2);
  assert.equal(store.importState(ME, { lists: [{ id: "x", name: "Again", items: [] }] }), false);
  assert.deepEqual(store.getState(ME).lists.map((l) => l.name), ["Shop", "Pets"]);
});

test("import cleans bad input", () => {
  const store = new Store(":memory:");
  store.importState(ME, { lists: [{ id: "l", name: "  ", items: [{ id: "a", name: "Eggs", quantity: 2.6, checked: "no" }] }] });
  const [list] = store.getState(ME).lists;
  assert.equal(list.name, "Untitled");
  assert.deepEqual(list.items[0], { id: "a", name: "Eggs", checked: true, quantity: 3, picks: 0 });
  assert.throws(() => new Store(":memory:").importState(ME, { nope: true }), OpError);
});

test("item operations", () => {
  const store = seeded();
  store.apply(ME, { type: "addItem", listId: "l1", item: { id: "i3", name: "Eggs" } });
  store.apply(ME, { type: "renameItem", listId: "l1", itemId: "i3", name: "Free-range eggs" });
  store.apply(ME, { type: "setItemChecked", listId: "l1", itemId: "i1", checked: false });
  store.apply(ME, { type: "setQuantity", listId: "l1", itemId: "i2", quantity: 5 });
  store.apply(ME, { type: "deleteItem", listId: "l1", itemId: "i2" });
  assert.deepEqual(store.getState(ME).lists[0].items, [
    { id: "i1", name: "Milk", checked: false, quantity: 1, picks: 0 },
    { id: "i3", name: "Free-range eggs", checked: true, quantity: 1, picks: 1 },
  ]);
  store.apply(ME, { type: "restoreItem", listId: "l1", index: 1, item: { id: "i2", name: "Bread", checked: false, quantity: 5 } });
  assert.deepEqual(store.getState(ME).lists[0].items.map((i) => i.id), ["i1", "i2", "i3"]);
});

test("list operations, restart and its undo", () => {
  const store = seeded();
  store.apply(ME, { type: "addList", list: { id: "l3", name: "Trip" } });
  store.apply(ME, { type: "renameList", listId: "l3", name: "Packing" });
  store.apply(ME, { type: "restartList", listId: "l1" });
  assert.ok(store.getState(ME).lists[0].items.every((i) => i.checked));
  store.apply(ME, { type: "setChecked", listId: "l1", checked: { i1: true, i2: false } });
  assert.equal(store.getState(ME).lists[0].items[1].checked, false);

  const removed = store.getState(ME).lists[0];
  store.apply(ME, { type: "deleteList", listId: "l1" });
  assert.deepEqual(store.getState(ME).lists.map((l) => l.name), ["Pets", "Packing"]);
  store.apply(ME, { type: "restoreList", index: 0, list: removed });
  assert.deepEqual(store.getState(ME).lists.map((l) => l.name), ["Shop", "Pets", "Packing"]);
  assert.equal(store.getState(ME).lists[0].items.length, 2);
});

test("another user's lists can't be read or changed", () => {
  const store = seeded();
  assert.deepEqual(store.getState(OTHER).lists, []);
  assert.throws(() => store.apply(OTHER, { type: "deleteList", listId: "l1" }), OpError);
  assert.throws(() => store.apply(OTHER, { type: "addItem", listId: "l1", item: { id: "z", name: "x" } }), OpError);
  assert.throws(() => store.apply(OTHER, { type: "renameItem", listId: "l1", itemId: "i1", name: "x" }), OpError);
  // An item id from one list can't be reached through another list of the same user.
  assert.throws(() => store.apply(ME, { type: "deleteItem", listId: "l2", itemId: "i1" }), OpError);
  assert.throws(() => store.apply(ME, { type: "dropTables" }), OpError);
  assert.equal(store.getState(ME).lists[0].items.length, 2);
});

test("a failed operation changes nothing", () => {
  const store = seeded();
  // The list is inserted, then its duplicate item id fails: the whole thing rolls back.
  assert.throws(
    () => store.apply(ME, { type: "restoreList", index: 0, list: { id: "l9", name: "Dup", items: [{ id: "i1", name: "Milk" }] } }),
    OpError
  );
  assert.deepEqual(store.getState(ME).lists.map((l) => l.id), ["l1", "l2"]);
});

test("marking an item to buy counts a pick; restart, undo and unmarking don't", () => {
  const store = seeded();
  const picks = () => Object.fromEntries(store.getState(ME).lists[0].items.map((i) => [i.id, i.picks]));
  const check = (itemId: string, checked: boolean) =>
    store.apply(ME, { type: "setItemChecked", listId: "l1", itemId, checked });

  check("i2", true); // collected -> to buy
  check("i2", true); // already to buy: no second pick
  check("i2", false);
  check("i2", true);
  assert.deepEqual(picks(), { i1: 0, i2: 2 });

  check("i1", false);
  store.apply(ME, { type: "restartList", listId: "l1" });
  store.apply(ME, { type: "setChecked", listId: "l1", checked: { i1: false, i2: true } });
  assert.deepEqual(picks(), { i1: 0, i2: 2 });

  // A new item starts "to buy" with one pick; the app can't send its own count.
  store.apply(ME, { type: "addItem", listId: "l1", item: { id: "i3", name: "Eggs", picks: 50 } });
  assert.equal(picks().i3, 1);

  // Undoing a delete keeps the count the item had.
  const removed = store.getState(ME).lists[0].items.find((i) => i.id === "i2");
  store.apply(ME, { type: "deleteItem", listId: "l1", itemId: "i2" });
  store.apply(ME, { type: "restoreItem", listId: "l1", index: 1, item: removed });
  assert.equal(picks().i2, 2);
});

test("an older database gets the picks column with 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "mercheck-"));
  const path = join(dir, "old.db");
  const old = new DatabaseSync(path);
  old.exec(`
    CREATE TABLE lists (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, position INTEGER NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE items (id TEXT PRIMARY KEY, list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE, name TEXT NOT NULL, checked INTEGER NOT NULL, quantity INTEGER NOT NULL, position INTEGER NOT NULL);
    INSERT INTO lists VALUES ('l1', 1, 'Shop', 0, '2026-10-16T00:00:00.000Z');
    INSERT INTO items VALUES ('i1', 'l1', 'Milk', 0, 1, 0);
  `);
  old.close();

  const store = new Store(path);
  assert.deepEqual(store.getState(ME).lists[0].items, [{ id: "i1", name: "Milk", checked: false, quantity: 1, picks: 0 }]);
  store.apply(ME, { type: "setItemChecked", listId: "l1", itemId: "i1", checked: true });
  assert.equal(store.getState(ME).lists[0].items[0].picks, 1);
  store.close();
  new Store(path).close(); // opening it again doesn't try to add the column twice
  rmSync(dir, { recursive: true, force: true });
});

test("offline changes replay in order, and sending the same queue twice changes nothing more", () => {
  const store = seeded();
  const queue = [
    { type: "addList", list: { id: "l3", name: "Weekend" } },
    { type: "addItem", listId: "l3", item: { id: "i9", name: "Coffee", checked: true, quantity: 1 } },
    { type: "setItemChecked", listId: "l1", itemId: "i2", checked: true },
    { type: "setQuantity", listId: "l1", itemId: "i2", quantity: 4 },
    { type: "deleteItem", listId: "l1", itemId: "i1" },
  ];
  assert.deepEqual(store.applyBatch(ME, queue), { applied: 5, skipped: 0 });
  const once = store.getState(ME);
  assert.deepEqual(once.lists.map((l) => l.name), ["Shop", "Pets", "Weekend"]);
  assert.deepEqual(once.lists[2].items.map((i) => i.name), ["Coffee"]);
  assert.deepEqual(once.lists[0].items, [{ id: "i2", name: "Bread", checked: true, quantity: 4, picks: 1 }]);

  // The answer got lost and the app sends the whole queue again.
  assert.deepEqual(store.applyBatch(ME, queue), { applied: 2, skipped: 3 });
  assert.deepEqual(store.getState(ME), once);
});

test("a queued change that no longer fits is skipped, the rest still apply", () => {
  const store = seeded();
  store.apply(ME, { type: "deleteItem", listId: "l1", itemId: "i1" }); // deleted elsewhere meanwhile
  const result = store.applyBatch(ME, [
    { type: "setItemChecked", listId: "l1", itemId: "i1", checked: false },
    { type: "renameItem", listId: "l1", itemId: "i2", name: "Rye bread" },
    { type: "renameList", listId: "l1", name: "Hacked" }, // fine: own list
  ]);
  assert.deepEqual(result, { applied: 2, skipped: 1 });
  assert.equal(store.getState(ME).lists[0].items[0].name, "Rye bread");
  // Another user's queue can't touch these lists.
  assert.deepEqual(store.applyBatch(OTHER, [{ type: "deleteList", listId: "l1" }]), { applied: 0, skipped: 1 });
  assert.equal(store.getState(ME).lists.length, 2);
  assert.throws(() => store.applyBatch(ME, "nope"), OpError);
});
