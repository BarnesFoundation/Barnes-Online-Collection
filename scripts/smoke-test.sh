#!/bin/bash
# Post-deploy smoke test for the Lambda stack (CS-78). Usage: scripts/smoke-test.sh https://<domain>
# EXPECT_RENDITIONS=true (default) requires Postgres V2 carousel renditions on search hits; set it to
# false for an env running with EnablePostgresV2=false (prod until CS-55 is activated), which then
# asserts there are none.
# EXPECT_SEARCH_BACKEND=v2 requires search to be answered by the Postgres V2 store (SEARCH_BACKEND=v2);
# the default, es, asserts it was not.
# SETTLE_SECONDS=20 (PR previews; default 0) is how long the routing has to stay good before the checks start.
#
# Covers the paths that have actually broken before:
#   - POST /api/search (the object grid) — CloudFront OAC once rejected POST bodies while GET worked
#   - Postgres rendition enrichment on search hits (RDS IAM auth from Lambda)
#   - the server-side canonical /objects/:id -> /objects/:id/<title-slug>/ redirect (SSR routes)
# Retries absorb a cold start of the in-VPC Lambda. Needs curl + jq.
set -euo pipefail

BASE="${1:?usage: smoke-test.sh https://<domain>}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }

# /health, with retries for a cold start after the deploy.
for i in $(seq 1 10); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 30 "$BASE/health" || true)
  [ "$code" = "200" ] && break
  echo "health attempt $i -> $code; retrying"; sleep 6
done
[ "$code" = "200" ] || fail "/health -> $code"
echo "ok   /health"

# PR previews route through a CloudFront KeyValueStore entry (preview.yml). A new entry reaches CloudFront's
# edge servers one by one, so right after a deploy one request can hit this stack while the next still gets
# the router's 404 (text/plain). That made the single-shot checks below fail at random (GET / -> 404, a jq
# parse error on searchAssets.json, "uncompressed" JS). Wait until every request over SETTLE_SECONDS (at
# least 5 in a row) is served by this stack before checking anything else: 5 quick hits alone take about a
# second, and the router's 404 has come back right after them. Dev/prod have no such router, so they leave
# it at 0 and pass on the first rounds.
settle="${SETTLE_SECONDS:-0}"
ok=0; since=$SECONDS; settled=false
for i in $(seq 1 60); do
  if curl -s -m 15 "$BASE/resources/searchAssets.json" | jq -e '.artists | length > 0' >/dev/null 2>&1; then
    ok=$((ok + 1))
    if [ "$ok" -ge 5 ] && [ $((SECONDS - since)) -ge "$settle" ]; then settled=true; break; fi
    if [ "$settle" -gt 0 ]; then sleep 1; fi
  else
    echo "routing attempt $i: not served by this stack yet; waiting"; sleep 3
    ok=0; since=$SECONDS
  fi
done
[ "$settled" = true ] || fail "the site never served this stack's files consistently (CloudFront routing not propagated?)"
echo "ok   routing settled ($ok consecutive hits over $((SECONDS - since))s)"

code=$(curl -s -o /dev/null -w '%{http_code}' -m 30 "$BASE/")
[ "$code" = "200" ] || fail "GET / -> $code"
echo "ok   GET / (app shell)"

q='{"size":2,"query":{"match_all":{}}}'

get=$(curl -sS -m 60 -G "$BASE/api/search" --data-urlencode "body=$q")
n=$(jq -r '.hits.total.value // 0' <<<"$get")
[ "$n" -gt 0 ] || fail "GET /api/search returned no hits: $(head -c 300 <<<"$get")"
echo "ok   GET /api/search ($n hits)"

post=$(curl -sS -m 60 -X POST "$BASE/api/search" -H 'Content-Type: application/json' -d "{\"body\":$q}")
n=$(jq -r '.hits.total.value // 0' <<<"$post")
[ "$n" -gt 0 ] || fail "POST /api/search returned no hits: $(head -c 300 <<<"$post")"
echo "ok   POST /api/search ($n hits)"

