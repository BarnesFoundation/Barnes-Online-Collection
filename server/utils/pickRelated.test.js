const { pickRelated } = require("./pickRelated");

// A pool of 100, nearest first, so the ends are easy to read: 0 is the most similar.
const pool = Array.from({ length: 100 }, (_, i) => i);

describe("pickRelated", () => {
  it("returns the nearest candidates at the 'More similar' end", () => {
    expect(pickRelated(pool, 0, 25)).toEqual(pool.slice(0, 25));
  });

  it("returns the furthest candidates at the 'More surprising' end", () => {
    expect(pickRelated(pool, 100, 25)).toEqual(pool.slice(-25));
  });

  it("mixes both ends in the middle", () => {
    const picked = pickRelated(pool, 50, 25);
    expect(picked).toHaveLength(25);
    expect(picked.slice(0, 12)).toEqual(pool.slice(0, 12));
    expect(picked.slice(12)).toEqual(pool.slice(-13));
  });

  it("moves the result as the slider moves", () => {
    const seen = [0, 25, 50, 75, 100].map((p) =>
      JSON.stringify(pickRelated(pool, p, 25))
    );
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("never repeats an object, including at the most-similar end", () => {
    for (const percent of [0, 10, 50, 90, 100]) {
      const picked = pickRelated(pool, percent, 25);
      expect(picked).toHaveLength(25);
      expect(new Set(picked).size).toBe(25);
    }
  });

  it("cannot repeat an object when the pool is only as big as the result", () => {
    const small = pool.slice(0, 25);
    for (const percent of [0, 50, 100]) {
      const picked = pickRelated(small, percent, 25);
      expect(new Set(picked).size).toBe(picked.length);
    }
  });

  it("returns what there is when the pool is smaller than the result", () => {
    expect(pickRelated([1, 2, 3], 0, 25)).toEqual([1, 2, 3]);
    expect(pickRelated([], 50, 25)).toEqual([]);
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
