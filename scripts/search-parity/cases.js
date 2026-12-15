// CS-66 parity harness: the query bodies the front end actually sends, rebuilt with the same
// bodybuilder calls as src/actions/objects.js, object.js and server/app.js (copied, not imported:
// the front-end modules are ESM/JSX). Each case says how to compare ES vs V2:
//   "set"    = same works, order irrelevant (random/salted sorts, filters)
//   "ranked" = keyword search, compare the top of the list
//   "mlt"    = "visually similar" (ES more_like_this vs pgvector): overlap only, a different algorithm
// A case may carry `expected`: a known, accepted reason the two sides differ, printed in the report.
const bodybuilder = require("bodybuilder");
const assets = require("../../public/resources/searchAssets.json");

const SEARCH_FIELDS = [
  "people.*",
  "culture.*",
  "title.*",
  "invno",
  "medium.*",
  "period",
  "longDescription.*",
  "shortDescription.*",
];
const RAW_OPTION = [
  "id",
  "invno",
  "title",
  "people",
  "medium",
  "imageOriginalSecret",
  "imageSecret",
  "ensembleIndex",
  "visualDescription",
];
const SIZE = 110; // BARNES_SETTINGS.size
const SALT = "parity123";
const salted = [
  {
    _script: {
      type: "number",
      script: {
        lang: "painless",
        source: "(doc['_id'].value + params.salt).hashCode()",
        params: { salt: SALT },
      },
      order: "desc",
    },
  },
];

const base = (isLocation = false) =>
  bodybuilder()
    .sort("_score", "desc")
    .filter("exists", "imageSecret")
    .from(0)
    .size(isLocation ? 10000 : SIZE);

// findFilteredObjects(), one advanced filter at a time (+ the random salted sort it adds)
const filtered = (fn, { isLocation = false, keepSort = false } = {}) => {
  let b = base(isLocation);
  b = fn(b);
  b.rawOption("_source", RAW_OPTION);
  const body = b.build();
  if (!keepSort) body.sort = salted;
  return body;
};

// ES quirks V2 deliberately doesn't copy in keyword search: ES's culture.* is an exact, case-sensitive
// match on the whole value (so "pueblo" never matches culture "Pueblo"), and ES keeps stop words
// ("of", "a"), so any title with "of" matches "portrait of a woman".
const CULTURE_NOTE =
  "V2 broader: matches words in culture; ES only matches the whole culture value";
const KEYWORD_NOTES = {
  pueblo: CULTURE_NOTE,
  "Pennsylvania German": CULTURE_NOTE,
  "portrait of a woman":
    "V2 narrower: ES also matches the stop words 'of' and 'a'",
};

const keyword = (term) => {
  const body = base().build();
  body.query.bool.must = [
    { multi_match: { query: term, fields: SEARCH_FIELDS } },
  ];
  return body;
};

const cases = [];
// Landing grid (getAllObjects): highlights function_score + random. Totals only.
cases.push({
  name: "landing grid",
  kind: "set",
  body: base()
    .query("function_score", {
      query: { match_all: {} },
      functions: [
        {
          filter: {
            bool: {
              must: [
                { exists: { field: "imageSecret" } },
                { match: { highlight: "true" } },
              ],
            },
          },
          random_score: {},
          weight: 23,
        },
      ],
      boost: "5",
      max_boost: 42,
      score_mode: "max",
      boost_mode: "multiply",
    })
    .rawOption("_source", RAW_OPTION)
    .build(),
});
// Keyword search (searchObjects)
for (const t of [
  "renoir",
  "Cézanne",
  "cezanne",
  "matisse dance",
  "BF950",
  "01.24.18",
  "landscape",
  "chair",
  "portrait of a woman",
  "Pennsylvania German",
  "van gogh",
  "pueblo",
  "still life",
  "iron hinge",
  "Modigliani",
])
  cases.push({
    name: `keyword: ${t}`,
    kind: "ranked",
    body: keyword(t),
    expected: KEYWORD_NOTES[t],
  });
// Category (classification)
for (const { key } of assets.classifications.slice(0, 8))
  cases.push({
    name: `category: ${key}`,
    kind: "set",
    body: filtered((b) => b.query("terms", { classification: [key] })),
  });
// Culture (plain and the "Native American" culturesMap group)
for (const term of ["French", "American", "Navajo"])
  cases.push({
    name: `culture: ${term}`,
    kind: "set",
    body: filtered((b) =>
      b
        .orQuery("multi_match", {
          fields: ["culture", "nationality^10"],
          query: term,
          operator: "and",
        })
        .queryMinimumShouldMatch(1, true)
    ),
  });
