# MarkPerch · 归签

English | [简体中文](README.zh.md)

**Find the right folder for your Chrome bookmarks — fast.** Search your existing folders by name, full path or pinyin, pin your favorites, get instant local quick picks plus streamed AI recommendations from mainstream or local LLMs, and always confirm before saving.

<img src="docs/images/panel.en.png" alt="MarkPerch bookmark panel in English showing streamed AI recommendations with match scores, one-line reasons, pinned folders, Clean title, and Clean URL controls" width="460" />

_Rendered directly from the extension UI with demo folders and simulated streamed recommendations. No real API call, personal bookmarks, or API keys were used._

---

## Why MarkPerch

- **Sub-second folder selection & streaming AI**
  - **Instant local quick picks (< 15 ms)**: while AI runs, MarkPerch immediately surfaces up to 3 local quick picks from your past confirmed saves, same-domain history, and lexical hits — press `Alt/Option + 1` + `Cmd/Ctrl + Enter` to save immediately and cancel the in-flight AI request.
  - **SSE incremental streaming**: OpenAI-compatible and Anthropic streams push the top match and reason over `chrome.runtime.Port` as soon as the first entry finishes decoding, without waiting for trailing alternatives.
  - **Prompt Cache & vendor thinking-off**: static system rules and the deterministic folder catalog or adaptive branch frontier sit at the start of the prompt (with Anthropic `cache_control: { type: "ephemeral" }` and OpenAI-compatible prefix caching, achieving 60%–80%+ cache hit rates); implicit long reasoning is explicitly disabled on supported providers (DeepSeek, Z.AI, DashScope, Gemini, OpenAI reasoning models) with tight output caps.
  - **Zero wasted serial waits**: opening the panel pre-warms page extraction and local folder context / reference caches in parallel with panel mount (zero network calls, 5 s TTL, strictly honoring the AI switch and excluded sites), reuses already-injected `extractor.js`, shares a single IndexedDB bookmark scan with in-memory revision caches, surfaces per-stage timings (_Extract / Prepare / Recall / Rank / Verify_) under **Details**, and caps optional embedding waits at a configurable timeout (`800 ms` default, `100–5000 ms`) in **Fast** mode (across both Chat LLMs and TypeSafe Jev).
- **Multi-vendor & local LLM support**
  - Works with **OpenAI, Anthropic Claude, Google Gemini, DeepSeek, Alibaba DashScope, Z.AI, Moonshot Kimi, OpenRouter, SiliconFlow, local Ollama**, any **Custom OpenAI/Anthropic-compatible endpoint**, and **TypeSafe Jev**.
  - **Adaptive branch-frontier routing (never sends full large trees)**: libraries up to **150 folders** run in one fast structured pass; larger hierarchical libraries (> 150 folders, tested up to 800+ nested folders) automatically compress into a compact adaptive branch frontier without requiring embeddings or uploading the entire tree — **Fast** mode sends Top-40 local candidates plus the branch frontier (~6% of folders, 1-call direct match on ~74% of pages with on-demand branch expansion when needed), **Thorough** mode runs two-stage branch routing (~10% of folders, ~90% Top-3 accuracy), and **TypeSafe Jev** runs sub-second two-stage branch routing (Fast mode skips the redundant 3rd-round suitability call on high-confidence matches: **2.04 calls/page**, **0.63–0.75 s** warm avg, ~8% of folders, **72% Top-1 / 82% Top-3** on 822 folders). Pathological flat trees fall back gracefully to char-bounded groups.
  - **Convention-over-configuration setup & shared accounts**: switching providers during first-time setup auto-fills the endpoint, protocol, and recommended default model, defaults first-time cloud keys to the shared account pool (filtered strictly by capability and protocol), auto-detects locally installed Ollama models, and automatically reuses your primary Chat LLM for folder descriptions without requiring a second configuration; fetch live `/models` or enter any custom model ID.
