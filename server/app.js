const artObjectTitles = require("../src/artObjectTitles.json");
const auth = require("http-auth");
const AWS = require("aws-sdk");
const bodybuilder = require("bodybuilder");
const bodyParser = require("body-parser");
const memoryCache = require("memory-cache");
const express = require("express");
const fs = require("fs");
const morgan = require("morgan");
const path = require("path");
const request = require("request");
const s3 = new AWS.S3();
const { trackFileDownload } = require("./analytics");

const htpasswdFilePath = path.resolve(__dirname, "../.htpasswd");
const { ui, meta } = require("../src/shared/config");
const { generateObjectImageUrls } = require("../src/shared/utils");

// using this instead of ejs to template from the express routes after we fetch object data.
// because the webpack compiler is already using ejs.
const Handlebars = require("handlebars");
const canonicalRoot = ui.canonicalRoot;
const imageTrackBaseUrl = `/track/image-download/`;

const META_TITLE = meta.metaTitle;
const META_PLACENAME = meta.metaPlaceName;
const META_DESCRIPTION = meta.metaDescription;
const META_IMAGE = meta.metaImage;
const DEFAULT_TITLE_URL = meta.defaultTitleURL;
const META_NOT_FOUND_TITLE = meta.metaNotFoundTitle;
const META_NOT_FOUND_DESCRIPTION = meta.metaNotFoundDescription;

const clamp = (num, min, max) => Math.max(min, Math.min(max, num));

const { oneDay } = require("./constants/times");
const { withTrailingSlash } = require("./utils/withTrailingSlash");
const { splitQuery } = require("./utils/splitQuery");

const buildSearchAssets = require("../scripts/build-search-assets");
const craftService = require("./services/craftService");
const tourService = require("./services/tourService");
// ElasticSearch or the Postgres V2 store, by SEARCH_BACKEND (see searchBackend.js).
const searchBackend = require("./services/searchBackend");
const objectAssetService = require("./services/objectAssetService");
const {
  BARNES_SETTINGS,
  ALL_MORE_LIKE_THIS_FIELDS,
  MORE_LIKE_THIS_FIELDS,
  BASIC_FIELDS,
} = require("./constants/fields");

const normalizeDissimilarPercent = (req, res, next) => {
  if (req.query.dissimilarPercent !== undefined) {
    req.query.dissimilarPercent =
      Math.round(req.query.dissimilarPercent / 10) * 10;
  }
  next();
};

const relatedCache = (req, res, next) => {
  if (req.query.cache === "false") {
    console.log(`skipping cache`);
    next();
  } else {
    const { objectID, dissimilarPercent } = req.query;

    const cacheKey = (objectID, dissimilarPercent) => {
      if (objectID === undefined) {
        throw new Error(`objectID undefined`);
      }
      return `__cache__api_related_${objectID}_${dissimilarPercent}`;
    };

    const key = cacheKey(objectID, dissimilarPercent);
    const body = memoryCache.get(key);
    if (body) {
      res.append("x-cached", true);
      return res.send(body);
    }

    // warm cache: fetch once from ES, compute all 11 dissimilarity variations
    fetchAndSortRelated(objectID)
      .then(({ objectDescriptors, sorted }) => {
        for (let d = 0; d <= 100; d += 10) {
          const warmKey = cacheKey(objectID, d);
          if (!memoryCache.get(warmKey)) {
            memoryCache.put(
              warmKey,
              computeRelated(objectDescriptors, sorted, d),
              oneDay
            );
          }
        }
      })
      .catch((error) => {
        console.error(
          `[error] cache warming for object ${objectID}:`,
          error.message
        );
      });

    next();
  }
};

const getIndexHtmlPromise = () => {
  return new Promise((resolve, reject) => {
    fs.readFile(
      path.resolve(__dirname, "..", "build", "index.html"),
      "utf8",
      (err, data) => {
        err ? reject(err) : resolve(data);
      }
    );
  });
};

AWS.config.update({
  accessKeyId: process.env.AWS_ACCESS_KEY,
  secretAccessKey: process.env.AWS_SECRET_KEY,
});

const signedUrlExpireSeconds = 60 * 5;

let esIndex = process.env.ELASTICSEARCH_INDEX;

const app = express();

