/**
 * Postgres-backed drop-in for the old ElasticSearch service (strangler-fig: the React front-end is
 * unchanged; only this data layer swaps ES -> the Postgres V2 store). It accepts the exact ES query
 * bodies the client builds (via bodybuilder) and answers them from `collection.collection.collection_object`,
 * returning the identical ES response shape: { hits: { total: {value,relation}, hits: [{_index,_type,_id,_source}] } }.
 *
 * Guardrails (per "1b" — bounded/gated global search): parameterized SQL only (no string interpolation
 * of user input, so the Feb search-injection class can't reach the DB); a query-shape ALLOWLIST (only
 * known clause types are translated, everything else is ignored — arbitrary ES DSL cannot pass through);
 * and a hard result-size cap.
 */
// Harness copy of the pg-v2-backend-swap translator (CS-66). The pool is injected by the caller.
let pool = null;
const setPool = (p) => {
  pool = p;
};

const INDEX = process.env.ELASTICSEARCH_INDEX || "collection";
const MAX_SIZE = parseInt(process.env.PG_SEARCH_MAX_SIZE || "500", 10); // hard cap (client asks for up to 10000 for "whole room"; the store is ~3k, rooms are tiny)

// snake_case column -> camelCase ES _source field. The projection the client requests is honored,
// but id/imageSecret/imageOriginalSecret/invno are always present (needed for image URLs + renditions).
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
  published_archives_reference: "publishedArchivesReference", // feeds the "Archives Reference" accordion tab
  image_caption: "imageCaption", // pre-formatted primary caption (fixes single-image caption / "undefined")
  period: "period",
  highlight: "highlight",
  sorted_name: "sortedName",
  classification: "classification",
  begin_date: "beginDate",
  end_date: "endDate",
  copyright: "copyright",
  constituents: "constituents", // structured multi-constituent array (prefix/name/suffix/role/dates/nationality); additive, V1 `people` unchanged
  on_loan: "onLoan", // boolean: currently on an approved outgoing loan; additive, enrichLoans.ts
  images: "images", // carousel: [{secret,isPrimary,isArchive,caption}]; additive, enrichImages.ts (CloudFront-tiled, replaces live-NetX renditions)
  image_width: "imageWidth",
  image_height: "imageHeight", // primary-image intrinsic dims; additive, enrichImageDims.ts (grid <img width/height> → CLS)
};
const ALL_COLS = Object.keys(COL_TO_FIELD);
const ALWAYS = ["id", "invno", "image_secret", "image_original_secret"];

// Accent folding. ElasticSearch folds accents, so "cezanne" finds "Cézanne". The V2 `search_tsv` column
// keeps them, and a read-only login can't add `unaccent`, so fold with one fixed letter map applied to
// both sides: in SQL to the stored tsvector, in JS to the query text. Letters NFD can't split are listed.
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
// The tsvector's text form is `'lexeme':positions`; mapping letter to letter keeps it valid, so it casts
// straight back with weights and positions intact. The map is a constant, so it's inlined, not bound.
const FOLDED_TSV = `translate(search_tsv::text, '${FOLD_FROM}', '${FOLD_TO}')::tsvector`;
const MAX_TERMS = 10;

const asString = (b) => (typeof b === "string" ? JSON.parse(b) : b);
const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);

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
  if (src.id == null && row.id != null) src.id = Number(row.id);
  return src;
}

function esResponse(rows, total, projection) {
  return {
    took: 0,
    hits: {
      total: { value: total, relation: "eq" },
      hits: rows.map((r) => ({
        _index: INDEX,
        _type: "object",
        _id: String(r.id),
        _source: toSource(r, projection),
      })),
    },
  };
}