# Which store answered search. A V2 stack marks its responses with x-search-backend: v2; an
# ElasticSearch one sends no such header. EXPECT_SEARCH_BACKEND=v2 (PR previews) requires the marker.
sb=$(curl -sS -o /dev/null -D - -m 60 -X POST "$BASE/api/search" -H 'Content-Type: application/json' -d "{\"body\":$q}" \
  | tr -d '\r' | awk -F': ' 'tolower($1)=="x-search-backend"{print $2}')
if [ "${EXPECT_SEARCH_BACKEND:-es}" = "v2" ]; then
  [ "$sb" = "v2" ] || fail "search was not answered by Postgres V2 (x-search-backend='$sb'; SEARCH_BACKEND not v2?)"
else
  [ -z "$sb" ] || fail "search answered by '$sb' but this env should use ElasticSearch"
fi
echo "ok   search backend: ${sb:-es}"

# The `renditions` key is always set (empty when the V2 read fails or is disabled), so count real ones
# over a wide sample: only a few percent of objects have carousel images.
wide=$(curl -sS -m 60 -X POST "$BASE/api/search" -H 'Content-Type: application/json' \
  -d '{"body":{"size":200,"query":{"match_all":{}}}}')
with=$(jq '[.hits.hits[]._source.renditions // [] | length | select(. > 0)] | length' <<<"$wide")
if [ "${EXPECT_RENDITIONS:-true}" = "true" ]; then
  [ "$with" -gt 0 ] || fail "no search hit carries Postgres renditions (V2 enrichment / RDS IAM auth broken?)"
  echo "ok   Postgres renditions on $with of 200 sampled hits"
else
  [ "$with" -eq 0 ] || fail "$with hits carry renditions but this env should run with Postgres V2 off"
  echo "ok   no renditions (Postgres V2 off, as configured)"
fi

# The advanced-search dropdowns load this file; a missing one broke them in cutover attempt #1.
sa=$(curl -sS -m 30 "$BASE/resources/searchAssets.json")
jq -e '(.artists | length) > 0 and (.classifications | length) > 0' <<<"$sa" >/dev/null \
  || fail "searchAssets.json missing or empty (advanced-search dropdowns)"
echo "ok   searchAssets.json ($(jq '.artists | length' <<<"$sa") artists)"

# Compression: the prod site serves JS brotli and search responses gzipped; an uncompressed stack is a
# silent page-weight regression.
enc() { curl -s -o /dev/null -D - -m 30 -H 'Accept-Encoding: gzip, br' "$@" | tr -d '\r' \
          | awk -F': ' 'tolower($1)=="content-encoding"{print $2}'; }
js=$(curl -sS -m 30 "$BASE/asset-manifest.json" | jq -r '.files["main.js"]')
e=$(enc "$BASE$js"); [ -n "$e" ] || fail "main JS served uncompressed ($js)"
echo "ok   JS compressed ($e)"
e=$(enc -X POST -H 'Content-Type: application/json' -d "{\"body\":$q}" "$BASE/api/search")
[ -n "$e" ] || fail "POST /api/search served uncompressed"
echo "ok   search responses compressed ($e)"

