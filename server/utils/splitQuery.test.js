const { splitQuery } = require("./splitQuery");

describe("splitQuery", () => {
  it("returns the whole URL as the path when there's no query", () => {
    expect(splitQuery("/objects/5/ensemble")).toEqual({
      path: "/objects/5/ensemble",
      query: "",
    });
  });

  it("splits at the first '?', keeping the query byte-for-byte", () => {
    expect(splitQuery("/objects/5/ensemble?_gl=1*abc..&x=a?b/")).toEqual({
      path: "/objects/5/ensemble",
      query: "?_gl=1*abc..&x=a?b/",
    });
  });

  it("keeps an empty query marker", () => {
    expect(splitQuery("/objects/5/details?")).toEqual({
      path: "/objects/5/details",
      query: "?",
    });
  });
});
