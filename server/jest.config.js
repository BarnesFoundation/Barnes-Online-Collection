// Server-side unit tests (CS-94). The front end keeps CRA's own Jest setup (`npm test`); these run in plain
// Node, for code under server/. Add tests next to the code as `*.test.js`. CS-59 covers the search path.
module.exports = {
  rootDir: __dirname,
  testEnvironment: "node",
  testMatch: ["**/*.test.js"],
};
