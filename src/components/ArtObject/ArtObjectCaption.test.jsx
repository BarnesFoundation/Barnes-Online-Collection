import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import ArtObjectCaption from "./ArtObjectCaption";

const headings = (props) => {
  const div = document.createElement("div");
  div.innerHTML = renderToStaticMarkup(<ArtObjectCaption {...props} />);
  return [...div.querySelectorAll("h2, h3, h4")].map(
    (el) => `${el.tagName} ${el.textContent}`
  );
};

describe("caption under a work", () => {
  it("shows the artist, then the title", () => {
    expect(
      headings({ people: "Paul Cézanne", title: "The Card Players" })
    ).toEqual(["H2 Paul Cézanne", "H3 The Card Players"]);
  });

  it.each([undefined, null, ""])(
    "shows the title when the artist is %p",
    (people) => {
      expect(headings({ people, title: "Goblet" })).toEqual(["H2 Goblet"]);
    }
  );

  it("adds no empty headings", () => {
    expect(headings({ title: "", highlight: {} })).toEqual([]);
  });
});
