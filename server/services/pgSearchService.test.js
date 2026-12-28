// The Postgres V2 search service: how it turns the site's ES query bodies into SQL, and what it
// does with works that are missing or have been taken off the site. A fake pool records the SQL, so
// these run without a database.
const pgSearch = require("./pgSearchService");

// Answers the removed_at column check, then whatever `rowsFor(sql)` returns for each query.
const fakePool = ({ hasRemovedAt = true, rowsFor = () => [] } = {}) => {
  const queries = [];
  return {
    queries,
    query: async (sql, params = []) => {
      queries.push({ sql, params });
      if (sql.includes("information_schema.columns"))
        return { rows: hasRemovedAt ? [{ "?column?": 1 }] : [] };
      if (sql.includes("count(*)"))
        return { rows: [{ n: rowsFor(sql).length }] };
      return { rows: rowsFor(sql) };
    },
  };
};
const searchSql = (pool) =>
  pool.queries.find((q) => /^SELECT id, /.test(q.sql.trim()));

describe("keyword search", () => {
  const keyword = (text) => ({
    query: {
      bool: {
        must: [
          {
            multi_match: {
              query: text,
              fields: ["people.*", "title.*", "culture.*"],
            },
          },
        ],
      },
    },
  });

  it("folds accents in the query and the stored text, so cezanne finds Cézanne", () => {
    expect(pgSearch.fold("Cézanne")).toBe("cezanne");
    expect(pgSearch.fold("Øystein Łódź")).toBe("oystein lodz");

    const t = pgSearch.translate(keyword("Cézanne"));
    expect(t.params).toEqual(["cezanne"]);
    expect(t.sql).toContain("translate(search_tsv::text");
  });

  it("matches any of the words, not all of them", () => {
    const t = pgSearch.translate(keyword("matisse dance"));
    expect(t.params).toEqual(["matisse", "dance"]);
    expect(t.sql).toMatch(
      /plainto_tsquery\('english', \$1\) \|\| plainto_tsquery\('english', \$2\)/
    );
  });

  it("uses English text search, which ignores stop words like 'of' and 'a'", () => {
    const t = pgSearch.translate(keyword("portrait of a woman"));
    expect(t.sql).toContain("plainto_tsquery('english'");
  });

  it("tells the grid which fields matched, as ES's highlight did", async () => {
    const pool = fakePool({
      rowsFor: () => [
        {
          id: 1,
          people: "Unidentified Maker",
          culture: "Hopi Pueblo",
          title: "Bowl",
        },
      ],
    });
    pgSearch.setPool(pool);
    const res = await pgSearch.performSearch(keyword("pueblo"));
    expect(res.hits.hits[0].highlight).toEqual({ culture: [""] });
  });
});

describe("year filter", () => {
  const years = (beginDate, endDate) => ({
    query: {
      bool: {
        must: [
          { range: { beginDate: { gte: beginDate } } },
          { range: { endDate: { lte: endDate } } },
        ],
      },
    },
  });

  it("compares the dates as numbers, including years BCE", () => {
    const t = pgSearch.translate(years("-4000", "0"));
    expect(t.params).toEqual([-4000, 0]);
    expect(t.sql).toContain(
      "CASE WHEN begin_date ~ '^-?[0-9]+$' THEN begin_date::int END) >= $1"
    );
    expect(t.sql).toContain(
      "CASE WHEN end_date ~ '^-?[0-9]+$' THEN end_date::int END) <= $2"
    );
  });

  it("leaves out undated works (stored as 0–0)", () => {
    const t = pgSearch.translate(years(1800, 1900));
    expect(t.sql).toContain("NOT (begin_date = '0' AND end_date = '0')");
  });
});

