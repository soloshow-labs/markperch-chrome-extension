import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const build = resolve(root, process.argv[2] ?? ".output/chrome-mv3");
const components = JSON.parse(
  await readFile(resolve(root, "licenses/components.json"), "utf8"),
);
const notices = await readFile(resolve(root, "THIRD_PARTY_NOTICES.md"), "utf8");
const known = new Map();
for (const component of components) {
  assert.ok(!known.has(component.name), "Duplicate licensed component");
  known.set(component.name, component);
  const installed = JSON.parse(
    await readFile(
      resolve(root, "node_modules", component.name, "package.json"),
    ),
  );
  assert.equal(installed.version, component.version, component.name);
  assert.equal(installed.license, component.license, component.name);
  assert.ok(
    notices.includes(
      `| \`${component.name}\` | ${component.version} | ${component.license} |`,
    ),
    `Outdated notice table: ${component.name}`,
  );
  for (const name of component.files) {
    assert.match(name, /^[a-zA-Z0-9.-]+\.txt$/);
    const text = await readFile(resolve(root, "licenses", name), "utf8");
    assert.ok(text.length > 100, `Missing license text: ${name}`);
  }
}
const bundled = new Set();
let maps = 0;
async function inspect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) await inspect(path);
    else if (entry.name.endsWith(".map")) {
      maps++;
      for (const source of JSON.parse(await readFile(path, "utf8")).sources) {
        if (!source.includes("node_modules/")) continue;
        const parts = source.split("node_modules/").at(-1).split("/");
        const name = parts[0].startsWith("@")
          ? parts.slice(0, 2).join("/")
          : parts[0];
        assert.ok(known.has(name), `Uncovered bundled dependency: ${name}`);
        bundled.add(name);
      }
    }
  }
}
await inspect(build);
assert.ok(
  maps > 0 && bundled.size > 0,
  "Build maps required for license check",
);
console.log(
  JSON.stringify({ licenseCoverage: "PASS", bundledPackages: bundled.size }),
);