// Setup logger
app.use(
  morgan(
    ':remote-addr - :remote-user [:date[clf]] ":method :url HTTP/:http-version" :status :res[content-length] :response-time ms'
  )
);

app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// redirect http to https
if (process.env.NODE_ENV === "production") {
  app.enable("trust proxy");
  app.use(function (req, res, next) {
    if (
      req.headers["x-cf-proto"] === "https" ||
      (req.headers["x-forwarded-proto"] &&
        req.headers["x-forwarded-proto"].toLowerCase() === "https")
    ) {
      return next();
    }
    if (
      req.headers["x-forwarded-proto"] &&
      req.headers["x-forwarded-proto"].toLowerCase() === "http"
    ) {
      return res.redirect("https://" + req.headers.host + req.url);
    }
    return next();
  });
}

app.get("/health", (req, res) => {
  res.json({ success: true });
});

// Block requests that bypass CloudFront
if (process.env.NODE_ENV === "production") {
  app.use(function (req, res, next) {
    if (req.path === "/health") return next();
    if (req.headers["x-cf-secret"] !== "Fuckth3b0ts!") {
      return res.status(403).send("Forbidden");
    }
    return next();
  });
}

// if in production, and .htpasswd file exists, set up authentication
if (process.env.NODE_ENV === "production" && fs.existsSync(htpasswdFilePath)) {
  const basic = auth.basic({
    file: htpasswdFilePath,
  });
  app.use(auth.connect(basic));
}

// Serve static assets
// let index fall through to the wild card route
app.use(
  express.static(path.resolve(__dirname, "..", "build"), { index: false })
);

app.get("/api/latestIndex", (req, res) => {
  res.json(esIndex);
});

app.get("/api/objects/:object_id", async (req, res) => {
  const objectId = req.params.object_id;
  const objectResponse = await searchBackend.getObjectById(objectId);

  return res.json(objectResponse);
});
app.use("/api/search", async (req, res) => {
  // Get the body from a GET or POST request
  const searchQuery = req.method === "GET" ? req.query.body : req.body.body;
  const searchResponse = await searchBackend.search(searchQuery);
  // Lets the post-deploy smoke test confirm which store answered. Only sent for V2, so ElasticSearch
  // responses stay exactly as they were.
  if (searchBackend.isV2) res.set("x-search-backend", "v2");

  // Enrich each hit with its carousel renditions from the V2 collection store (replaces the former
  // live NetX DAMS fetch). Guard against error responses that carry no hits.
  if (
    searchResponse &&
    searchResponse.hits &&
    Array.isArray(searchResponse.hits.hits)
  ) {
    searchResponse.hits.hits = await objectAssetService.getAssetsForArtworks(
      searchResponse.hits.hits
    );
  }

  return res.json(searchResponse);
});

function getObjectDescriptors(objectID) {
  let body = bodybuilder()
    .filter("exists", "imageSecret")
    .from(0)
    .size(1)
    .query("match", "_id", objectID)
    .rawOption("_source", BASIC_FIELDS)
    .build();

  return searchBackend
    .search(body)
    .then((searchResponse) => {
      const hits = searchResponse.hits.hits;
      return hits.length ? hits[0]._source : {};
    })
    .catch((error) => {
      console.error(`[error] getObjectDescriptors:`, error.message);
    });
}

function getRelatedObjects(objectID) {
  let body = bodybuilder()
    .filter("exists", "imageSecret")
    .from(0)
    .size(25)
    .query("more_like_this", {
      like: [
        {
          _index: esIndex,
          _id: objectID,
        },
      ],
      fields: ALL_MORE_LIKE_THIS_FIELDS,
      min_term_freq: 1,
      minimum_should_match: "10%",
    })
    .rawOption("_source", BASIC_FIELDS)
    .build();

  return searchBackend
    .search(body)
    .then((searchResponse) => searchResponse.hits.hits)
    .catch((error) =>
      console.error(`[error] getRelatedObjects:`, error.message)
    );
}

