/**
 * Serves the site's collection reads from the Postgres V2 store (`collection.collection_object`)
 * instead of ElasticSearch. Used when SEARCH_BACKEND=v2 (see searchBackend.js).
 *
 * It takes the same ES query bodies the front end builds with bodybuilder and answers them with the
 * same ES response shape ({ hits: { total: { value, relation }, hits: [{ _index, _type, _id,
 * _source }] } }), so nothing upstream has to change.
 *
 * Guardrails: every user value is a bind parameter (no user text is pasted into SQL); only known
 * clause types are translated and anything else is ignored, so arbitrary ES DSL can't pass through;
 * result sizes are capped; and works taken off the site (removed_at set) are never returned.
 *
 * The product decisions where this deliberately differs from ElasticSearch are each marked
 * "PRODUCT DECISION" below, so they are easy to find and change.
 */

// The shared read-only pool (pgClient.js). Loaded on first use, so requiring this module has no side
// effects; tests and the parity harness inject their own with setPool().
let pool = null;
const getPool = () => {
  if (!pool) pool = require("../utils/pgClient");
  return pool;
};
const setPool = (p) => {
  pool = p;
  publishedCheck = null;
};

const INDEX = process.env.ELASTICSEARCH_INDEX || "collection";
// Hard cap on rows per response. The client asks for up to 10000 for a whole room; rooms hold a few
// hundred works at most.
const MAX_SIZE = parseInt(process.env.PG_SEARCH_MAX_SIZE || "500", 10);
const TABLE = "collection.collection_object";

// snake_case column -> camelCase ES _source field. The projection the client asks for is honored,
// but id/invno/imageSecret/imageOriginalSecret are always present (needed for image URLs).
const COL_TO_FIELD = {
  id: "id",
  invno: "invno",
  title: "title",
  people: "people",
  medium: "medium",
  image: "image",
  image_secret: "imageSecret",
  image_original_secret: "imageOriginalSecret",
  ensemble_index: "ensembleIndex",
  visual_description: "visualDescription",
  obj_rights_type_id: "objRightsTypeId",
  on_view: "onview",
  curatorial_approval: "curatorialApproval",
  short_description: "shortDescription",
  long_description: "longDescription",
  nationality: "nationality",
  birth_date: "birthDate",
  death_date: "deathDate",
  artist_prefix: "artistPrefix",
  artist_suffix: "artistSuffix",
  culture: "culture",
  display_date: "displayDate",
  dimensions: "dimensions",
  credit_line: "creditLine",
  bibliography: "bibliography",
  exh_history: "exhHistory",
  published_provenance: "publishedProvenance",
  published_archives_reference: "publishedArchivesReference",
  image_caption: "imageCaption",
  period: "period",
  highlight: "highlight",
  sorted_name: "sortedName",
  classification: "classification",
  begin_date: "beginDate",
  end_date: "endDate",
  copyright: "copyright",
  constituents: "constituents",
  on_loan: "onLoan",
  images: "images",
  image_width: "imageWidth",
  image_height: "imageHeight",
};
const ALL_COLS = Object.keys(COL_TO_FIELD);
const ALWAYS = ["id", "invno", "image_secret", "image_original_secret"];
const COLS_SQL = ALL_COLS.join(", ");

