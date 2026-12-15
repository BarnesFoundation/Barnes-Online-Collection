/**
 * Picks where the site's collection reads come from, by the SEARCH_BACKEND setting:
 *   es (default) - ElasticSearch, as the site has always worked
 *   v2           - the Postgres V2 store (pgSearchService.js); needs the PG_* settings
 *
 * Everything that reads collection data (search, object pages, related works, tours, the artist
 * suggestions, the search-assets job) goes through this module. To go back to ElasticSearch, set
 * SEARCH_BACKEND back to es.
 */
const BACKENDS = ["es", "v2"];

const resolveBackend = (env = process.env) => {
  const name = (env.SEARCH_BACKEND || "es").trim().toLowerCase();
  if (!BACKENDS.includes(name)) {
    throw new Error(
      `SEARCH_BACKEND must be one of ${BACKENDS.join(", ")} (got "${
        env.SEARCH_BACKEND
      }")`
    );
  }
  if (name === "v2") {
    // Fail at startup rather than answer every search with nothing.
    const missing = ["PG_HOST", "PG_USER"].filter((key) => !env[key]);
    if (missing.length) {
      throw new Error(
        `SEARCH_BACKEND=v2 reads from Postgres, but ${missing.join(" and ")} ${
          missing.length > 1 ? "are" : "is"
        } not set (EnablePostgresV2=true sets them)`
      );
    }
  }
  return name;
};

const name = resolveBackend();
const service =
  name === "v2"
    ? require("./pgSearchService")
    : require("./elasticSearchService");

module.exports = {
  name,
  isV2: name === "v2",
  search: service.search,
  getObjectById: service.getObjectById,
  performSearch: service.performSearch,
  resolveBackend,
};
