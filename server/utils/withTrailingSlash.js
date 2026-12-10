/**
 * Returns the URL with a trailing slash on its path, or null when the path
 * already ends in one. The query string is kept as-is: the slash goes on the
 * path, never on the end of the query. (Appending it to the query broke the
 * last query value, and turned GA's `_gl=…..` linker into `…../`, which the
 * prod WAF blocks as path traversal.)
 * @param {string} url - a request URL such as req.url ("/a/b?x=1")
 * @returns {string|null}
 */
const withTrailingSlash = (url) => {
  const queryStart = url.indexOf("?");
  const path = queryStart === -1 ? url : url.slice(0, queryStart);
  const query = queryStart === -1 ? "" : url.slice(queryStart);

  if (path.endsWith("/")) return null;
  return `${path}/${query}`;
};

module.exports = { withTrailingSlash };