const getDistance = (from, to) => {
  const fromKeys = Object.keys(from);
  const toKeys = Object.keys(to);
  const commonKeys = fromKeys.filter((key) => toKeys.includes(key));

  const descriptorKeys = MORE_LIKE_THIS_FIELDS.map((field) => {
    if (field.match(/(.*)[_-]\*$/)) {
      return field.slice(0, field.length - 1);
    } else if (field.match(/(.*)[.]\*$/)) {
      return field.slice(0, field.length - 2);
    }
    return field;
  });

  const distanceKeys = descriptorKeys.filter((descriptorKey) =>
    commonKeys.some((commonKey) => commonKey.indexOf(descriptorKey) === 0)
  );

  const distance = distanceKeys.reduce((sum, key) => {
    let absoluteDistance = 0;
    switch (key) {
      case "people":
        absoluteDistance = from[key] === to[key] ? 0 : 100;
        break;
      default:
        absoluteDistance = parseFloat(to[key]) - parseFloat(from[key]);
        break;
    }
    return sum + Math.pow(absoluteDistance, 2);
  }, 0);

  return distanceKeys.length > 0 ? distance / distanceKeys.length : Infinity;
};

const computeRelated = (objectDescriptors, sorted, dissimilarPercent) => {
  const similarPercent = 100 - clamp(dissimilarPercent, 0, 100);
  const similarRatio = similarPercent / 100.0;
  const maxSize = Math.min(BARNES_SETTINGS.size, sorted.length);
  const similarItemCount = Math.floor(maxSize * similarRatio);
  const similarItems = sorted.slice(0, similarItemCount);
  const dissimilarItems = sorted.slice(-(maxSize - similarItemCount));
  const objects = similarItems.concat(dissimilarItems).map((object) => ({
    _index: esIndex,
    _type: "object",
    _id: object.id,
    _source: object,
  }));

  return {
    hits: {
      total: objects.length,
      hits: objects,
    },
  };
};

const fetchAndSortRelated = (objectID) => {
  return Promise.all([
    getObjectDescriptors(objectID),
    getRelatedObjects(objectID),
  ]).then(([objectDescriptors, relatedObjects]) => {
    const sources = relatedObjects.map((object) => {
      const _source = object._source;
      Object.assign(_source, { id: parseInt(object._id) });
      return _source;
    });

    const sorted = sources.sort(
      (a, b) =>
        getDistance(a, objectDescriptors) - getDistance(b, objectDescriptors)
    );

    return { objectDescriptors, sorted };
  });
};

const getRelated = (objectID, dissimilarPercent) => {
  if (objectID === undefined) {
    throw new Error(`[error] in getRelated: objectID undefined`);
  }

  return fetchAndSortRelated(objectID).then(({ objectDescriptors, sorted }) =>
    computeRelated(objectDescriptors, sorted, dissimilarPercent)
  );
};

const getApiRelated = async (req, res) => {
  const { objectID, dissimilarPercent } = req.query;
  getRelated(objectID, req.x_dissimilar_percent || dissimilarPercent)
    .then((related) => {
      res.json(related);
    })
    .catch((error) => {
      console.error(`[error] problem with getRelated`);
      console.error(error);
    });
};

app.get(
  "/api/related",
  normalizeDissimilarPercent,
  relatedCache,
  getApiRelated
);

const getSignedUrl = (invno) => {
  const url = s3.getSignedUrl("getObject", {
    Bucket: process.env.AWS_BUCKET,
    Key: `assets/${invno}.jpg`,
    Expires: signedUrlExpireSeconds,
  });
  return url;
};

app.post("/api/objects/:object_invno/download", (req, res) => {
  const field = req.body.field;
  request(
    {
      uri: `https://${process.env.WUFOO_SUBDOMAIN}.wufoo.com/api/v3/forms/${process.env.WUFOO_DOWNLOAD_FORM}/entries.json`,
      method: "POST",
      auth: {
        username: process.env.WUFOO_USERNAME,
        password: process.env.WUFOO_PASSWORD,
        sendImmediately: false,
      },
      form: {
        Field1: field,
        Field3: req.params.object_invno,
      },
    },
    (err, response, body) => {
      if (err) res.status(500).json({ success: false });
      const parsedBody = JSON.parse(body);
      if (parsedBody.Success === 1) {
        res.json({ url: getSignedUrl(req.params.object_invno) });
      } else {
        res.status(500).json({ success: false });
      }
    }
  );
});

