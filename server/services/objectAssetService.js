/** Attaches carousel renditions (and, for a single object, provenance + archives reference) to search
 *  results by reading the V2 collection store (`collection_object.images[]` jsonb) instead of fetching
 *  live from the NetX DAMS. Read-only. The primary/grid images already resolve via CloudFront
 *  (imageSecret); this only sources the carousel/alternate/archival renditions.
 *
 *  Rendition shape mirrors the former NetX shape so the front-end caption code is unchanged; `_cf: true`
 *  routes image-URL building to CloudFront (getImageURLFromRendition).
 */
const pool = require("../utils/pgClient");
const memoryCache = require("memory-cache");
const { oneWeek } = require("../constants/times");

const SCHEMA = process.env.PG_SCHEMA || "collection";
const CACHE_PREFIX = "V2_ASSET_CACHE";
const cacheKey = (id) => `${CACHE_PREFIX}_${id}`;

/** A V2 images[] entry -> a rendition object the carousel understands (CloudFront via _cf). */
function toRendition(im, objectId) {
  return {
    _cf: true,
    objectId,
    secret: im.secret,
    fileName: `${im.secret}.jpg`,
    isPrimary: !!im.isPrimary,
    isArchive: !!im.isArchive,
    // Alt text (WCAG 1.1.1): the curator-authored NetX visual/archival description.
    description: im.description || "",
    attributes: {
      "Sync Type": [im.isArchive ? "Archives Sync" : ""],
      "Archives Correspondence Caption": [im.caption || ""],
      "Artwork Caption (TMS)": [im.caption || ""],
    },
  };
}

/** Batch-read V2 rows for the given object ids, with a per-id in-memory cache (mirrors the old DAMS cache). */
async function fetchV2ByIds(ids) {
  const out = new Map();
  const missing = [];
  for (const id of ids) {
    const cached = memoryCache.get(cacheKey(id));
    if (cached !== null && cached !== undefined) out.set(id, cached);
    else missing.push(id);
  }

  if (missing.length) {
    const { rows } = await pool.query(
      `SELECT id, images, published_provenance, published_archives_reference, image_caption
         FROM ${SCHEMA}.collection_object
        WHERE id = ANY($1)`,
      [missing]
    );
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    for (const id of missing) {
      const r = byId.get(Number(id)) || {};
      const rec = {
        images: Array.isArray(r.images) ? r.images : [],
        publishedProvenance: r.published_provenance || "",
        publishedArchivesReference: r.published_archives_reference || "",
        imageCaption: r.image_caption || "",
      };
      memoryCache.put(cacheKey(id), rec, oneWeek);
      out.set(id, rec);
    }
  }
  return out;
}

/**
 * Enrich each ES hit with its carousel renditions from the V2 store. A single-object request (the object
 * page) also gets its archival renditions + provenance/archives-reference text; multi-object requests
 * (search/grid) omit archival renditions, matching the prior behavior.
 */
async function getAssetsForArtworks(artworks) {
  if (!artworks || artworks.length === 0) return artworks;

  const ids = artworks
    .map((a) => a._source && a._source.id)
    .filter((id) => id !== null && id !== undefined);

  // Degrade gracefully: if the V2 store is unreachable/unconfigured, serve the results WITHOUT carousel
  // renditions rather than 500-ing search + object pages (search/tombstone/primary image are unaffected).
  let v2 = new Map();
  try {
    v2 = await fetchV2ByIds(ids);
  } catch (e) {
    console.error(
      `[objectAssetService] V2 read failed; serving without carousel renditions: ${e.message}`
    );
  }
  const isSingle = artworks.length === 1;

  return artworks.map((artwork) => {
    const id = artwork._source.id;
    const rec = v2.get(id) || {
      images: [],
      publishedProvenance: "",
      publishedArchivesReference: "",
      imageCaption: "",
    };
    const images = isSingle
      ? rec.images
      : rec.images.filter((im) => !im.isArchive);
    artwork._source.renditions = images.map((im) => toRendition(im, id));

    if (isSingle) {
      // Only overwrite provenance when V2 has it (ES already carries a copy; don't blank it).
      if (rec.publishedProvenance) {
        artwork._source.publishedProvenance = rec.publishedProvenance;
      }
      artwork._source.publishedArchivesReference =
        rec.publishedArchivesReference;
      // Pre-formatted primary caption from V2 (ES has none): fixes the single-image caption / "undefined".
      if (rec.imageCaption) artwork._source.imageCaption = rec.imageCaption;
    }
    return artwork;
  });
}

module.exports = {
  getAssetsForArtworks,
};
