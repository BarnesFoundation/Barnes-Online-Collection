const { withTrailingSlash } = require("./withTrailingSlash");

describe("withTrailingSlash", () => {
  it("adds a slash to a bare path", () => {
    expect(withTrailingSlash("/objects/3564/Dancing-Figures")).toBe(
      "/objects/3564/Dancing-Figures/"
    );
  });

  it("puts the slash on the path, not the end of the query", () => {
    expect(withTrailingSlash("/objects/3564/Dancing-Figures?a=b")).toBe(
      "/objects/3564/Dancing-Figures/?a=b"
    );
  });

  it("leaves a GA linker value ending in '..' intact (no '../')", () => {
    const gl =
      "_gl=1*mtmi6f*_ga*MTY2MjY4ODI2OC4xNzk0OTQ1OTc3*_ga_X*czE3OTY5MTE2MDYkbzE3JGcxJHQxNzk2OTExNjE3JGo0OSRsMCRoMA..";
    const out = withTrailingSlash(`/objects/3564/Dancing-Figures?${gl}`);
    expect(out).toBe(`/objects/3564/Dancing-Figures/?${gl}`);
    expect(out).not.toContain("../");
  });

  it("returns null when the path already ends in a slash, query or not", () => {
    expect(withTrailingSlash("/objects/3564/Dancing-Figures/")).toBeNull();
    expect(withTrailingSlash("/objects/3564/Dancing-Figures/?a=b")).toBeNull();
    expect(withTrailingSlash("/objects/3564/Dancing-Figures/?x=a/")).toBeNull();
  });
});