describe("visual descriptor filters", () => {
  it("compare the signed value, not its absolute value", () => {
    const t = pgSearch.translate({
      query: {
        bool: {
          must: [{ dis_max: { queries: [{ range: { line: { gte: 0.5 } } }] } }],
        },
      },
    });
    expect(t.sql).toContain("(v2->'descriptors'->>'line')::float >= $1");
    expect(t.sql).not.toMatch(/abs\(/i);
    expect(t.params).toEqual([0.5]);
  });
});

describe("other filters", () => {
  it("looks tour works up by lowercased inventory number", () => {
    const t = pgSearch.translate({
      query: { bool: { filter: { terms: { invno: ["BF950", "01.24.18"] } } } },
    });
    expect(t.sql).toContain("lower(invno) = ANY($1)");
    expect(t.params).toEqual([["bf950", "01.24.18"]]);
  });

  it("ignores clause types it doesn't know instead of passing them through", () => {
    const t = pgSearch.translate({
      query: { bool: { must: [{ script: { source: "x" } }] } },
    });
    expect(t.params).toEqual([]);
    expect(t.sql).not.toContain("WHERE");
  });

  it("caps the page size", () => {
    expect(pgSearch.translate({ size: 1000000 }).sql).toMatch(/LIMIT 500 /);
  });
});

describe("unpublished works (removed_at set)", () => {
  it("are left out of search", async () => {
    const pool = fakePool();
    pgSearch.setPool(pool);
    await pgSearch.performSearch({ query: { match_all: {} } });
    expect(searchSql(pool).sql).toContain("removed_at IS NULL");
  });

  it("are left out of object reads", async () => {
    const pool = fakePool();
    pgSearch.setPool(pool);
    await pgSearch.getObjectById("5187");
    expect(pool.queries[1].sql).toContain("removed_at IS NULL");
  });

  it("are left out of related works, and a removed work has none", async () => {
    const pool = fakePool();
    pgSearch.setPool(pool);
    await pgSearch.performSearch({
      query: { more_like_this: { like: [{ _id: "5187" }] } },
    });
    const [, byEmbedding, bySharedFields] = pool.queries;
    expect(byEmbedding.sql).toContain("embedding <=>");
    [byEmbedding, bySharedFields].forEach(({ sql }) =>
      expect(sql.match(/removed_at IS NULL/g)).toHaveLength(2)
    );
  });

  it("are left out of artist suggestions and the dropdown lists", async () => {
    const pool = fakePool();
    pgSearch.setPool(pool);
    await pgSearch.getArtistSuggestions("pic");
    await pgSearch.getUniqueValues("people.text", "sortedName");
    const reads = pool.queries.filter(
      (q) => !q.sql.includes("information_schema")
    );
    expect(reads).toHaveLength(2);
    reads.forEach((q) => expect(q.sql).toContain("removed_at IS NULL"));
  });

  it("are not filtered on a store that has no removed_at column yet", async () => {
    const pool = fakePool({ hasRemovedAt: false });
    pgSearch.setPool(pool);
    await pgSearch.performSearch({ query: { match_all: {} } });
    expect(searchSql(pool).sql).not.toContain("removed_at");
  });
});

describe("related works", () => {
  const related = (rowsFor) => {
    const pool = fakePool({ rowsFor });
    pgSearch.setPool(pool);
    return pgSearch
      .performSearch({
        size: 150,
        query: { more_like_this: { like: [{ _id: "3362" }] } },
      })
      .then((res) => ({ ids: res.hits.hits.map((h) => h._id), pool }));
  };
  const isByEmbedding = (sql) => sql.includes("embedding <=>");

  it("come from the image embedding when the work has one", async () => {
    const { ids, pool } = await related((sql) =>
      isByEmbedding(sql) ? [{ id: 5128 }] : [{ id: 1 }]
    );
    expect(ids.map(Number)).toEqual([5128]);
    expect(pool.queries).toHaveLength(2); // the removed_at check, then one read
  });

  it("come from shared fields when the work has no embedding", async () => {
    const { ids, pool } = await related((sql) =>
      isByEmbedding(sql) ? [] : [{ id: 5794 }]
    );
    expect(ids.map(Number)).toEqual([5794]);
    expect(pool.queries[2].params).toEqual([3362, 150]);
    // Only works with a photo can be shown in the grid.
    expect(pool.queries[2].sql).toContain("image_secret <> ''");
  });
});

describe("a missing work", () => {
  it("reads as {} by id", async () => {
    pgSearch.setPool(fakePool());
    expect(await pgSearch.getObjectById("99999999")).toEqual({});
  });

  it("reads as {} for an id that isn't a number, without querying", async () => {
    const pool = fakePool();
    pgSearch.setPool(pool);
    expect(await pgSearch.getObjectById("not-a-number")).toEqual({});
    expect(pool.queries).toHaveLength(0);
  });

  it("searches as no hits, the shape the object page treats as not found", async () => {
    pgSearch.setPool(fakePool());
    const res = await pgSearch.search({
      query: {
        bool: {
          filter: { exists: { field: "imageSecret" } },
          must: [{ match: { _id: "abc" } }],
        },
      },
    });
    expect(res.hits.total).toEqual({ value: 0, relation: "eq" });
    expect(res.hits.hits).toEqual([]);
  });

  it("answers no hits rather than throwing when the database fails", async () => {
    pgSearch.setPool({
      query: async () => {
        throw new Error("connection refused");
      },
    });
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    const res = await pgSearch.search({ query: { match_all: {} } });
    spy.mockRestore();
    expect(res.hits.hits).toEqual([]);
  });
});