- **Everyday bookmarking craftsmanship**
  - **Fast manual search & tree navigation**: auto-focused search across folder names, full paths, Chinese pinyin, and initials; nested folder tree with clickable breadcrumbs and step-by-step back navigation.
  - **Pinned folders**: pin up to 8 frequently used folders to the top of the panel (automatically deduplicated from _Recently used_ and synced in backups).
  - **Title & URL hygiene**: one-click local **Clean title** (strips unread counters and noisy site suffixes) and explicit, reversible **Clean URL** (removes `utm_*`, `fbclid`, `gclid`, `spm`, `spm_id_from`, `vd_source`, etc. — never mutates URLs silently).
  - **Duplicate awareness & toolbar badges**: toolbar icon displays a green `✓` badge on exact bookmarked pages and an amber `~` badge when a bookmark differs only by tracking params or `#hash`, paired with a gentle **Possibly already bookmarked** folder jump card.
  - **Safe writes, auto-close, delete & undo**: edit existing bookmarks, optionally auto-close the popup after saving with a `2.5 s` **Undo / Keep open** bar (automatically pauses on hover/focus and switches smoothly to edit mode if you keep interacting), safely delete with two-step confirmation + instant one-click **Restore**, and **Undo last save** with external-change protection.
- **Studio Light / Dark UI, Usage & Key-Free Backup**
  - Neutral slate + emerald design system with **System / Light / Dark** theme sync across the panel, 2-column options workbench, folder descriptions page, and fallback window.
  - **Full-pipeline local usage dashboard**: 7/30-day local request, input/output, and prompt-cache-hit token totals broken down by capability (_AI recommendations_ / _Page analysis_ / _Use existing bookmarks_) and model.
  - **Credential-free JSON backup**: export and import folder descriptions, pinned folders, exclusions, appearance preferences, and non-sensitive model routing — **strictly excluding all API keys**. Version 2 backups match folders by path. Import keeps local site exclusions and adds the sites from the file.
  - **Simplified Chinese & English**: starts in **Simplified Chinese** by default; switchable anytime in the options header.

> **Status:** version **0.1.0** (initial open-source MIT release). Manual bookmarking is completely free. Cloud model calls use your own provider account and may incur charges (local Ollama runs on your own machine). No bundled shared key, free quota, or Chrome Web Store listing yet.

---

## Install

### From a release ZIP

1. Download and unzip the latest release package from GitHub Releases into a permanent folder.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select `MarkPerch/extension` (the directory directly containing `manifest.json`).
4. Pin MarkPerch to Chrome's toolbar and try saving a bookmark manually first.

The ZIP includes bilingual installation guides, privacy notes, the MIT license, and third-party notices. See [the English installation guide](docs/install-guide.en.md) for upgrade and troubleshooting details.

### From source

Requires **Node.js 22.12+** and npm (plus **Python 3** for packaging checks):

```sh
npm ci
npm run build
```

Load `.output/chrome-mv3` in Chrome via **Load unpacked**. The manifest declares Chrome 134 or newer (the minimum declared version has not been independently verified on physical hardware).

---

## Quick Start (Step-by-Step)

1. **Try free manual bookmarking first (zero setup)**: pin MarkPerch to Chrome's toolbar, open any webpage, click the icon (or press `Alt + Shift + M` / `Option + Shift + M`), type a folder name or pinyin, and press `Cmd/Ctrl + Enter` to save.
2. **Turn on AI recommendations in 1 minute (only 1 API key needed)**:
   - Open MarkPerch **Options** (right-click toolbar icon → _Options_, or click **Settings** inside the panel).
   - Check **Automatically recommend when the bookmark panel opens**.
   - Pick your provider (e.g., **OpenAI**, **DeepSeek**, **Anthropic**, **Google Gemini**, **Alibaba DashScope**, or local **Ollama**): the endpoint, protocol, and recommended model fill in automatically.
   - Paste your API key (optional for local Ollama) and click **Save and enable** — Chrome asks once for host permission to that provider only.
   - You do **not** need to configure _Page analysis_ or _Use existing bookmarks_ (embeddings) to get started — libraries up to 150 folders run in a single pass, and larger hierarchical libraries automatically use adaptive branch-frontier routing without sending the full tree.
