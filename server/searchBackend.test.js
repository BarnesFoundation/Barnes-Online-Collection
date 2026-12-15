// The SEARCH_BACKEND switch: es (the default) must leave the site exactly as it was; v2 must refuse
// to start without its Postgres settings, and a missing work must still be the 404 page.
const http = require("http");

const ENV_KEYS = [
  "SEARCH_BACKEND",
  "PG_HOST",
  "PG_USER",
  "REACT_APP_CANONICAL_ROOT",
];
let savedEnv;
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  ENV_KEYS.forEach((k) => delete process.env[k]);
  process.env.REACT_APP_CANONICAL_ROOT = "http://localhost";
  jest.resetModules();
});
afterEach(() => {
  [
    "./services/elasticSearchService",
    "./services/pgSearchService",
    "./services/objectAssetService",
    "./utils/pgClient",
  ].forEach((m) => jest.dontMock(m));
  ENV_KEYS.forEach((k) =>
    savedEnv[k] === undefined
      ? delete process.env[k]
      : (process.env[k] = savedEnv[k])
  );
});

// Start the app on a free port, call `path` without following redirects, and stop it again.
const call = (app, path, { method = "GET", body } = {}) =>
  new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const req = http.request(
        {
          port: server.address().port,
          path,
          method,
          headers: body ? { "Content-Type": "application/json" } : {},
        },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => {
            server.close();
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: data,
            });
          });
        }
      );
      req.on("error", (e) => {
        server.close();
        reject(e);
      });
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
  });

describe("resolveBackend", () => {
  const { resolveBackend } = jest.requireActual("./services/searchBackend");

  it("defaults to ElasticSearch", () => {
    expect(resolveBackend({})).toBe("es");
  });

  it("refuses v2 without the Postgres settings", () => {
    expect(() => resolveBackend({ SEARCH_BACKEND: "v2" })).toThrow(
      /PG_HOST and PG_USER are not set/
    );
    expect(() =>
      resolveBackend({ SEARCH_BACKEND: "v2", PG_HOST: "h" })
    ).toThrow(/PG_USER is not set/);
    expect(
      resolveBackend({ SEARCH_BACKEND: "v2", PG_HOST: "h", PG_USER: "u" })
    ).toBe("v2");
  });

  it("refuses an unknown backend", () => {
    expect(() => resolveBackend({ SEARCH_BACKEND: "solr" })).toThrow(
      /must be one of es, v2/
    );
  });
});

describe("with SEARCH_BACKEND unset (es)", () => {
  it("hands the ElasticSearch service's own functions to the app, untouched", () => {
    const backend = require("./services/searchBackend");
    const es = require("./services/elasticSearchService");
    expect(backend.name).toBe("es");
    expect(backend.isV2).toBe(false);
    expect(backend.search).toBe(es.search);
    expect(backend.getObjectById).toBe(es.getObjectById);
    expect(backend.performSearch).toBe(es.performSearch);
  });

  it("answers /api/search from ElasticSearch and never touches Postgres search", async () => {
    const esResponse = {
      hits: { total: { value: 1, relation: "eq" }, hits: [] },
    };
    jest.doMock("./services/elasticSearchService", () => ({
      search: jest.fn(async () => esResponse),
      getObjectById: jest.fn(),
      performSearch: jest.fn(),
    }));
    jest.doMock("./services/pgSearchService", () => {
      throw new Error("Postgres search must not load in es mode");
    });
    jest.doMock("./services/objectAssetService", () => ({
      getAssetsForArtworks: async (hits) => hits,
    }));
    const app = require("./app");
    const es = require("./services/elasticSearchService");

    const res = await call(app, "/api/search", {
      method: "POST",
      body: { body: { query: { match_all: {} } } },
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual(esResponse);
    expect(res.headers["x-search-backend"]).toBeUndefined();
    expect(es.search).toHaveBeenCalledWith({ query: { match_all: {} } });
  });
});

describe("with SEARCH_BACKEND=v2", () => {
  beforeEach(() => {
    process.env.SEARCH_BACKEND = "v2";
    process.env.PG_HOST = "localhost";
    process.env.PG_USER = "reader";
  });

  const mockStore = (rows) => {
    // An empty V2 store (with a removed_at column), behind the shared pool.
    jest.doMock("./utils/pgClient", () => ({
      query: async (sql) => {
        if (sql.includes("information_schema.columns")) return { rows: [{}] };
        if (sql.includes("count(*)")) return { rows: [{ n: rows.length }] };
        return { rows };
      },
    }));
    jest.doMock("./services/objectAssetService", () => ({
      getAssetsForArtworks: async (hits) => hits,
    }));
  };

  it("answers /api/search from Postgres and says so", async () => {
    mockStore([
      { id: 5187, invno: "BF950", title: "Card Players", image_secret: "s" },
    ]);
    const app = require("./app");
    const res = await call(app, "/api/search", {
      method: "POST",
      body: { body: { query: { match_all: {} } } },
    });
    expect(res.status).toBe(200);
    expect(res.headers["x-search-backend"]).toBe("v2");
    const data = JSON.parse(res.body);
    expect(data.hits.total.value).toBe(1);
    expect(data.hits.hits[0]._id).toBe("5187");
  });

  it("serves the 404 page for a work that is missing or taken off the site", async () => {
    mockStore([]);
    // The page shell comes from the front-end build, which tests don't have.
    const fs = require("fs");
    const readFile = jest
      .spyOn(fs, "readFile")
      .mockImplementation((file, enc, cb) => cb(null, "<html></html>"));
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    const app = require("./app");
    const titleSlug = require("../src/shared/config").meta.defaultTitleURL;
    const res = await call(app, `/objects/99999999/${titleSlug}/`);
    spy.mockRestore();
    readFile.mockRestore();
    expect(res.status).toBe(404);
  });
});
