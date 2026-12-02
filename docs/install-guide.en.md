# MarkPerch: installation and everyday use

Version **0.1.0**. Instructions updated **2026-12-02**. Desktop Chrome 134 or newer is declared. You do not need Node.js or a source build when using the release ZIP.

## Install

1. Download and unzip the latest release ZIP from GitHub Releases and put the `MarkPerch` folder somewhere permanent.
2. Open `chrome://extensions`, turn on Developer mode, then choose Load unpacked.
3. Select **MarkPerch/extension**, which directly contains `manifest.json`.
4. Pin MarkPerch to Chrome's toolbar and refresh the webpage you want to bookmark.

Keep the installed folder. Moving or deleting it breaks the unpacked installation. The ZIP also includes the project license, third-party texts and privacy/security information.

## Set language and theme

The interface defaults to Simplified Chinese. Open the extension options, choose **English** in the top-right language picker, then click **应用并刷新** (_Apply and reload_). Save any other edits first. Reopen bookmark panels that were already open.

You can switch **System / Light / Dark** theme in the options header or toggle Light/Dark directly using the icon button in the bookmark panel header. Language and theme stay local to this profile and never alter your bookmark titles, folders or saved descriptions.

## Bookmark manually — no model setup needed

Open the panel from the toolbar, the Chrome-bound `Alt + Shift + M` shortcut (`Option + Shift + M` on macOS), or an enabled floating button. Search immediately (auto-focused), pin up to 8 frequent folders for instant access, or browse nested folders using tree breadcrumbs. Optionally click **Clean title** to trim noisy counters/suffixes or **Clean URL** to strip `utm_*`/`fbclid`/`spm`/`vd_source` tracking parameters (reversible, never silently altered), verify **Save to**, then click **Save bookmark** (or press `Cmd/Ctrl + Enter`). Press `Esc` to clear search or close the panel.

Selecting a folder alone does not save. The toolbar icon shows a green `✓` badge when the active page is already bookmarked (or amber `~` when a similar bookmark differs only by tracking params or `#hash`). Existing bookmarks can be edited or safely deleted with a two-step **Remove** button (with instant one-click **Restore**), and **Undo last save** reverses a verified save without overwriting external changes. If a result needs checking, inspect Chrome bookmarks before trying again.

The floating button retracts until hovered or focused. Clicking it opens the bookmark panel (and starts AI recommendations automatically when AI is enabled). Drag it and release to dock right. Its × hides it on the whole current website; restore the site from the hidden-sites list under **General & Entry**. This affects the button only, not AI exclusion rules.

## Optional AI

Under **AI & Models**, enable **AI recommendations** and choose any supported provider:

- **Mainstream Chat LLMs**: OpenAI, Anthropic Claude, Google Gemini, DeepSeek, Alibaba DashScope, Z.AI, Moonshot, OpenRouter, SiliconFlow, or any Custom OpenAI/Anthropic-compatible endpoint.
- **Local models**: Ollama (`http://localhost:11434/v1`, no API key required).
- **TypeSafe Jev**: supported for Jev users.

Pick a preset model, click **Fetch models** to load live model IDs from `/models`, or enter a custom model ID. Check **Save as shared account** (or manage accounts under **Shared provider accounts**) to reuse encrypted keys across **AI recommendations**, **Page analysis**, and **Use existing bookmarks**. Click **Save and enable** and grant host access when prompted. Saving does not call a model.

With Chat LLMs, smaller collections rank in a single structured SSE-streamed call (and larger libraries > 150 folders use adaptive branch-frontier routing in Fast mode, or two-stage branch routing / bounded screening in Thorough mode) with vendor thinking-off and prompt-cache prefix ordering: instant local **Quick picks** appear in milliseconds while AI runs, then the top match streams in first with a concise reason, match score, `Alt/Option + 1–4` shortcuts, and a one-click suggested folder button when no existing folder fits.

**Page analysis** and **Use existing bookmarks** remain independent and optional:

- **Page analysis** runs only when you click **Analyze further** or open **Generate folder descriptions** (which supports search, status filters, inline manual editing and single-folder regeneration; if unset, folder descriptions automatically reuse your Chat LLM configured under **AI recommendations**).
- **Use existing bookmarks** offers only providers with verified `/embeddings` endpoints (plus optional custom `dimensions`). Click **Update reference data** after saving or changing embedding models; unchanged folders are reused and stale jobs never silently replay paid requests.

Opening the panel with AI enabled, recommending again, fetching models, testing connections, analyzing or building data contacts your configured provider and may incur cloud charges. Confirm the destination before saving.

## Data, backup and updates

Each user has their own Chrome bookmarks, extension database, local usage stats and encrypted API keys. There is no shared project backend. When AI is enabled, bounded page and folder information goes directly to the configured provider (or local Ollama); cloud retention and billing rules apply. Exclude sensitive sites or folders under **Privacy & Exclusions**, or leave AI off.

Under **Index, Usage & Backup**, you can inspect 7/30-day local request/token totals (broken down by capability and model) and export/import a credential-free JSON backup (folder descriptions, pinned folders, exclusions, theme/language preferences and non-sensitive model routing — **strictly no API keys**).

For an update, overwrite the program files in the **same installed extension folder**, click **Reload** on its existing Chrome extension card, and refresh webpages. Do not uninstall to update. The source repository and installation package never contain someone else's bookmarks or keys.

Privacy notices are included in both English (`PRIVACY.en.md`) and Chinese (`PRIVACY.md`), alongside `SECURITY.md`, `LICENSE`, and `THIRD_PARTY_NOTICES.md`. Do not submit real keys, private bookmark exports or browser profiles in issue reports.
