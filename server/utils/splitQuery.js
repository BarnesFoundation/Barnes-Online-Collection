/**
 * Splits a request URL into its path and its query string (with the "?"),
 * so a redirect can change the path and keep the query byte-for-byte.
 * @param {string} url - a request URL such as req.url ("/a/b?x=1")
 * @returns {{ path: string, query: string }} e.g. { path: "/a/b", query: "?x=1" }
 */
const splitQuery = (url) => {
  const queryStart = url.indexOf("?");
  if (queryStart === -1) return { path: url, query: "" };
  return { path: url.slice(0, queryStart), query: url.slice(queryStart) };
};

module.exports = { splitQuery };
