// Example server tests (CS-94): small pure helpers, so the harness has something real to run.
const { transformInvno } = require("./transformInvno");
const { splitArray } = require("./splitArray");
const { fixDiacritics } = require("./fixDiacritics");

describe("transformInvno", () => {
  it("turns Object Number dots into underscores (NetX folder names)", () => {
    expect(transformInvno("01.23.64")).toBe("01_23_64");
    expect(transformInvno("BF950")).toBe("BF950");
  });
});

describe("splitArray", () => {
  it("splits into chunks of the given size, keeping the remainder", () => {
    expect(splitArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(splitArray([], 3)).toEqual([]);
  });
});

describe("fixDiacritics", () => {
  it("repairs mis-encoded characters from the ES data", () => {
    expect(fixDiacritics("JosÃ© Benito Ortega")).toBe("José Benito Ortega");
  });

  it("returns undefined for anything that isn't a string", () => {
    expect(fixDiacritics(undefined)).toBeUndefined();
    expect(fixDiacritics(42)).toBeUndefined();
  });
});
