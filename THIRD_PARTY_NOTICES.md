# Third-party notices

MarkPerch's own source is provided under the MIT License in LICENSE. Third-party components retain their own licenses and copyrights.

The following components are present in the generated browser JavaScript. Versions are checked against the installed dependencies and source-map module list before packaging.

| Component | Version | License | License and attribution files | Source |
| --- | --- | --- | --- | --- |
| `@mozilla/readability` | 0.6.0 | Apache-2.0 | [`Apache-2.0.txt`](licenses/Apache-2.0.txt), [`readability-NOTICE.txt`](licenses/readability-NOTICE.txt) | [upstream](https://github.com/mozilla/readability) |
| `@wxt-dev/browser` | 0.3.0 | MIT | [`wxt-MIT.txt`](licenses/wxt-MIT.txt) | [upstream](https://github.com/wxt-dev/wxt/tree/main/packages/browser) |
| `dexie` | 4.4.6 | Apache-2.0 | [`Apache-2.0.txt`](licenses/Apache-2.0.txt), [`dexie-NOTICE.txt`](licenses/dexie-NOTICE.txt) | [upstream](https://github.com/dexie/Dexie.js) |
| `flexsearch` | 0.8.212 | Apache-2.0 | [`Apache-2.0.txt`](licenses/Apache-2.0.txt), [`flexsearch-NOTICE.txt`](licenses/flexsearch-NOTICE.txt) | [upstream](https://github.com/nextapps-de/flexsearch) |
| `fuzzysort` | 4.0.2 | MIT | [`fuzzysort-MIT.txt`](licenses/fuzzysort-MIT.txt) | [upstream](https://github.com/farzher/fuzzysort) |
| `pinyin-pro` | 3.29.4 | MIT | [`pinyin-pro-MIT.txt`](licenses/pinyin-pro-MIT.txt) | [upstream](https://github.com/zh-lx/pinyin-pro) |
| `valibot` | 1.5.0 | MIT | [`valibot-MIT.txt`](licenses/valibot-MIT.txt) | [upstream](https://github.com/open-circle/valibot) |
| `wxt` | 0.21.4 | MIT | [`wxt-MIT.txt`](licenses/wxt-MIT.txt) | [upstream](https://github.com/wxt-dev/wxt) |

The texts in licenses/ retain the upstream copyright statements. Readability and Dexie notices are copied from their installed packages; the FlexSearch notice preserves the distributed module's attribution header. The complete Apache License 2.0 is included alongside them. Fuzzysort, pinyin-pro and Valibot MIT texts are copied from their installed packages. WXT and @wxt-dev/browser are part of the WXT project; its MIT text is sourced from the [upstream license](https://github.com/wxt-dev/wxt/blob/main/LICENSE), because these npm packages do not include a separate license file.

Bundling and minification do not change the licenses of the embedded components. These license files and this notice accompany trial ZIP distributions. Third-party service names and model names identify services users may configure; those services are not distributed by this project. Development-only dependency metadata remains in package-lock.json and the respective npm packages; it is not represented as browser runtime code.

When upgrading or adding a runtime dependency, update licenses/components.json, its attribution texts, and this table, then run npm run build and npm run check:licenses. The checker rejects uncovered bundled packages and version/license mismatches; it does not replace a legal review of newly introduced licensing terms.