3. **Optional enhancements (only when needed)**:
   - **Folder descriptions**: for large libraries with closely related sibling folders, generate editable folder descriptions (reuses your primary Chat LLM automatically; only TypeSafe Jev requires a separate Chat model).
   - **Semantic reference data (off by default)**: rarely needed with adaptive branch routing; only useful for very flat or generically named bookmark trees.
   - **Privacy & backup**: exclude sensitive domains/folders under **Privacy & Exclusions**, and export a credential-free JSON backup under **Index, Usage & Backup** whenever migrating devices.

## Everyday Workflow & Shortcuts

1. Open any webpage and click the toolbar icon, press `Alt + Shift + M` (`Option + Shift + M` on macOS, customizable in Chrome), or click the optional dockable floating launcher. Each opens a separate extension window for bookmark actions and starts AI recommendations automatically when AI is enabled.
2. Search immediately (auto-focused), pick from **Pinned** or **Recently used**, browse the nested folder tree with breadcrumbs, or jump straight to an AI or local quick pick.
3. Optionally click **Clean title** or **Clean URL**, confirm the **Save to** destination, and press `Cmd/Ctrl + Enter` (or click **Save bookmark**).

| Shortcut                                     | Action                                                                |
| -------------------------------------------- | --------------------------------------------------------------------- |
| `Alt + Shift + M` (`Option + Shift + M`)     | Open / close MarkPerch panel                                          |
| `Alt/Option + 1–4` (or `1–4` outside inputs) | Select AI / quick-pick recommendation slot 1–4                        |
| `↑` / `↓`                                    | Move focus across recommendations, pinned folders, and search results |
| `Enter` (in search box)                      | Select top matching folder                                            |
| `Cmd / Ctrl + Enter`                         | Save bookmark immediately                                             |
| `Esc`                                        | Clear search query, or close panel when search is empty               |

---

## Language & Theme

MarkPerch starts in **Simplified Chinese** regardless of Chrome's browser locale. To switch to English, open the extension options, select **English** in the top-right language picker, and click **应用并刷新** (_Apply and reload_).

Theme (**System / Light / Dark**) can be changed in the options header or toggled directly via the Sun/Moon button in the bookmark panel header. Both preferences stay local and never alter your bookmarks or descriptions.

---

## Optional AI Services

| Service                    | When it runs                                                                                                      | Supported providers                                                                                                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AI recommendations**     | Opening the panel with AI enabled (toolbar, shortcut, or floating button), or clicking **Recommend** or **Retry** | OpenAI, Anthropic Claude, Google Gemini, DeepSeek, Alibaba DashScope, Z.AI, Moonshot, OpenRouter, SiliconFlow, local Ollama, Custom (OpenAI / Anthropic), or TypeSafe Jev |
| **Page analysis**          | Explicitly clicking **Analyze further** or **Generate folder descriptions**                                       | Any supported Chat LLM provider (reuse a shared account or configure independently)                                                                                       |
| **Use existing bookmarks** | Manually clicking **Update reference data**; later semantic recall during recommendations when enabled and ready  | Verified `/embeddings` providers only: OpenAI, Google Gemini, Alibaba DashScope, Z.AI, OpenRouter, SiliconFlow, local Ollama, or Custom (optional `dimensions`)           |

- **Start with just AI recommendations**: _Page analysis_ and _Use existing bookmarks_ are completely optional enhancements.
- **Reuse keys safely**: save a key once under **Shared provider accounts** (or check _Save as shared account_) to share it across all three capabilities.
- **Local Ollama**: loopback URLs (`http://localhost`, `http://127.0.0.1`, `http://[::1]`) work over HTTP without an API key; all remote endpoints strictly require HTTPS.
- **Folder descriptions page**: supports search, status filter pills (_All / Generated / Review needed / Pending_), inline manual editing, and single-folder regeneration in your active UI language (existing ready descriptions are preserved intact if a regeneration is stopped or fails).
- **No silent billing**: saving settings never sends a model request; connection tests, recommendations, deep analysis, and index updates only run on explicit user actions, and interrupted tasks are never replayed automatically.

<details>
<summary>Options workbench screenshot</summary>

