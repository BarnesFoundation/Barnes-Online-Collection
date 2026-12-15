const { pickRelated } = require("./pickRelated");

// A pool of 150, nearest first, so the window's position is easy to read: 0 is the most similar.
const pool = Array.from({ length: 150 }, (_, i) => i);

describe("pickRelated", () => {
  it("returns the nearest candidates at the 'More similar' end", () => {
    expect(pickRelated(pool, 0, 25)).toEqual(pool.slice(0, 25));
  });

  it("returns the furthest candidates at the 'More surprising' end", () => {
    expect(pickRelated(pool, 100, 25)).toEqual(pool.slice(-25));
  });

  it("sits in the middle of the pool halfway along", () => {
    expect(pickRelated(pool, 50, 25)).toEqual(pool.slice(63, 88));
  });

  // The bug behind the ticket: the grid has to change wherever the slider is, not only at the
  // far end. Taking a share from each end left the nearest candidates leading every result.
  it("changes the whole result at every step, not just its tail", () => {
    const steps = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    const firsts = steps.map((p) => pickRelated(pool, p, 25)[0]);
    expect(new Set(firsts).size).toBe(steps.length);
    expect(firsts).toEqual([...firsts].sort((a, b) => a - b));
  });

  it("gives a different set at every step", () => {
    const seen = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((p) =>
      JSON.stringify(pickRelated(pool, p, 25))
    );
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("never repeats an object, at either end or in between", () => {
    for (const percent of [0, 10, 50, 90, 100]) {
      const picked = pickRelated(pool, percent, 25);
      expect(picked).toHaveLength(25);
      expect(new Set(picked).size).toBe(25);
    }
  });

  it("returns what there is when the pool cannot fill the result", () => {
    expect(pickRelated([1, 2, 3], 0, 25)).toEqual([1, 2, 3]);
    expect(pickRelated([1, 2, 3], 100, 25)).toEqual([1, 2, 3]);
    expect(pickRelated([], 50, 25)).toEqual([]);
  });

  it("stands still, without repeating, when the pool is only as big as the result", () => {
    const small = pool.slice(0, 25);
    for (const percent of [0, 50, 100]) {
      const picked = pickRelated(small, percent, 25);
      expect(picked).toEqual(small);
      expect(new Set(picked).size).toBe(picked.length);
    }
  });

  it("clamps a percent outside 0..100", () => {
    expect(pickRelated(pool, -20, 25)).toEqual(pickRelated(pool, 0, 25));
    expect(pickRelated(pool, 180, 25)).toEqual(pickRelated(pool, 100, 25));
  });

  it("reads the percent the query string delivers it as, a string", () => {
    expect(pickRelated(pool, "0", 25)).toEqual(pool.slice(0, 25));
    expect(pickRelated(pool, "100", 25)).toEqual(pool.slice(-25));
  });

  it("falls back to the slider's own starting position when there is no percent", () => {
    expect(pickRelated(pool, undefined, 25)).toEqual(pickRelated(pool, 50, 25));
  });
});
