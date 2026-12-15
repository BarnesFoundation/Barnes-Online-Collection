// CS-66 parity harness: runs every case in cases.js against prod ElasticSearch (through the live site's
// /api/search) and against the V2 translator (server/services/pgSearchService.js on Postgres V2, read-only login), then writes a
// report. READ-ONLY on both sides.
//
//   PG_HOST=… PG_USER=… PG_PASSWORD=… PG_DATABASE=postgres node scripts/search-parity/run.js [out.md]
//
// Env: SITE (default https://collection.barnesfoundation.org), PG_* for a SELECT-only V2 login.
process.env.PG_SEARCH_MAX_SIZE = process.env.PG_SEARCH_MAX_SIZE || "10000"; // compare whole result sets
const fs = require("fs");
const { Pool } = require("pg");
// The site's own V2 search service, so the harness tests exactly what ships.
const pg = require("../../server/services/pgSearchService");
const { cases } = require("./cases");

const SITE = process.env.SITE || "https://collection.barnesfoundation.org";
const UA = "Mozilla/5.0 (Barnes CS-66 parity harness; cosi)";
const SET_SIZE = 10000;

pg.setPool(
  new Pool({
    host: process.env.PG_HOST,
    port: +(process.env.PG_PORT || 5432),
    user: process.env.PG_USER,
    password: process.env.PG_PASSWORD,
    database: process.env.PG_DATABASE || "postgres",
    ssl: { rejectUnauthorized: false },
    max: 4,
  })
);

async function es(body) {
  const res = await fetch(`${SITE}/api/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": UA },
    body: JSON.stringify({ body }),
  });
  if (!res.ok) throw new Error(`ES ${res.status}`);
  const d = await res.json();
  const t = d?.hits?.total;
  return {
    total: typeof t === "object" ? t.value : t,
    ids: (d?.hits?.hits || []).map((h) => Number(h._id)),
  };
}
async function v2(body) {
  const d = await pg.performSearch(body);
  return {
    total: d.hits.total.value,
    ids: d.hits.hits.map((h) => Number(h._id)),
  };
}
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 100);

(async () => {
  const rows = [];
  for (const c of cases) {
    const body = JSON.parse(JSON.stringify(c.body));
    if (c.kind === "set") body.size = SET_SIZE;
    let E,
      V,
      err = "";
    try {
      [E, V] = await Promise.all([es(body), v2(body)]);
    } catch (e) {
      err = e.message;
    }
    if (err) {
      rows.push({ name: c.name, kind: c.kind, expected: c.expected, err });
      continue;
    }
    const eSet = new Set(E.ids),
      vSet = new Set(V.ids);
    const both = [...eSet].filter((i) => vSet.has(i)).length;
    const r = {
      name: c.name,
      kind: c.kind,
      expected: c.expected,
      esTotal: E.total,
      v2Total: V.total,
      both,
      onlyEs: [...eSet].filter((i) => !vSet.has(i)),
      onlyV2: [...vSet].filter((i) => !eSet.has(i)),
    };
    if (c.kind === "ranked" || c.kind === "mlt") {
      const k = c.kind === "mlt" ? 25 : 20;
      const eTop = E.ids.slice(0, k),
        vTop = new Set(V.ids.slice(0, k));
      r.topOverlap = `${eTop.filter((i) => vTop.has(i)).length}/${Math.min(
        k,
        eTop.length
      )}`;
      r.firstSame = E.ids[0] === V.ids[0];
    }
    rows.push(r);
    process.stdout.write(".");
  }
  // Single-object reads: field-by-field on a sample
  const sample = [5187, 4720, 7199, 6967, 5075, 6297, 4675, 5189, 7004, 6369];
  const F = [
    "invno",
    "title",
    "people",
    "medium",
    "culture",
    "displayDate",
    "dimensions",
    "creditLine",
    "classification",
    "imageSecret",
    "ensembleIndex",
    "shortDescription",
  ];
  const reads = [];
  for (const id of sample) {
    const E = await (
      await fetch(`${SITE}/api/objects/${id}`, {
        headers: { "User-Agent": UA },
      })
    ).json();
    const V = await pg.getObjectById(id);
    const norm = (x) =>
      x == null ? "" : String(x).replace(/\s+/g, " ").trim();
    reads.push({
      id,
      invno: E?.invno || V?.invno,
      diff: F.filter((f) => norm(E?.[f]) !== norm(V?.[f])),
    });
  }

  const L = [];
  L.push(
    `# CS-66 search parity: prod ElasticSearch vs V2 translator`,
    "",
    `Run ${new Date().toISOString()} · ES = ${SITE}/api/search · V2 = server/services/pgSearchService.js on Postgres V2 (read-only).`,
    ""
  );
  L.push(
    "| Case | Kind | ES total | V2 total | In both | Only ES | Only V2 | Top-N overlap | Same #1 | Expected difference |",
    "|---|---|---|---|---|---|---|---|---|---|"
  );
  for (const r of rows) {
    if (r.err) {
      L.push(`| ${r.name} | ${r.kind} | ERROR: ${r.err} |||||||| |`);
      continue;
    }
    L.push(
      `| ${r.name} | ${r.kind} | ${r.esTotal} | ${r.v2Total} | ${r.both} | ${
        r.onlyEs.length
      } | ${r.onlyV2.length} | ${r.topOverlap ?? ""} | ${
        r.firstSame === undefined ? "" : r.firstSame ? "yes" : "no"
      } | ${r.expected || ""} |`
    );
  }
  L.push(
    "",
    "## Single-object reads (fields that differ)",
    "",
    "| Object | id | Differing fields |",
    "|---|---|---|"
  );
  for (const x of reads)
    L.push(`| ${x.invno || ""} | ${x.id} | ${x.diff.join(", ") || "none"} |`);
  const out = process.argv[2] || "scripts/search-parity/report.md";
  fs.writeFileSync(out, L.join("\n") + "\n");
  fs.writeFileSync(
    out.replace(/\.md$/, ".json"),
    JSON.stringify({ rows, reads }, null, 1)
  );
  console.log(`\nwrote ${out}`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