<img src="docs/images/settings.en.png" alt="MarkPerch English options workbench showing AI recommendations, shared provider account pool, and optional services" width="900" />

_Demo configuration only; no real credentials or personal bookmarks are shown._
</details>

---

## Privacy & Permissions

- **Chrome remains the source of truth**: MarkPerch keeps its local mirror, search index, undo journal, learning records, vectors, folder descriptions, and daily numeric usage counters in local extension storage (`chrome.storage.session` stores completed recommendation IDs/scores only — never page text).
- **Local AES-GCM key storage**: API keys and shared accounts are encrypted locally in a separate credential database (v2). Because decryption material resides on the same device, this protects casual inspection rather than a compromised OS account.
- **Direct provider traffic**: when AI is enabled, bounded page content (input fields excluded) and relevant folder metadata go directly from your browser to your configured endpoint. Exclude sensitive websites and folders under **Privacy & Exclusions**, or leave AI off.
- **Minimal permissions**: only `bookmarks`, `storage`, `activeTab`, `scripting`, and `alarms` are required (`manifest.host_permissions` is empty). Model hosts, floating-launcher global site access (never triggered by narrow AI host permissions), and `tabs` (restricted-page fallback) are requested strictly on demand.
- **Zero telemetry & key-free backups**: no project-owned backend, analytics, or ads; exported backup JSON strictly excludes API keys and credential IDs. See [PRIVACY.en.md](PRIVACY.en.md) ([简体中文](PRIVACY.md)) for full details.

---

## Development & Verification

```sh
npm ci
npm run typecheck
npm run format:check
npm test
npm run test:package
npm run build
npm run check:artifact
npm run check:licenses
```

All automated tests run against synthetic data and mocked/intercepted endpoints without live API keys. Run `npm run package:zip` (Python 3 required) to build an audited release ZIP that verifies permissions, licenses, locales, and zero leaked debug maps, keys, or personal paths.

To benchmark real-website recall and accuracy offline (`--dry-run`, free) or with your own model (`data/.eval.env`, gitignored):

```sh
node scripts/eval-real-run.mjs --dataset scripts/fixtures/eval-public-real.json --dry-run
```

| Path                                                  | Responsibility                                                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `entrypoints/`                                        | MV3 background worker, lightweight content launcher, on-demand extractor, panel & options pages                    |
| `src/bookmarks/`, `src/storage/`                      | Native Chrome bookmark operations, URL tracking cleanup, mirror, write journal, recovery & usage counters          |
| `src/recommendation/`, `src/search/`, `src/indexing/` | Single-pass streamed Chat LLM & Jev engines, local quick-pick preview, pinyin/path search & vector index lifecycle |
| `src/providers/`, `src/credentials/`                  | Curated vendor catalog, OpenAI/Anthropic/Jev protocols, SSE/JSON bounded transport & AES-GCM vault (v2)            |
| `src/settings/`, `src/ui/`, `src/i18n/`               | Key-free JSON backup/restore, Studio Light/Dark design tokens, native DOM components & zh-CN/en catalogs           |
| `tests/`, `scripts/`                                  | Unit/integration regressions, offline accuracy benchmarks, artifact/license audits & release ZIP packager          |

Built with TypeScript, native DOM/CSS (zero frontend framework dependencies), and WXT for Chrome Manifest V3. Additional docs: [architecture (zh)](docs/architecture.zh.md), [CHANGELOG.md](CHANGELOG.md), [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md).

---

## Known Limitations

- AI suggestions can occasionally miss; always confirm the destination folder before saving.
- Bookmark/folder edits refresh local search automatically; _Use existing bookmarks_ preserves unchanged folder vectors and asks for a manual update when folders or models change (key rotation alone preserves existing vectors).
- Backup JSON transfers descriptions, pinned folders, exclusions, preferences, and non-sensitive model routes, while intentionally omitting API keys and vector indexes.
- If a bookmark write reports an uncertain state, verify in Chrome Bookmarks Manager before retrying.

## License

Source code is licensed under the [MIT License](LICENSE), © 2026 MarkPerch contributors. Bundled third-party dependencies retain their respective licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and `licenses/`.