// todo #switchImportToRequire - temp copy, move this / consolidate
const getObject = (id) => {
  let body = bodybuilder().filter("exists", "imageSecret").from(0).size(25);

  body = body.query("match", "_id", id).build();

  return searchBackend.search(body).then((searchResponse) => {
    const objects = searchResponse.hits.hits.map((object) =>
      Object.assign({}, object._source, { id: object._id })
    );
    const object = objects.find((object) => {
      return parseInt(object.id, 10) === parseInt(id, 10);
    });

    return object;
  });
};

const renderAppObjectPage = (req, res, next) => {
  const objectID = req.params.id;
  const htmlFilePromise = getIndexHtmlPromise();

  return getObject(objectID)
    .then((objectData) => {
      const canonicalUrl = canonicalRoot + req.originalUrl;

      // No such object: the 404 page, which the client reaches too once its own lookup comes
      // back empty.
      if (!objectData || !objectData.id) {
        return renderAppNotFoundPage(req, res, next);
      }

      objectData = generateObjectImageUrls(objectData);

      htmlFilePromise
        .then((htmlFileContent) => {
          const template = Handlebars.compile(htmlFileContent);

          const artistOrCulture = objectData.culture || objectData.people;
          const metaTitle = `${META_TITLE} — ${artistOrCulture}: ${objectData.title}`;
          const metaImage = objectData.imageUrlSmall;
          const metaDescription = `Barnes Foundation Collection: ${artistOrCulture}. ${objectData.title} -- ${META_DESCRIPTION}`;

          const html = template({
            metaCanonical: canonicalUrl,
            metaDescription: metaDescription,
            metaPlacename: META_PLACENAME,
            metaImage: metaImage,
            metaTitle: metaTitle,
          });

          res.send(html);
        })
        .catch(next);
    })
    .catch((error) => {
      // A lookup that threw is an outage, not a missing object. Answering 404 here told crawlers
      // to drop real objects whenever the search backend was down.
      next(error);
    });
};

const getCorrectTitleUrl = (id, titleSlug) => {
  return `/objects/${id}/${titleSlug}/`;
};

const renderAppLandingPage = (req, res, next) => {
  const htmlFilePromise = getIndexHtmlPromise();
  const canonicalUrl = canonicalRoot + "/";

  htmlFilePromise
    .then((htmlFileContent) => {
      const template = Handlebars.compile(htmlFileContent);

      const html = template({
        metaCanonical: canonicalUrl,
        metaDescription: META_DESCRIPTION,
        metaPlacename: META_PLACENAME,
        metaImage: META_IMAGE,
        metaTitle: META_TITLE,
      });

      res.send(html);
    })
    .catch(next);
};

const renderAppNotFoundPage = (req, res, next) => {
  getIndexHtmlPromise()
    .then((htmlFileContent) => {
      const template = Handlebars.compile(htmlFileContent);

      const html = template({
        // The collection home, not the URL that missed: a canonical pointing at a page that
        // answers 404 is a signal to drop the real one.
        metaCanonical: canonicalRoot + "/",
        metaDescription: META_NOT_FOUND_DESCRIPTION,
        metaPlacename: META_PLACENAME,
        metaImage: META_IMAGE,
        metaTitle: META_NOT_FOUND_TITLE,
      });

      res.status(404).send(html);
    })
    .catch(next);
};

const getTitleSlug = (id) => {
  const objectTitleData = artObjectTitles[id] || {};
  const slug = objectTitleData.slug || DEFAULT_TITLE_URL;

  return slug;
};

app.get("/", (req, res, next) => {
  renderAppLandingPage(req, res, next);
});

app.get("/objects", (req, res, next) => {
  // let /objects/? render the home page with a search query.
  // but if the query is empty, redirect home.
  const query = req.query;
  const hasQueryKeys = Object.keys(query).length > 0;

  if (!hasQueryKeys) {
    return res.redirect(301, "/");
  }

  return renderAppLandingPage(req, res, next);
});

app.get("/objects/:id", (req, res, next) => {
  const titleSlug = getTitleSlug(req.params.id);
  const url = new URL(req.url, process.env.REACT_APP_CANONICAL_ROOT);
  const newUrl = url.pathname + "/" + titleSlug + url.search;

  return res.redirect(301, newUrl);
});

