import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const root = process.argv[2]
  ? pathToFileURL(resolve(process.argv[2]) + "/")
  : new URL("../.output/chrome-mv3/", import.meta.url);
const manifest = JSON.parse(
  await readFile(new URL("manifest.json", root), "utf8"),
);
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.default_locale, "zh_CN");
for (const language of ["zh_CN", "en"]) {
  const messages = JSON.parse(
    await readFile(new URL(`_locales/${language}/messages.json`, root), "utf8"),
  );
  for (const key of [
    "extensionName",
    "extensionDescription",
    "actionTitle",
    "openPanel",
  ])
    assert.ok(
      messages[key]?.message?.trim(),
      `Missing ${language} manifest message: ${key}`,
    );
}
assert.equal(manifest.background.type, "module");
assert.ok(manifest.permissions.includes("bookmarks"));
assert.ok(!manifest.permissions.includes("debugger"));
assert.ok(!manifest.permissions.includes("tabs"));
assert.ok(manifest.optional_permissions.includes("tabs"));
assert.ok(!manifest.host_permissions?.length, "Site access must stay optional");
assert.equal(manifest.options_ui.open_in_tab, true);
assert.ok(
  !manifest.web_accessible_resources?.length,
  "Extension pages must stay private",
);
const sourceMap = JSON.parse(
  await readFile(new URL("content-scripts/content.js.map", root), "utf8"),
);
for (const source of sourceMap.sources)
  assert.ok(
    !/readability|dexie|flexsearch|fuzzysort|pinyin|valibot|credentials|providers|i18n\/(?:en|index)\.ts/.test(
      source,
    ),
    `Heavy dependency in launcher: ${source}`,
  );
assert.ok(
  !manifest.content_scripts?.some((s) =>
    s.js.some((file) => file.includes("extractor")),
  ),
  "Extractor must only run after explicit recommendation consent",
);
const extractorMap = JSON.parse(
  await readFile(new URL("content-scripts/extractor.js.map", root), "utf8"),
);
for (const source of extractorMap.sources)
  assert.ok(
    !/credentials|providers|dexie|flexsearch|fuzzysort|pinyin/.test(source),
    `Private dependency in extractor: ${source}`,
  );
const background = await readFile(
  new URL(manifest.background.service_worker, root),
  "utf8",
);
assert.ok(
  !/(^|[^.\w])import\s*\(/.test(background),
  "MV3 worker must not contain dynamic imports",
);
for (const source of JSON.parse(
  await readFile(
    new URL(`${manifest.background.service_worker}.map`, root),
    "utf8",
  ),
).sources)
  assert.ok(
    !/m31coding|minisearch|orama|quickscore/.test(source),
    "Only the selected search engines may be bundled",
  );
let bytes = 0;
async function count(url) {
  for (const e of await readdir(url, { withFileTypes: true })) {
    const f = new URL(e.name + (e.isDirectory() ? "/" : ""), url);
    if (e.isDirectory()) await count(f);
    else if (!e.name.endsWith(".map")) bytes += (await readFile(f)).length;
  }
}
await count(root);
console.log(
  JSON.stringify(
    {
      manifest: "PASS",
      launcherDependencies: "PASS",
      backgroundModules: "PASS",
      runtimeBytes: bytes,
    },
    null,
    2,
  ),
);
