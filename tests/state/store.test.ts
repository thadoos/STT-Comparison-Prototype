import { describe, expect, it, vi } from "vitest";
import { createStore, waitUntil } from "../../src/state/store";

interface S {
  count: number;
  name: string;
}

describe("createStore", () => {
  it("returns the initial state", () => {
    const store = createStore<S>({ count: 0, name: "a" });
    expect(store.get()).toEqual({ count: 0, name: "a" });
  });

  it("merges an object patch", () => {
    const store = createStore<S>({ count: 0, name: "a" });
    store.set({ count: 2 });
    expect(store.get()).toEqual({ count: 2, name: "a" });
  });

  it("merges a function patch computed from the current state", () => {
    const store = createStore<S>({ count: 1, name: "a" });
    store.set((s) => ({ count: s.count + 1 }));
    store.set((s) => ({ count: s.count * 10 }));
    expect(store.get()).toEqual({ count: 20, name: "a" });
  });

  it("does not mutate the previous state object", () => {
    const store = createStore<S>({ count: 0, name: "a" });
    const before = store.get();
    store.set({ count: 1 });
    expect(before.count).toBe(0);
    expect(store.get()).not.toBe(before);
  });

  it("notifies subscribers with the new state", () => {
    const store = createStore<S>({ count: 0, name: "a" });
    const cb = vi.fn();
    store.subscribe(cb);
    store.set({ name: "b" });
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith({ count: 0, name: "b" });
  });

  it("stops notifying after unsubscribe", () => {
    const store = createStore<S>({ count: 0, name: "a" });
    const cb = vi.fn();
    const off = store.subscribe(cb);
    off();
    store.set({ count: 1 });
    expect(cb).not.toHaveBeenCalled();
  });

  it("keeps notifying other subscribers when one throws", () => {
    const store = createStore<S>({ count: 0, name: "a" });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = vi.fn(() => {
      throw new Error("boom");
    });
    const good = vi.fn();
    store.subscribe(bad);
    store.subscribe(good);
    store.set({ count: 1 });
    expect(good).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });
});

describe("waitUntil", () => {
  it("resolves at once when the predicate already holds", async () => {
    const store = createStore<S>({ count: 0, name: "a" });
    await expect(waitUntil(store, (s) => s.count === 0)).resolves.toBeUndefined();
  });

  it("resolves only after the state satisfies the predicate, and unsubscribes", async () => {
    const store = createStore<S>({ count: 0, name: "a" });
    let done = false;
    const p = waitUntil(store, (s) => s.count >= 2).then(() => (done = true));
    store.set({ count: 1 });
    await Promise.resolve();
    expect(done).toBe(false);
    store.set({ count: 2 });
    await p;
    expect(done).toBe(true);
    const spy = vi.fn();
    store.subscribe(spy);
    store.set({ count: 3 });
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
