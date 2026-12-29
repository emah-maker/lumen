# Third-party notices

Lumen is licensed under the GNU General Public License v3.0 or later (see `LICENSE`). It ships with,
or downloads at runtime, the third-party software and data below. Each keeps its own license; the
full license texts are in the linked projects and, for npm packages, in each package's folder under
`resources/app/node_modules/` in the installed app.

## Runtime

| Component | License | Source |
|---|---|---|
| Electron for Content Security (castlabs build of Electron, with Widevine support) | MIT (Electron); Chromium's licenses are in `LICENSES.chromium.html` next to the app | https://github.com/castlabs/electron-releases |
| Widevine CDM | Proprietary (Google). Not bundled: Chromium's component updater downloads it on first use, under Google's terms | https://www.widevine.com |

## npm packages shipped in the app

| Package | License | Source |
|---|---|---|
| electron-chrome-extensions | MIT | https://github.com/samuelmaddock/electron-browser-shell |
| electron-chrome-web-store | MIT | https://github.com/samuelmaddock/electron-browser-shell |
| @ghostery/adblocker, adblocker-electron, adblocker-electron-preload, adblocker-content, adblocker-extended-selectors, url-parser | MPL-2.0 | https://github.com/ghostery/adblocker |
| @remusao/guess-url-type, small, smaz, smaz-compress, smaz-decompress, trie | MPL-2.0 | https://github.com/remusao/mono |
| @duckduckgo/autoconsent (the browser bundle `dist/autoconsent.playwright.js` and `rules/compact-rules.json`, read from `node_modules` at run time and not modified; features/autoconsent.js refuses cookie pop-ups; MPL-2.0 is compatible with GPL-3.0-or-later) | MPL-2.0 | https://github.com/duckduckgo/autoconsent |
| @anthropic-ai/sdk | MIT | https://github.com/anthropics/anthropic-sdk-typescript |
| openai | Apache-2.0 | https://github.com/openai/openai-node |
| tldts-experimental (includes data from the Public Suffix List, MPL-2.0) | MIT | https://github.com/remusao/tldts |
| postal-mime (reads saved emails, .eml, in features/eml.js, loaded on first use) | MIT-0 | https://github.com/postalsys/postal-mime |
| qrcode-generator (makes the QR codes in features/qr.js, loaded on first use; MIT is compatible with GPL-3.0-or-later) | MIT | https://github.com/kazuhikoarase/qrcode-generator |
| koffi and its prebuilt @koromix/koffi-win32-x64 (the FFI that calls Windows' webauthn.dll for passkeys, features/webauthn-windows.js; Windows builds only, loaded on first use) | MIT | https://github.com/Koromix/koffi |
| pdf.js (pdfjs-dist 6.4.299: `pdf.min.mjs`, `pdf.worker.min.mjs`, the viewer component, CMaps, standard fonts and WebAssembly decoders, copied unmodified into `src/vendor/pdfjs/` with their licenses; Lumen's PDF viewer) | Apache-2.0 | https://github.com/mozilla/pdf.js |
| @mozilla/readability 0.6.0 (Readability.js and Readability-readerable.js, copied unmodified into `vendor/readability/` with its license) | Apache-2.0 | https://github.com/mozilla/readability |
| defuddle 0.19.13 (`dist/index.js`, copied unmodified into `vendor/defuddle/` as `defuddle.js` with its license; Reader mode and page reading, with Readability as the fallback) | MIT | https://github.com/kepano/defuddle |
| Bergamot translator 0.6.0 (`vendor/bergamot/`: the WebAssembly engine behind Firefox Translations and its loader, copied unmodified with its license; runs on-device translation. MPL-2.0 is compatible with GPL-3.0-or-later) | MPL-2.0 | https://github.com/mozilla/bergamot-translator, https://github.com/mozilla/translations |
| @citation-js/core 0.9.0, @citation-js/plugin-csl 0.9.0 (and their @citation-js/date and @citation-js/name; format the Research board's extra citation styles in `ai/citations-csl.js`, loaded on first use) | MIT | https://github.com/citation-js/citation-js |
| citeproc 2.5.0 (citeproc-js, the CSL processor inside plugin-csl; dual-licensed CPAL-1.0 or AGPL-3.0: Lumen uses it under the AGPL-3.0 option, which GPL-3.0 allows combining with; not modified) | CPAL-1.0 OR AGPL-3.0 | https://github.com/Juris-M/citeproc-js |
| sherpa-onnx Node addon 1.12.40 (`sherpa-onnx-<platform>` packages from registry.npmjs.org; runs the natural read-aloud voice; downloaded on request, not bundled), with onnxruntime (MIT) and espeak-ng (GPL-3.0, which is compatible with GPL-3.0-or-later) inside it | Apache-2.0 (sherpa-onnx) | https://github.com/k2-fsa/sherpa-onnx |
| Other transitive dependencies | MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, Unlicense | run `npx license-checker --production` for the full list |

MPL-2.0 source for the packages above is available at the linked repositories; Lumen does not modify them. The Ghostery ad blocker packages (`@ghostery/*`, `@remusao/*`) are packed into one file, `src/vendor/ghostery-electron.bundle.js`, by `scripts/build/bundle-main-deps.js`, with only their comments removed; the file names its sources and its MPL-2.0 license, and the unmodified source is at the links above.

## Data

| Data | License | Source |
|---|---|---|
| Ad and tracker filter lists (the Ghostery prebuilt "full" engine: EasyList, EasyPrivacy, uBlock Origin filters, Peter Lowe's list and others). Downloaded at runtime and cached in the user's profile, not bundled | Per list: EasyList and EasyPrivacy are dual GPL-3.0 / CC BY-SA 3.0; uBlock Origin filters are GPL-3.0; other lists carry their own terms | https://github.com/ghostery/adblocker, https://easylist.to, https://github.com/uBlockOrigin/uAssets |
| On-device translation language packs (Mozilla's Firefox Translations models). Downloaded at runtime from Mozilla's Remote Settings on request and kept in the user's profile, not bundled. The models are published under MPL-2.0; the corpora they were trained on carry their own terms, listed by Mozilla's training project | MPL-2.0 | https://github.com/mozilla/translations, https://github.com/mozilla/firefox-translations-models |
| Kokoro-82M v1.0 multi-lang text-to-speech model (fp32, from the sherpa-onnx release assets). Downloaded at runtime on request and kept in `text-to-speech/` in your profile | Apache-2.0 | https://huggingface.co/hexgrad/Kokoro-82M |
| potion-base-4M static word embeddings (a Model2Vec model by Minish, distilled from BAAI's bge-base-en-v1.5, also MIT). Downloaded at runtime once Memory is on and kept in `memory-search/` in your profile, not bundled; read by Lumen's own code (`src/ai/static-embed.js`) | MIT | https://huggingface.co/minishlab/potion-base-4M, https://github.com/MinishLab/model2vec |
| Citation Style Language styles (`src/vendor/csl/`: Harvard (Cite Them Right), Vancouver (Elsevier), Nature, American Chemical Society, American Medical Association and Chicago notes-bibliography, copied unmodified from the CSL style repository with their author and license headers; formatted by citation-js for the Research board) | CC BY-SA 3.0 (Creative Commons Attribution-ShareAlike 3.0; each style's authors are named in its file's `<info>`). The styles are data Lumen reads, not code it is built from | https://github.com/citation-style-language/styles |
| Top-level domain list in `tlds.js` | Published by IANA | https://data.iana.org/TLD/tlds-alpha-by-domain.txt |
