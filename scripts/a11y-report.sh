#!/bin/bash
# Automated accessibility scan of a deployed site (CS-94). Usage: scripts/a11y-report.sh https://<domain>
# Runs pa11y-ci with the axe engine over a few representative pages and writes a Markdown summary to
# a11y-report.md (and the raw results to a11y-report.json, pa11y's log to a11y-report.log). REPORT-ONLY: it always exits 0, so it never
# blocks a PR. The manual pass and the fixes are CS-96 – CS-102.
set -uo pipefail

BASE="${1:?usage: a11y-report.sh https://<domain>}"
PAGES=(
  "/"
  "/objects/?qtype=keyword&qval=renoir"
  "/objects/5187/Portrait-of-Jeanne-Durand-Ruel-(Portrait-de-Mlle.-J.)/"
)

CONFIG="$(mktemp)"
trap 'rm -f "$CONFIG"' EXIT

urls=""
for p in "${PAGES[@]}"; do urls="$urls\"$BASE$p\","; done
cat > "$CONFIG" <<EOF
{
  "defaults": {
    "runners": ["axe"],
    "standard": "WCAG2AA",
    "wait": 3000,
    "timeout": 60000,
    "chromeLaunchConfig": { "args": ["--no-sandbox", "--disable-dev-shm-usage"] }
  },
  "urls": [${urls%,}]
}
EOF

npx --yes pa11y-ci@4.1.1 --config "$CONFIG" --json > a11y-report.json 2> a11y-report.log
status=$?

node - "$BASE" <<'NODE'
const fs = require("fs");
const base = process.argv[2];
let out = "### Accessibility scan (axe, WCAG 2 AA) — report only\n\n";
let data;
try { data = JSON.parse(fs.readFileSync("a11y-report.json", "utf8")); } catch { data = null; }
if (!data || !data.results) {
  out += "The scan didn't produce results this time (see the workflow log). This never blocks the PR.\n";
} else {
  const rows = [];
  let total = 0;
  for (const [url, issues] of Object.entries(data.results)) {
    const list = Array.isArray(issues) ? issues.filter((i) => i && i.code) : [];
    total += list.length;
    const byCode = {};
    for (const i of list) byCode[i.code] = (byCode[i.code] || 0) + 1;
    const top = Object.entries(byCode).sort((a, b) => b[1] - a[1]).slice(0, 4)
      .map(([c, n]) => `\`${c}\` ×${n}`).join(", ");
    rows.push(`| ${url.replace(base, "") || "/"} | ${list.length} | ${top || "—"} |`);
  }
  out += `**${total} issue(s)** across ${rows.length} page(s).\n\n| Page | Issues | Most common |\n|---|---|---|\n${rows.join("\n")}\n\n`;
  out += "_Report only, it doesn't block merging. Fixes are tracked in CS-96 – CS-102. Full results: the `a11y-report` artifact._\n";
}
fs.writeFileSync("a11y-report.md", out);
console.log(out);
NODE

echo "(pa11y-ci exit code: $status; ignored, report only)"
exit 0