/** Extract a comparable list of query clauses from a (possibly nested) ES query body. */
function collectClauses(query) {
  const out = [];
  if (!query || typeof query !== "object") return out;
  if (query.bool) {
    for (const c of arr(query.bool.filter))
      out.push({ where: "filter", clause: c });
    for (const c of arr(query.bool.must))
      out.push({ where: "must", clause: c });
    for (const c of arr(query.bool.should))
      out.push({ where: "should", clause: c });
    out._msm = query.bool.minimum_should_match;
  } else {
    out.push({ where: "must", clause: query });
  }
  return out;
}

/** Translate an ES search body -> { sql, params, projection, moreLikeThisId }. Allowlist only. */
function translate(body) {
  const from = Math.max(0, parseInt(body.from, 10) || 0);
  const size = Math.min(MAX_SIZE, Math.max(1, parseInt(body.size, 10) || 25));
  const projection = Array.isArray(body._source) ? body._source : null;

  const where = [];
  const params = [];
  const p = (v) => {
    params.push(v);
    return `$${params.length}`;
  };

  const shoulds = []; // OR group (culture/nationality)
  let orderBy = null; // null => default
  let searchQuery = null;
  let moreLikeThisId = null;
  let moreLikeThisSurprise = 0; // 0 = most similar, 100 = most surprising (the related-objects slider)

  // ---- artrendex visual descriptors (stored in v2.descriptors) ----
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
    if (spec.gte != null)
      parts.push(`${descPath(field)} >= ${p(parseFloat(spec.gte))}`);
    if (spec.lte != null)
      parts.push(`${descPath(field)} <= ${p(parseFloat(spec.lte))}`);
    if (spec.gt != null)
      parts.push(`${descPath(field)} > ${p(parseFloat(spec.gt))}`);
    if (spec.lt != null)
      parts.push(`${descPath(field)} < ${p(parseFloat(spec.lt))}`);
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
  // translate a single visual sub-clause (range on a descriptor float, or a color multi_match) -> SQL cond
  const visualCond = (clause) => {
    if (!clause || typeof clause !== "object") return null;
    const t = Object.keys(clause)[0];
    const cc = clause[t];
    if (t === "range") {
      const f = Object.keys(cc)[0];
      return rangeCond(f, cc[f]);
    }
    if (
      t === "multi_match" &&
      (cc.fields || []).length &&
      (cc.fields || []).every((f) => /^color/.test(f))
    )
      return colorCond(cc.query);
    return null;
  };

  const clauses = collectClauses(body.query);
  for (const { where: bucket, clause } of clauses) {
    if (!clause || typeof clause !== "object") continue;
    const [type] = Object.keys(clause);
    const c = clause[type];
    switch (type) {
      case "exists":
        if (c.field === "imageSecret") where.push("image_secret <> ''");
        break;
      case "function_score": // landing randomization
        orderBy = "random()";
        break;
      case "match": {
        const field = Object.keys(c)[0];
        const val = typeof c[field] === "object" ? c[field].query : c[field];
        if (field === "_id") where.push(`id = ${p(parseInt(val, 10))}`);
        else if (field === "ensembleIndex")
          where.push(
            `${p(
              String(val)
            )} = ANY(string_to_array(ensemble_index::text, ','))`
          );
        break;
      }
      case "multi_match": {
        const fields = c.fields || [];
        // COLOR filter = multi_match over color.palette-*/color.average-* with a hex query.
        if (fields.length && fields.every((f) => /^color/.test(f))) {
          const cc = colorCond(c.query);
          if (cc) where.push(cc);
          break;
        }
        // Culture ADVANCED FILTER = multi_match over EXACTLY culture/nationality. The GLOBAL keyword
        // search also lists culture.* among many fields (people.*/title.*/medium.*/…) — so only treat
        // it as the culture filter when EVERY field is culture/nationality; otherwise it's global search.
        const isCulture =
          fields.length > 0 &&
          fields.every((f) => /^culture|^nationality/.test(f));
        if (isCulture) {
          shoulds.push(
            `(culture ILIKE ${p("%" + c.query + "%")} OR nationality ILIKE ${p(
              "%" + c.query + "%"
            )})`
          );
        } else {
          searchQuery = c.query; // global keyword search -> tsvector
        }
        break;
      }
      case "more_like_this":
        moreLikeThisId = parseInt((arr(c.like)[0] || {})._id, 10);
        if (c.dissimilar_percent != null)
          moreLikeThisSurprise = parseInt(c.dissimilar_percent, 10) || 0;
        break;
      case "terms": {
        const field = Object.keys(c)[0];
        const vals = c[field] || [];
        if (!vals.length) break;
        if (field === "classification")
          where.push(`classification = ANY(${p(vals.map(String))})`);
        else if (field === "people.text" || field === "people")
          where.push(`people = ANY(${p(vals.map(String))})`);
        else if (field === "objRightsTypeId")
          where.push(
            `obj_rights_type_id = ANY(${p(vals.map((v) => parseInt(v, 10)))})`
          );
        else if (field === "ensembleIndex")
          where.push(
            `string_to_array(ensemble_index::text, ',') && ${p(
              vals.map(String)
            )}`
          );
        break;
      }
      case "range": {
        const field = Object.keys(c)[0];
        const spec = c[field];
        // Year filter: the work's whole date span must sit inside the chosen years. The dates are text
        // columns, so compare them as numbers (as text, "-299" and "100" sort wrong), and leave out
        // undated works, which the store holds as 0–0.
        const year = (col) =>
          `(CASE WHEN ${col} ~ '^-?[0-9]+$' THEN ${col}::int END)`;
        const dated = "NOT (begin_date = '0' AND end_date = '0')";
        if (field === "beginDate" && spec.gte != null)
          where.push(
            `${year("begin_date")} >= ${p(parseInt(spec.gte, 10))} AND ${dated}`
          );
        else if (field === "endDate" && spec.lte != null)
          where.push(
            `${year("end_date")} <= ${p(parseInt(spec.lte, 10))} AND ${dated}`
          );
        else {
          const rc = rangeCond(field, spec);
          if (rc) where.push(rc);
        } // artrendex line/light/space/etc.
        break;
      }
      case "dis_max": {
        // Visual filters (colors + lines/light/space) are assembled into a dis_max (union). Reproduce as
        // an OR of the translated sub-conditions against v2.descriptors.
        const conds = (c.queries || []).map(visualCond).filter(Boolean);
        if (conds.length) where.push("(" + conds.join(" OR ") + ")");
        break;
      }
      default:
        break;
    }
  }

  // OR group with minimum_should_match => require at least one should to match
  if (shoulds.length) where.push("(" + shoulds.join(" OR ") + ")");

  // global keyword search -> tsvector rank. Reuse ONE placeholder in both WHERE and ORDER BY so the
  // params array matches the count query (which has only the WHERE clause) — no bind-count mismatch.
  // The site sends a plain multi_match (no operator), which ES runs as ANY word in ANY field, best match
  // first. So: fold accents, split on spaces, and OR one plainto_tsquery per word (Postgres drops stop
  // words and stems each one, as ES's analyzers do).
  const terms = searchQuery
    ? fold(searchQuery).split(/\s+/).filter(Boolean).slice(0, MAX_TERMS)
    : [];
  if (terms.length) {
    const tsq =
      "(" +
      terms.map((t) => `plainto_tsquery('english', ${p(t)})`).join(" || ") +
      ")";
    where.push(`${FOLDED_TSV} @@ ${tsq}`);
    if (!orderBy)
      orderBy = `ts_rank(${FOLDED_TSV}, ${tsq}) DESC, ensemble_index NULLS LAST, id`;
  }

  // sort translation (only when not already set by search/function_score)
  if (!orderBy) {
    const sort = arr(body.sort);
    for (const s of sort) {
      if (s && s._script) {
        // The client's painless sort is a SALTED random: (doc['_id'] + params.salt).hashCode(). The salt is
        // stable for the session, so pagination ("load more") stays consistent. Reproduce with a deterministic
        // hash of (id + salt) — plain random() would re-roll each page and duplicate/skip results. Fall back
        // to random() if no salt is present.
        // Sanitize to [A-Za-z0-9] and INLINE (not a bind param) — this is ORDER-BY-only, and the count
        // query shares the params array (WHERE-only), so a bind param here would mismatch its placeholder
        // count. Strict alphanumeric + wrapped in md5() → no injection.
        const salt = String(s._script?.script?.params?.salt ?? "").replace(
          /[^A-Za-z0-9]/g,
          ""
        );
        orderBy = salt ? `md5(id::text || '${salt}')` : "random()";
        break;
      }
      if (s && s.endDate) {
        orderBy = "end_date ASC NULLS LAST";
        break;
      } // artist filter
    }
  }
  if (!orderBy) orderBy = "ensemble_index NULLS LAST, id"; // stable gallery default

  const whereSql = where.length ? "WHERE " + where.join(" AND ") : "";
  const cols = ALL_COLS.join(", ");
  const sql = `SELECT ${cols} FROM collection.collection_object ${whereSql} ORDER BY ${orderBy} LIMIT ${size} OFFSET ${from}`;
  const countSql = `SELECT count(*)::int AS n FROM collection.collection_object ${whereSql}`;
  return {
    sql,
    countSql,
    params,
    projection,
    moreLikeThisId,
    moreLikeThisSurprise,
    size,
  };
}