// special case redirect to handle old url formats
app.get("/objects/:id/ensemble", (req, res, next) => {
  const titleSlug = getTitleSlug(req.params.id);

  // target the end of the path with an optional slash (or slashes); keep the query
  const { path: urlPath, query } = splitQuery(req.url);
  const newUrl =
    urlPath.replace(/ensemble[/]*$/i, `${titleSlug}/ensemble`) + query;

  return res.redirect(301, newUrl);
});

// special case redirect to handle old url formats
app.get("/objects/:id/details", (req, res, next) => {
  const titleSlug = getTitleSlug(req.params.id);
  // target the end of the path with an optional slash (or slashes); keep the query
  const { path: urlPath, query } = splitQuery(req.url);
  const newUrl =
    urlPath.replace(/details[/]*$/i, `${titleSlug}/details`) + query;

  return res.redirect(301, newUrl);
});

app.get("/objects/:id/:title", (req, res, next) => {
  const slashedUrl = withTrailingSlash(req.url);
  if (slashedUrl) {
    return res.redirect(301, slashedUrl);
  }

  const titleSlug = getTitleSlug(req.params.id);

  if (titleSlug !== req.params.title) {
    // redirect to the correct title
    const redirectUrl =
      getCorrectTitleUrl(req.params.id, titleSlug) + splitQuery(req.url).query;
    return res.redirect(301, redirectUrl);
  }

  renderAppObjectPage(req, res, next);
});

app.get("/objects/:id/:title/:panel", (req, res, next) => {
  const titleSlug = getTitleSlug(req.params.id);

  if (titleSlug !== req.params.title) {
    // redirect to the correct title
    const redirectUrl =
      getCorrectTitleUrl(req.params.id, titleSlug) +
      req.params.panel +
      splitQuery(req.url).query;
    return res.redirect(301, redirectUrl);
  }

  renderAppObjectPage(req, res, next);
});

// Current setup of the Collection server requires server to
// know about the client-side routing
app.get("/tour/:id", (req, res, next) => {
  return renderAppLandingPage(req, res, next);
});
app.get("/eye-spy/:id", (req, res, next) => {
  return renderAppLandingPage(req, res, next);
});

// e.g. /track/image-download/5610_014b0a151d1954e6_o.jpg
// bucket and prefix needs to be dealt with...
app.get(`${imageTrackBaseUrl}:imageId`, (req, res) => {
  const imageBaseUrl = process.env.REACT_APP_IMAGE_BASE_URL;
  const imageBucket = process.env.REACT_APP_AWS_BUCKET;
  const imageBucketPrefix = process.env.REACT_APP_IMAGES_PREFIX;
  const imageId = req.params.imageId;
  const downloadUrl = `${imageBaseUrl}/${imageId}`;

  // GA4 file_download (CS-84). Fire-and-forget: the redirect never waits on analytics. This replaces a
  // Universal Analytics pageview, which stopped being processed when UA was shut down.
  trackFileDownload(req, imageId);
  return res.redirect(302, downloadUrl);
});

/** Endpoint for locally generating the assets file for the frontend */
app.use("/api/build-search-assets", async (req, res) => {
  const result = await buildSearchAssets.generateAndWriteAssets();
  res.json(result);
});

/** Endpoint for generating the assets file during deployment */
app.use("/api/get-search-assets", async (req, res) => {
  const result = await buildSearchAssets.generateAssets();
  res.json(result);
});

/** Endpoint for retrieving entries from the www Craft site */
app.get("/api/entries", craftService.entryCacher);

/** Endpoint for auto-suggest functionality from the www Craft site */
app.get("/api/suggest", craftService.getSuggestions);

/** Get autosuggest functionality for artists in advaned filters. */
app.get("/api/advancedSearchSuggest", craftService.getAutoSuggestions);

/** Endpoint for retrieving tour data */
app.get("/api/tour/:slug", tourService.getTour);
app.get("/api/eye-spy/:id", tourService.getTour);

// The 404 view is a React component behind the router's `path="*"`, so it renders only if we
// send the app shell. Anything that cannot use a page keeps a plain body.
app.use(function (req, res, next) {
  if (req.path.startsWith("/api/") || !req.accepts("html")) {
    return res.status(404).send("Error 404: Page not Found");
  }

  return renderAppNotFoundPage(req, res, next);
});

app.use(function (error, req, res, next) {
  if (error) console.error(error);
  res.status(500).send("Error 500: Sorry, something went wrong.");
});

module.exports = app;