cases.push({
  name: "culture: Native American (group)",
  kind: "set",
  body: filtered((b) => {
    for (const t of assets.culturesMap["Native American"])
      b.orQuery("multi_match", {
        fields: ["culture", "nationality^10"],
        query: t,
        operator: "and",
      });
    return b.queryMinimumShouldMatch(1, true);
  }),
});
// Year range
for (const [from, to] of [
  ["1800", "1900"],
  ["1900", "1950"],
  ["-4000", "0"],
])
  cases.push({
    name: `years: ${from}–${to}`,
    kind: "set",
    expected:
      "ES bug: most ES records have a blank endDate, so the ES filter misses them; V2 is correct by decision",
    body: filtered((b) =>
      b
        .query("range", "beginDate", { gte: from })
        .query("range", "endDate", { lte: to })
    ),
  });
// Room (ensembleIndex) — location queries ask for size 10000
for (const room of ["Main Room", "Room 2", "Room 15", "Room 22"])
  cases.push({
    name: `room: ${room}`,
    kind: "set",
    body: filtered(
      (b) => b.query("terms", { ensembleIndex: assets.locations[room] }),
      { isLocation: true }
    ),
  });
// Copyright
for (const [k, ids] of Object.entries(assets.copyrights))
  cases.push({
    name: `copyright: ${k}`,
    kind: "set",
    body: filtered((b) => b.query("terms", { objRightsTypeId: ids })),
  });
// Artist (sorted by endDate, no random sort)
for (const a of [
  "Pierre-Auguste Renoir",
  "Paul Cézanne",
  "Henri Matisse",
  "Pablo Picasso",
  "Unidentified Maker",
])
  cases.push({
    name: `artist: ${a}`,
    kind: "set",
    body: filtered(
      (b) => b.query("terms", { "people.text": [a] }).sort("endDate", "asc"),
      { keepSort: true }
    ),
  });
// Visual filters (dis_max of colors / lines / light / space)
const dis = (queries) =>
  filtered((b) => b.query("dis_max", { queries, tie_breaker: "0.5" }));
for (const hex of ["#bc8f8f", "#808080", "#4682b4"])
  cases.push({
    name: `color: ${hex}`,
    kind: "set",
    body: dis([
      {
        multi_match: {
          query: hex,
          fields: ["color.palette-*", "color.average-*"],
        },
      },
    ]),
  });
for (const f of ["vertical", "horizontal", "diagonal", "curvy"])
  cases.push({
    name: `lines: ${f}`,
    kind: "set",
    body: dis([{ range: { [f]: { gte: 0.7 } } }]),
  });
// ES indexes the descriptor numbers as text, and its analyzer drops the minus sign, so ES compares
// absolute values (|line| >= 0.5). V2 compares the signed number. Counting |value| in V2 reproduces
// ES to within the works ES has frozen.
const SIGN_NOTE =
  "ES bug: descriptors indexed as text lose their minus sign (ES compares absolute values); V2 uses the signed value";
cases.push({
  name: "lines: broken",
  kind: "set",
  expected: SIGN_NOTE,
  body: dis([{ range: { line: { gte: 0.5 } } }]),
});
cases.push({
  name: "light: 30",
  kind: "set",
  expected: SIGN_NOTE,
  body: dis([{ range: { light: { lte: 0.31 } } }]),
});
cases.push({
  name: "space: 30",
  kind: "set",
  expected: SIGN_NOTE,
  body: dis([{ range: { space: { lte: 0.31 } } }]),
});
// Search + filter combined
{
  const b = filtered((b) =>
    b.query("terms", { classification: ["Paintings"] })
  );
  b.query.bool.must = [
    ...(b.query.bool.must ? [].concat(b.query.bool.must) : []),
    { multi_match: { query: "landscape", fields: SEARCH_FIELDS } },
  ];
  delete b.sort;
  cases.push({
    name: "keyword + category: landscape in Paintings",
    kind: "set",
    body: b,
  });
}
// Visually similar (server/app.js getRelatedObjects)
for (const id of [5187, 4720, 7199])
  cases.push({
    name: `similar to ${id}`,
    kind: "mlt",
    expected:
      "by design: ES more_like_this (shared words) vs V2 image embeddings",
    body: bodybuilder()
      .filter("exists", "imageSecret")
      .from(0)
      .size(25)
      .query("more_like_this", {
        like: [{ _index: "collection", _id: id }],
        fields: ["tags.tag.*", "title.*", "people.*"],
        min_term_freq: 1,
        minimum_should_match: "10%",
      })
      .build(),
  });

module.exports = { cases };