/** pgvector "more like this" — replaces ES more_like_this. `surprise` (0-100, from the "more similar ↔
 * more surprising" slider) OFFSETS into the neighbor ranking: 0 returns the nearest matches; higher values
 * skip past them to a further, still-related band, so the result set genuinely changes as the slider moves. */
async function moreLikeThis(id, size, projection, surprise = 0) {
  const lim = Math.min(MAX_SIZE, size);
  const s = Math.max(0, Math.min(100, parseInt(surprise, 10) || 0));
  const offset = Math.round((s / 100) * 3 * lim); // 100% surprise → skip ~3 pages of nearest neighbors
  const cols = ALL_COLS.join(", ");
  const sql = `SELECT ${cols} FROM collection.collection_object
    WHERE image_secret <> '' AND id <> $1 AND embedding IS NOT NULL
      AND (SELECT embedding FROM collection.collection_object WHERE id = $1) IS NOT NULL
    ORDER BY embedding <=> (SELECT embedding FROM collection.collection_object WHERE id = $1)
    LIMIT $2 OFFSET $3`;
  const { rows } = await pool.query(sql, [id, lim, offset]);
  return esResponse(rows, rows.length, projection);
}

const performSearch = async (rawBody) => {
  const body = asString(rawBody) || {};
  const t = translate(body);
  if (t.moreLikeThisId)
    return moreLikeThis(
      t.moreLikeThisId,
      t.size,
      t.projection,
      t.moreLikeThisSurprise
    );
  const [dataRes, countRes] = await Promise.all([
    pool.query(t.sql, t.params),
    pool.query(t.countSql, t.params),
  ]);
  return esResponse(dataRes.rows, countRes.rows[0].n, t.projection);
};

const search = async (searchQuery) => {
  try {
    return await performSearch(searchQuery);
  } catch (error) {
    console.error(`[error] pg search: ${error.message}`);
    return { took: 0, hits: { total: { value: 0, relation: "eq" }, hits: [] } };
  }
};

const getObjectById = async (objectId) => {
  try {
    const cols = ALL_COLS.join(", ");
    const { rows } = await pool.query(
      `SELECT ${cols} FROM collection.collection_object WHERE id = $1`,
      [parseInt(objectId, 10)]
    );
    return rows[0] ? toSource(rows[0], null) : {};
  } catch (error) {
    console.error(`[error] pg getObjectById: ${error.message}`);
    return {};
  }
};

module.exports = {
  search,
  getObjectById,
  performSearch,
  translate,
  setPool,
  COL_TO_FIELD,
};
