Defuddle 0.19.13 (https://github.com/kepano/defuddle), MIT (see LICENSE).
Unmodified copy of dist/index.js (the core browser bundle, no dependencies) from the npm package defuddle, saved as defuddle.js.
Used by ai/page-reading.js (pickArticle) for Reader mode (features/page-tools.js) and for the page text read_urls hands to the AI.
It runs in the page's isolated world and is always called with useAsync: false, so it never fetches anything.
Mozilla Readability (../readability) is the fallback.