loc=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -m 30 --max-redirs 0 "$BASE/objects/7069")
[[ "$loc" == 301\ */objects/7069/* ]] || fail "canonical redirect /objects/7069 -> '$loc'"
echo "ok   SSR canonical redirect ($loc)"

# The object page's artist link puts raw JSON braces in the query string; the function URL 400s on those
# unless the CloudFront viewer-request function encodes them (-g: send the braces raw, like a browser).
code=$(curl -sg -o /dev/null -w '%{http_code}' -m 30 "$BASE/objects/?qtype=filter&qval={%22advancedFilters%22:{%22Artist%22:{%22Pablo%20Picasso%22:{%22filterType%22:%22Artist%22,%22value%22:%22Pablo%20Picasso%22,%22term%22:%22Pablo%20Picasso%22,%22index%22:1}}}}")
[ "$code" = 200 ] || fail "filter URL with raw braces -> $code"
echo "ok   filter URL with raw braces"

# A URL that matches nothing has to come back as the app shell carrying a 404, so the router's
# `path="*"` can render the NotFound page. The catch-all used to answer in bare text, which meant
# the 404 page existed in the bundle but no visitor ever saw it.
nf=$(curl -s -m 30 -w '\n%{http_code}' "$BASE/this-page-does-not-exist-smoke-test")
code=$(tail -n1 <<<"$nf")
[ "$code" = "404" ] || fail "unknown URL -> $code (want 404)"
grep -q '<div id="root">' <<<"$nf" || fail "unknown URL did not serve the app shell: $(head -c 200 <<<"$nf")"
grep -q 'Barnes Collection Online — Not Found' <<<"$nf" || fail "404 shell is missing the Not Found meta tags"
echo "ok   unknown URL -> 404 app shell"

# An API path keeps a plain body; serving a page to something parsing JSON helps nobody.
api=$(curl -s -m 30 -w '\n%{http_code}' "$BASE/api/this-endpoint-does-not-exist")
code=$(tail -n1 <<<"$api")
[ "$code" = "404" ] || fail "unknown /api URL -> $code (want 404)"
if grep -q '<div id="root">' <<<"$api"; then fail "unknown /api URL served the app shell"; fi
echo "ok   unknown /api URL -> plain 404"

# An object id that does not exist is a missing page, not an error: same 404 shell as any other
# unknown URL. It used to answer in bare text from the object route, ahead of the catch-all.
obj=$(curl -sL -m 30 -w '\n%{http_code}' "$BASE/objects/99999999")
code=$(tail -n1 <<<"$obj")
[ "$code" = "404" ] || fail "missing object id -> $code (want 404)"
grep -q '<div id="root">' <<<"$obj" || fail "missing object id did not serve the app shell: $(head -c 200 <<<"$obj")"
echo "ok   missing object id -> 404 app shell"

# The visually-similar slider. Its two ends have to return different objects, and no position may
# repeat one. Both broke when the candidate pool was no bigger than the response: the ends met in
# the middle of the pool, so every position returned the same objects, and the most-similar end
# returned each of them twice.
rel=""
for p in 0 50 100; do
  ids=$(curl -sS -m 60 "$BASE/api/related?objectID=7069&dissimilarPercent=$p" \
    | jq -r '[.hits.hits[]._id] | "\(length) \(unique | length) \(sort | join(","))"')
  n=$(cut -d' ' -f1 <<<"$ids"); u=$(cut -d' ' -f2 <<<"$ids"); set=$(cut -d' ' -f3- <<<"$ids")
  [ "$n" -gt 0 ] || fail "/api/related returned no objects at ${p}% dissimilar"
  [ "$n" = "$u" ] || fail "/api/related repeats objects at ${p}% dissimilar ($n returned, $u distinct)"
  rel="$rel$set"$'\n'
done
near=$(sed -n 1p <<<"$rel"); mid=$(sed -n 2p <<<"$rel"); far=$(sed -n 3p <<<"$rel")
[ "$near" != "$far" ] || fail "visually-similar slider: the two ends return the same objects"
# The middle has to move too. The first fix only grew a tail off the far end, so the nearest
# objects still led every result and the grid looked stuck until the slider hit 100%.
[ "$near" != "$mid" ] || fail "visually-similar slider: halfway matches the 'more similar' end"
[ "$mid" != "$far" ] || fail "visually-similar slider: halfway matches the 'more surprising' end"
echo "ok   visually-similar slider (every position differs, no repeats)"

echo "SMOKE OK: $BASE"