// ---- Unpublished works ------------------------------------------------------------------------
// The pipeline marks a work taken off the site by setting removed_at. Such a row must never reach
// a visitor: not in search, not on its object page, not as a related work. Older stores have no
// removed_at column, so look for it rather than assume it; the answer is kept for a few minutes,
// so a column added later is picked up without a redeploy.
const PUBLISHED_RECHECK_MS = 5 * 60 * 1000;
let publishedCheck = null;
const publishedFilter = () => {
  if (
    !publishedCheck ||
    Date.now() - publishedCheck.at > PUBLISHED_RECHECK_MS
  ) {
    const promise = getPool()
      .query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'collection' AND table_name = 'collection_object'
            AND column_name = 'removed_at'`
      )
      .then(({ rows }) => (rows.length ? "removed_at IS NULL" : null));
    publishedCheck = { at: Date.now(), promise };
    // Don't keep a failed check: ask again on the next request.
    promise.catch(() => {
      publishedCheck = null;
    });
  }
  return publishedCheck.promise;
};

// ---- Accent folding ---------------------------------------------------------------------------
// ElasticSearch folds accents, so "cezanne" finds "Cézanne". The V2 `search_tsv` column keeps them,
// and a read-only login can't add `unaccent`, so fold with one fixed letter map applied to both
// sides: in SQL to the stored tsvector, in JS to the query text. Letters NFD can't split are listed.
const FOLD_FROM =
  "àáâãäåāăąçćĉċčďđèéêëēĕėęěĝğġģĥħìíîïĩīĭįıĵķĺļľŀłñńņňòóôõöøōŏőŕŗřśŝşšţťŧùúûüũūŭůűųŵýÿŷźżž";
const FOLD_SPECIAL = { đ: "d", ħ: "h", ı: "i", ŀ: "l", ł: "l", ø: "o", ŧ: "t" };
const FOLD_TO = [...FOLD_FROM]
  .map((ch) => FOLD_SPECIAL[ch] || ch.normalize("NFD")[0])
  .join("");
const FOLD_MAP = Object.fromEntries(
  [...FOLD_FROM].map((ch, i) => [ch, FOLD_TO[i]])
);
const fold = (s) =>
  [...String(s).toLowerCase()].map((ch) => FOLD_MAP[ch] || ch).join("");
// The tsvector's text form is `'lexeme':positions`; mapping letter to letter keeps it valid, so it
// casts straight back with weights and positions intact. The map is a constant, so it's inlined.
const FOLDED_TSV = `translate(search_tsv::text, '${FOLD_FROM}', '${FOLD_TO}')::tsvector`;
const foldedCol = (col) =>
  `translate(lower(${col}), '${FOLD_FROM}', '${FOLD_TO}')`;
const MAX_TERMS = 10;

// PRODUCT DECISION (stop words): keyword search uses Postgres's English text search, which ignores
// stop words such as "of" and "a" ("portrait of a woman" matches on "portrait" and "woman").
// ElasticSearch matched them too, which pulled in hundreds of works on "of" alone.
const TS_CONFIG = "english";

const asObject = (b) => (typeof b === "string" ? JSON.parse(b) : b);
const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Build the ES `_source` object for a row, honoring the requested projection (or all fields). */
function toSource(row, projection) {
  const fields =
    projection && projection.length ? projection : Object.values(COL_TO_FIELD);
  const want = new Set(fields);
  const src = {};
  for (const [col, field] of Object.entries(COL_TO_FIELD)) {
    if (want.has(field) || ALWAYS.includes(col)) {
      let v = row[col];
      if (col === "id") v = v == null ? v : Number(v);
      if (v !== null && v !== undefined && v !== "") src[field] = v;
    }
  }
  return src;
}

// Fields the keyword search covers, in the order the result caption should name them. ES returned
// `highlight` (which fields matched) for keyword searches, and the grid shows it under each result
// as e.g. "(Culture)"; this gives the same hint by looking for the search words in each field.
const HIGHLIGHT_COLS = [
  ["people", "people"],
  ["culture", "culture"],
  ["title", "title"],
  ["invno", "invno"],
  ["medium", "medium"],
  ["period", "period"],
  ["long_description", "longDescription"],
  ["short_description", "shortDescription"],
];
function matchedFields(row, terms) {
  const words = terms.filter((t) => t.length > 2);
  if (!words.length) return undefined;
  const res = words.map((w) => new RegExp(`(^|[^a-z0-9])${escapeRegex(w)}`));
  const highlight = {};
  for (const [col, field] of HIGHLIGHT_COLS) {
    const text = row[col] == null ? "" : fold(row[col]);
    if (res.some((re) => re.test(text))) highlight[field] = [""];
  }
  return Object.keys(highlight).length ? highlight : undefined;
}

function esResponse(rows, total, projection, terms) {
  return {
    took: 0,
    hits: {
      total: { value: total, relation: "eq" },
      hits: rows.map((r) => {
        const hit = {
          _index: INDEX,
          _type: "object",
          _id: String(r.id),
          _source: toSource(r, projection),
        };
        const highlight = terms && terms.length && matchedFields(r, terms);
        if (highlight) hit.highlight = highlight;
        return hit;
      }),
    },
  };
}

const emptyResponse = () => esResponse([], 0, null);

/** Extract a flat list of clauses from a (possibly bool) ES query. */
function collectClauses(query) {
  const out = [];
  if (!query || typeof query !== "object") return out;
  if (query.bool) {
    for (const c of arr(query.bool.filter)) out.push(c);
    for (const c of arr(query.bool.must)) out.push(c);
    for (const c of arr(query.bool.should)) out.push(c);
  } else {
    out.push(query);
  }
  return out;
}

/**
 * Translate an ES search body into SQL. Allowlist only: clause types not handled here are ignored.
 * `published` is the unpublished-works condition from publishedFilter() (null on a store without
 * removed_at).
 */
function translate(body, { published = null } = {}) {
  const from = Math.max(0, parseInt(body.from, 10) || 0);
  const size = Math.min(MAX_SIZE, Math.max(1, parseInt(body.size, 10) || 25));
  const projection = Array.isArray(body._source) ? body._source : null;

  const where = [];
  const params = [];
  const p = (v) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (published) where.push(published);

  const shoulds = []; // culture filter: an OR group
  let orderBy = null;
  let searchQuery = null;
  let moreLikeThisId = null;

  // ---- Visual descriptors (lines, light, space), stored in v2.descriptors ----
  // PRODUCT DECISION (visual descriptors): compare the SIGNED descriptor values. ElasticSearch indexed
  // them as text and lost the minus sign, so its ranges compared absolute values (e.g. "broken lines"
  // matched 193 works in ES, 114 here). Note the object page shows these scores mapped from -1..1 to
  // 0..100 while the filters send 0..1 thresholds; the scale itself is a separate open question.
  const DESC_FLOATS = new Set([
    "line",
    "light",
    "space",
    "vertical",
    "diagonal",
    "horizontal",
    "curvy",
  ]);
  const descPath = (f) => `(v2->'descriptors'->>'${f}')::float`;
  const rangeCond = (field, spec) => {
    if (!DESC_FLOATS.has(field) || !spec) return null;
    const parts = [];
    for (const [op, sql] of [
      ["gte", ">="],
      ["lte", "<="],
      ["gt", ">"],
      ["lt", "<"],
    ]) {
      const n = parseFloat(spec[op]);
      if (spec[op] != null && Number.isFinite(n))
        parts.push(`${descPath(field)} ${sql} ${p(n)}`);
    }
    return parts.length ? "(" + parts.join(" AND ") + ")" : null;
  };
  const colorCond = (hex) => {
    if (!hex) return null;
    const h = p(String(hex));
    return (
      `((v2->'descriptors'->'colorClosest') ? ${h} OR (v2->'descriptors'->'colorPalette') ? ${h}` +
      ` OR v2->'descriptors'->>'colorAverage' = ${h} OR v2->'descriptors'->>'colorAverageClosest' = ${h})`
    );
  };
  const isColorMatch = (c) =>
    (c.fields || []).length && c.fields.every((f) => /^color/.test(f));
  // One visual sub-clause (a descriptor range or a color multi_match) -> SQL condition
  const visualCond = (clause) => {
    if (!clause || typeof clause !== "object") return null;
    const t = Object.keys(clause)[0];
    const cc = clause[t];
    if (t === "range") {
      const f = Object.keys(cc)[0];
      return rangeCond(f, cc[f]);
    }
    if (t === "multi_match" && isColorMatch(cc)) return colorCond(cc.query);
    return null;
  };

  // PRODUCT DECISION (year filter): a work matches when its whole date span sits inside the chosen
  // years, compared as numbers (the dates are text columns; as text "-299" and "100" sort wrong), and
  // undated works, stored as 0–0, are left out. ElasticSearch missed most works because their
  // endDate was blank in the index.
  const year = (col) =>
    `(CASE WHEN ${col} ~ '^-?[0-9]+$' THEN ${col}::int END)`;
  const dated = "NOT (begin_date = '0' AND end_date = '0')";

  for (const clause of collectClauses(body.query)) {
    if (!clause || typeof clause !== "object") continue;
    const [type] = Object.keys(clause);
    const c = clause[type];
    if (!c || typeof c !== "object") continue;
    switch (type) {
      case "exists":
        if (c.field === "imageSecret") where.push("image_secret <> ''");
        break;
      case "function_score": // landing grid: random order
        orderBy = "random()";
        break;
      case "match": {
        const field = Object.keys(c)[0];
        const val = typeof c[field] === "object" ? c[field].query : c[field];
        if (field === "_id") {
          const id = parseInt(val, 10);
          where.push(Number.isFinite(id) ? `id = ${p(id)}` : "FALSE");
        } else if (field === "ensembleIndex")
          where.push(
            `${p(
              String(val)
            )} = ANY(string_to_array(ensemble_index::text, ','))`
          );
        break;
      }
      case "multi_match": {
        const fields = c.fields || [];
        if (isColorMatch(c)) {
          const cc = colorCond(c.query);
          if (cc) where.push(cc);
          break;
        }
        // The culture advanced filter is a multi_match over exactly culture/nationality. The global
        // keyword search lists culture among many fields, so only treat it as the culture filter
        // when every field is culture or nationality.
        const isCulture =
          fields.length > 0 &&
          fields.every((f) => /^culture|^nationality/.test(f));
        if (isCulture) {
          const like = "%" + String(c.query) + "%";
          shoulds.push(
            `(culture ILIKE ${p(like)} OR nationality ILIKE ${p(like)})`
          );
        } else {
          searchQuery = c.query;
        }
        break;
      }
      case "more_like_this":
        moreLikeThisId = parseInt((arr(c.like)[0] || {})._id, 10);
        break;
      case "terms": {
        const field = Object.keys(c)[0];
        const vals = arr(c[field]);
        if (!vals.length) break;
        if (field === "classification")
          where.push(`classification = ANY(${p(vals.map(String))})`);
        else if (field === "people.text" || field === "people")
          where.push(`people = ANY(${p(vals.map(String))})`);
        else if (field === "objRightsTypeId")
          where.push(`obj_rights_type_id = ANY(${p(vals.map(String))})`);
        else if (field === "ensembleIndex")
          where.push(
            `string_to_array(ensemble_index::text, ',') && ${p(
              vals.map(String)
            )}`
          );
        else if (field === "invno")
          // Tours look works up by inventory number, lowercased.
          where.push(
            `lower(invno) = ANY(${p(vals.map((v) => String(v).toLowerCase()))})`
          );
        break;
      }
      case "range": {
        const field = Object.keys(c)[0];
        const spec = c[field] || {};
        const gte = parseInt(spec.gte, 10);
        const lte = parseInt(spec.lte, 10);
        if (field === "beginDate" && Number.isFinite(gte))
          where.push(`${year("begin_date")} >= ${p(gte)} AND ${dated}`);
        else if (field === "endDate" && Number.isFinite(lte))
          where.push(`${year("end_date")} <= ${p(lte)} AND ${dated}`);
        else {
          const rc = rangeCond(field, spec);
          if (rc) where.push(rc);
        }
        break;
      }
      case "dis_max": {
        // The visual filters (colors, lines, light, space) arrive as a dis_max: a work matches any.
        const conds = arr(c.queries).map(visualCond).filter(Boolean);
        if (conds.length) where.push("(" + conds.join(" OR ") + ")");
        break;
      }
      default:
        break;
    }
  }

  if (shoulds.length) where.push("(" + shoulds.join(" OR ") + ")");

  // Global keyword search. The site sends a plain multi_match, which ES runs as ANY word in ANY
  // field, best match first. So: fold accents, split on spaces, and OR one plainto_tsquery per word
  // (Postgres drops stop words and stems each word, as ES's analyzers did). One placeholder set is
  // shared by WHERE and ORDER BY, so the count query (WHERE only) binds the same params.
  // PRODUCT DECISION (culture words): `search_tsv` holds the words of the culture field, so a keyword
  // matches a single word within culture ("pueblo" finds "Hopi Pueblo"). ElasticSearch only matched
  // the whole culture value, so results here are broader.
  const terms = searchQuery
    ? fold(searchQuery).split(/\s+/).filter(Boolean).slice(0, MAX_TERMS)
    : [];
  if (terms.length) {
    const tsq =
      "(" +
      terms
        .map((t) => `plainto_tsquery('${TS_CONFIG}', ${p(t)})`)
        .join(" || ") +
      ")";
    where.push(`${FOLDED_TSV} @@ ${tsq}`);
    if (!orderBy)
      orderBy = `ts_rank(${FOLDED_TSV}, ${tsq}) DESC, ensemble_index NULLS LAST, id`;
  }

  if (!orderBy) {
    for (const s of arr(body.sort)) {
      if (s && s._script) {
        // The client's random sort is salted: (doc['_id'] + params.salt).hashCode(). The salt is
        // stable for a session so "load more" pages stay consistent; reproduce it with a
        // deterministic hash of id + salt. The salt is cut to [A-Za-z0-9] and inlined (ORDER BY
        // only, so the count query's params stay the same), wrapped in md5(): no injection.
        const script = s._script.script || {};
        const salt = String(
          (script.params && script.params.salt) || ""
        ).replace(/[^A-Za-z0-9]/g, "");
        orderBy = salt ? `md5(id::text || '${salt}')` : "random()";
        break;
      }
      if (s && s.endDate) {
        orderBy = "end_date ASC NULLS LAST"; // artist filter: oldest first
        break;
      }
    }
  }
  if (!orderBy) orderBy = "ensemble_index NULLS LAST, id";

  const whereSql = where.length ? "WHERE " + where.join(" AND ") : "";
  return {
    sql: `SELECT ${COLS_SQL} FROM ${TABLE} ${whereSql} ORDER BY ${orderBy} LIMIT ${size} OFFSET ${from}`,
    countSql: `SELECT count(*)::int AS n FROM ${TABLE} ${whereSql}`,
    params,
    projection,
    moreLikeThisId,
    size,
    terms,
  };
}

// The words two works are compared on. A title counts for more than medium or culture, and
// "Untitled" isn't a title two works can share.
const COMPARE_WORDS = `(
    setweight(to_tsvector('${TS_CONFIG}', CASE WHEN title ILIKE 'untitled%' THEN '' ELSE coalesce(title, '') END), 'A') ||
    setweight(to_tsvector('${TS_CONFIG}', concat_ws(' ', medium, culture)), 'C'))`;

/**
 * Related works for a work with no embedding (it has no photo, or hasn't been embedded yet): the
 * works that share the most with it. Same artist counts most, then classification, then culture and
 * shared words. An unidentified artist or maker isn't a match. Params: $1 id, $2 limit.
 */
const sharedFieldsSql = (pub) => `
  WITH work AS (
    SELECT id AS w_id, classification AS w_classification, culture AS w_culture,
      CASE WHEN people ILIKE 'unidentified%' THEN '' ELSE people END AS w_people,
      (SELECT string_agg(quote_literal(lexeme), ' | ')::tsquery
         FROM unnest(${COMPARE_WORDS})) AS w_words
    FROM ${TABLE} WHERE id = $1 ${pub}
  ), scored AS (
    SELECT ${COLS_SQL},
      CASE WHEN people <> '' AND people = w_people THEN 3 ELSE 0 END +
      CASE WHEN classification <> '' AND classification = w_classification THEN 2 ELSE 0 END +
      CASE WHEN culture <> '' AND culture = w_culture THEN 1 ELSE 0 END +
      2 * coalesce(ts_rank(${COMPARE_WORDS}, w_words), 0) AS score
    FROM ${TABLE} CROSS JOIN work
    WHERE image_secret <> '' AND id <> w_id ${pub}
  )
  SELECT ${COLS_SQL} FROM scored WHERE score > 0 ORDER BY score DESC, id LIMIT $2`;

/**
 * "More like this" for the related-works panel: the nearest works by image embedding (pgvector), or
 * by shared fields for a work that has no embedding.
 * This is a different algorithm from ElasticSearch's more_like_this, which scored shared words.
 */
async function moreLikeThis(id, size, projection, published) {
  const lim = Math.min(MAX_SIZE, size);
  const pub = published ? `AND ${published}` : "";
  const sql = `SELECT ${COLS_SQL} FROM ${TABLE}
    WHERE image_secret <> '' AND id <> $1 AND embedding IS NOT NULL ${pub}
      AND (SELECT embedding FROM ${TABLE} WHERE id = $1 ${pub}) IS NOT NULL
    ORDER BY embedding <=> (SELECT embedding FROM ${TABLE} WHERE id = $1)
    LIMIT $2`;
  let { rows } = await getPool().query(sql, [id, lim]);
  if (!rows.length)
    ({ rows } = await getPool().query(sharedFieldsSql(pub), [id, lim]));
  return esResponse(rows, rows.length, projection);
}

/** Run an ES search body against V2. Throws on a database error (like the ES client's search). */
const performSearch = async (rawBody) => {
  const body = asObject(rawBody) || {};
  const published = await publishedFilter();
  const t = translate(body, { published });
  if (Number.isFinite(t.moreLikeThisId))
    return moreLikeThis(t.moreLikeThisId, t.size, t.projection, published);
  const [dataRes, countRes] = await Promise.all([
    getPool().query(t.sql, t.params),
    getPool().query(t.countSql, t.params),
  ]);
  return esResponse(dataRes.rows, countRes.rows[0].n, t.projection, t.terms);
};

/** Like performSearch, but never throws: a failure answers with no results. */
const search = async (searchQuery) => {
  try {
    return await performSearch(searchQuery);
  } catch (error) {
    console.error(`[error] pg search: ${error.message}`);
    return emptyResponse();
  }
};

/** One work's fields, or {} when it doesn't exist or has been taken off the site. */
const getObjectById = async (objectId) => {
  const id = parseInt(objectId, 10);
  if (!Number.isFinite(id)) return {};
  try {
    const published = await publishedFilter();
    const { rows } = await getPool().query(
      `SELECT ${COLS_SQL} FROM ${TABLE} WHERE id = $1${
        published ? ` AND ${published}` : ""
      }`,
      [id]
    );
    return rows[0] ? toSource(rows[0], null) : {};
  } catch (error) {
    console.error(`[error] pg getObjectById: ${error.message}`);
    return {};
  }
};

/**
 * Artist suggestions for the advanced-search artist box, as ES's terms aggregation returned them:
 * [{ key: <artist>, doc_count }], most works first, at most 200. Mirrors ES's bool_prefix match:
 * a work matches when its artist contains any of the typed words, the last one as a word prefix.
 */
const getArtistSuggestions = async (query) => {
  const words = fold(query || "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_TERMS);
  if (!words.length) return [];
  const params = [];
  const p = (v) => {
    params.push(v);
    return `$${params.length}`;
  };
  const conds = words.map((w, i) => {
    const end = i === words.length - 1 ? "" : "([^a-z0-9]|$)";
    return `${foldedCol("people")} ~ ${p(
      `(^|[^a-z0-9])${escapeRegex(w)}${end}`
    )}`;
  });
  const published = await publishedFilter();
  const { rows } = await getPool().query(
    `SELECT people AS key, count(*)::int AS doc_count FROM ${TABLE}
      WHERE image_secret <> '' AND people <> ''${
        published ? ` AND ${published}` : ""
      } AND (${conds.join(" OR ")})
      GROUP BY people ORDER BY doc_count DESC, people LIMIT 200`,
    params
  );
  return rows;
};

// ES field -> column, for the dropdown lists the search-assets job builds.
const AGG_COLUMNS = {
  "people.text": "people",
  "medium.keyword": "medium",
  classification: "classification",
  sortedName: "sorted_name",
};

/**
 * The distinct values of a field with their counts, as ES's terms aggregation returned them:
 * [{ key, doc_count[, <subField>] }], most common first, at most `size`. `subField` adds one
 * representative value of another field per bucket (ES used a top_hits sub-aggregation).
 */
const getUniqueValues = async (field, subField, size = 200) => {
  const col = AGG_COLUMNS[field];
  const subCol = subField ? AGG_COLUMNS[subField] : null;
  if (!col || (subField && !subCol))
    throw new Error(
      `no V2 column for ${field}${subField ? `/${subField}` : ""}`
    );
  const published = await publishedFilter();
  const { rows } = await getPool().query(
    `SELECT ${col} AS key, count(*)::int AS doc_count${
      subCol ? `, min(NULLIF(${subCol}, '')) AS sub` : ""
    } FROM ${TABLE}
      WHERE ${col} <> ''${published ? ` AND ${published}` : ""}
      GROUP BY ${col} ORDER BY doc_count DESC, ${col} LIMIT $1`,
    [Math.min(1000, size)]
  );
  return rows.map(({ key, doc_count, sub }) =>
    subCol ? { key, doc_count, [subField]: sub } : { key, doc_count }
  );
};

module.exports = {
  search,
  getObjectById,
  performSearch,
  getArtistSuggestions,
  getUniqueValues,
  translate,
  fold,
  setPool,
  COL_TO_FIELD,
};
