// The settings page (lumen://settings): preferences stored in settings.json and the browser
// behaviour behind them. main.js calls in through small hooks marked "[settings]".
//
// The page itself is renderer/settings.html in an ordinary tab, but that tab alone gets
// settings-preload.js. It can't navigate anywhere else, open windows, or be driven by the AI
// agent, and every IPC call below checks that it came from that tab's settings document.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { registrableDomain } = require('../browser/tab-groups');
const { related } = require('../features/site-activity');
const { cleanList: cleanWidgets, cleanSizes } = require('../features/widgets');
const { requestedHints, withHints, languageLast } = require('../browser/chrome-identity');
const { createSiteZoom } = require('../features/site-zoom');
const siteData = require('../features/site-data');
const { t } = require('../features/i18n');
const permissionMode = require('../features/permission-mode'); // [bypass permissions]
const TC = require('../features/theme-colors'); // [look] accent colours: the choices and the shades each gives in light and dark
const RS = () => require('./reset-scope'); // what Reset settings puts back (the row text and the confirmation read it too); loaded on use: the start-up module budget
const BG = require('../features/backgrounds'); // [look] the new-tab backgrounds and effects, Shuffle daily

const SETTINGS_URL = pathToFileURL(path.join(__dirname, '..', 'renderer', 'settings.html')).href;
const HTTPS_ONLY_URL = pathToFileURL(path.join(__dirname, '..', 'renderer', 'https-only.html')).href;
const SETTINGS_PRELOAD = path.join(__dirname, '..', 'preload', 'settings-preload.js');
// The sidebar's categories (renderer/settings.js CATEGORIES), and every id lumen://settings/<id> also opens: the old
// section ids and natural names (renderer/settings.js ALIASES, each mapped to a category) and every sub-page id.
// test/units/settings-links-units.js reads renderer/settings.js and fails when this list and the page disagree.
const SECTIONS = ['general', 'appearance', 'accessibility', 'ai', 'apps', 'home', 'tabs', 'privacy', 'downloads', 'updates', 'advanced'];
const SECTION_ALIASES = ['you-and-ai', 'providers', 'hands-off', 'memory', 'voice-input', 'ask-before-acting', 'antigravity', 'cli-setup', 'ai-keys', 'default-browser', 'startup', 'languages', 'visual-effects', 'reset', 'about', 'permissions', 'proxy', 'performance', 'diagnostics', 'language', 'cookies', 'security', 'theme', 'newtab', 'new-tab', 'engine', 'extensions', 'search', 'files', 'focus', 'keys', 'update', 'connectors'];
const SECTION_SUBPAGES = ['languages', 'sync', 'focus', 'ai-answers', 'ai-keys-page', 'ai-setup', 'ai-providers', 'ai-memory', 'ai-approvals', 'ai-tabs', 'ai-helpers', 'ai-chat', 'ai-computer', 'ai-privacy', 'ai-agents', 'routines', 'skills', 'macros', 'usage', 'mcp-servers', 'home-background', 'home-effect', 'widgets', 'tabs-groups', 'tabs-sleep', 'privacy-clear', 'privacy-tracking', 'privacy-adblock', 'privacy-passwords', 'privacy-safe', 'site-permissions', 'site-data', 'extensions-page', 'downloads-recent', 'about-lumen', 'system', 'adv-network', 'automation', 'adv-diagnostics', 'task-manager', 'internals', 'connect-agents', 'external-apps', 'telegram', 'clock-greeting', 'passwords'];
const SECTION_LINKS = [...new Set([...SECTIONS, ...SECTION_ALIASES, ...SECTION_SUBPAGES])];
const UPDATES_URL = 'https://github.com/emah-maker/lumen/releases';

const isSettingsUrl = (url) => typeof url === 'string' && (url === SETTINGS_URL || url.startsWith(`${SETTINGS_URL}#`));
// (a service's page in Apps and connections, app-<id>, is made from the connector registry, so any id there is a link)
const urlFor = (section) => (SECTION_LINKS.includes(section) || /^app-[a-z0-9-]{1,40}$/.test(section) ? `${SETTINGS_URL}#${section}` : SETTINGS_URL);
const displayUrl = (url) => {
  const section = url.split('#')[1] || '';
  return `lumen://settings${section ? `/${section}` : ''}`;
};
// lumen://settings[/section] (chrome://settings works too) -> the section, or null.
function parseSettingsInput(text) {
  const m = /^(?:lumen|chrome):\/\/settings\/?([a-z0-9-]*)\/?$/i.exec(String(text || '').trim());
  return m ? { section: m[1].toLowerCase() } : null;
}

// Every preference the page owns, with its default. Stored flat in settings.json, next to the
// existing keys (searchEngine, adblock, adblockAllow, …).
const DEFAULTS = {
  theme: 'system', // nativeTheme.themeSource: also what websites see as prefers-color-scheme
  accentColor: TC.DEFAULT_ACCENT, // [look] a preset from ACCENTS ('threshold' until one is picked), 'wallpaper', or '#rrggbb'
  newTabBackground: 'plain', // [look] plain | aurora | dusk | ocean | forest | sunset | graphite | image
  newTabShuffle: false, // [look] Shuffle daily: a new gradient background each day (Settings → Appearance → New tab page)
  newTabWidgetGlass: 'solid', // [look] the widget cards' background: solid | frosted (see-through, blurred) | clear (as transparent as it stays readable)
  newTabEffect: 'none', // [look] an animated layer over the background: none | particles | stars | bubbles | snow
  newTabEffectColor: 'auto', // [look] auto (white, or the text color on Plain) | accent | rainbow | #rrggbb
  newTabEffectAmount: 'normal', // [look] few | normal | many
  newTabEffectSpeed: 'normal', // [look] slow | normal | fast
  newTabEffectSize: 'normal', // [look] small | normal | large
  newTabEffectInteract: true, // [look] the pointer pulls, lights up or pushes the particles
  newTabImage: 0, // [look] when the wallpaper file (newtab-wallpaper.jpg in the profile) was last set; 0: none
  newTabClock: true, // [look] the big clock above the greeting
  newTabClockSize: 'm', // [look] the clock's size: s | m | l | xl (Edit layout on the page resizes it too)
  newTabClockStyle: 'classic', // [look] the clock's look (features/clock-styles.js): classic | rounded | thin | serif | mono | bold
  newTabClockHours: 'auto', // [look] auto (as the system language writes it) | 12 | 24
  newTabClockSeconds: false, // [look] show seconds, small, after the minutes
  newTabClockDate: true, // [look] the date under (or, in Thin, over) the clock
  newTabClockCard: 'none', // [look] behind the clock and date: none | soft | glass
  newTabClockShadow: false, // [look] a stronger shadow under the clock and greeting over a background or picture
  newTabGreetingFont: 'classic', // [look] the greeting's face: classic | match (the clock's) | rounded | serif | thin | mono | hand
  newTabSearchWidth: 640, // [look] the centred column / search bar width in px, 480-960
  newTabName: '', // [look] "Good evening, <name>"
  newTabHeader: true, // [look] the date and greeting (a system card, features/widget-system.js)
  newTabFavorites: true,
  newTabFrequent: true,
  newTabPrivacy: true,
  newTabHiddenTiles: { favorites: [], frequent: [] }, // [newtab tiles] tiles the user removed from the new-tab page: favorite URLs, and frequently-visited hosts (the page's own Remove / Undo / Restore all); internal
  newTabWidgetsPacked: false, // [widgets] Keep widgets packed: cards slide up into gaps (off: a card stays in the cell it was put in)
  homeWidgetSizes: {}, // [widgets] the last size used per kind of widget (the default for a new one); internal
  weatherPlaces: [], // [widgets] places saved from weather widgets (features/weather-view.js); internal
  weatherHere: null, // [widgets] the last "My location" answer { name, lat, lon, at }, kept an hour; internal
  weatherLocation: 'unset', // [widgets] may Lumen ask an IP service which city this is? unset | granted | denied
  homeWidgets: [], // [widgets] [{ id, type, title, ...config }], in order (features/widgets.js); changed through prefs:widget-*
  forceDarkWebsites: false, // Chromium's auto dark mode (restart)
  defaultZoom: 1,
  fontSize: 16,
  showBookmarkButton: true,
  bookmarksBar: 'newtab', // [bookmarks bar] newtab (on the new-tab page only, as in Chrome) | always | never; Ctrl+Shift+B switches always and newtab
  showAiOffButton: true, // the shield in the address bar that keeps the AI from acting on a tab
  extensionsToolbar: 'pinned', // [extensions] pinned (only the extensions I pin; the others are in the puzzle button's menu) | all | none (no extension buttons: they still run)
  extensionsDevMode: false, // [extensions] Developer mode: Settings → Extensions shows Load unpacked and each unpacked extension's Reload (browser/extension-manage.js)
  extensionPins: { order: [], seen: [], migrated: false }, // [extensions] the pinned extensions' ids, left to right, and every id that has had its first choice (renderer/ext-pins-core.js); changed through prefs:extension-pin and ext:pins-*
  compactTabs: false,
  tabLayout: 'top', // [tabs] top | side: the tabs across the top of the window or in a list down its left side (renderer/side-tabs.js)
  sideTabsWidth: 240, // [tabs] the side list's width in px (160 to 420); dragging its edge saves it
  sideTabsCollapsed: false, // [tabs] the side list shows icons only (it opens out while the pointer is over it)
  startup: 'restore', // restore | newtab | pages
  startupPages: [],
  searchKeywords: [], // [bangs] the user's own address-bar keywords: [{ name, keyword, url with %s }] (browser/bangs.js)
  bangUsage: {}, // [bangs] how often each bang was used, local only: ranks the bangs offered while typing "!y"
  blockThirdPartyCookies: false,
  sendDoNotTrack: false,
  sendGpc: true, // Sec-GPC: 1, and navigator.globalPrivacyControl (preload/activity-preload.js)
  hideTabActivity: false, // [hide activity] pages always read as the visible, focused tab; off by default: chat apps would think you are watching (notifications, read receipts) and tab checks misfire (preload/activity-preload.js)
  hideWindowSize: true, // [hide activity] the screen reads as the window's size: split screen or a small window doesn't show
  stripTrackingParams: true, // utm_*, fbclid, gclid… are taken off the addresses pages open at (features/tracking-params.js)
  fingerprintProtection: true, // canvas, WebGL and audio readouts vary per site; the battery reads as a desktop's (preload/activity-preload.js)
  webrtcIpProtection: false, // off by default (Chromium already hides local IPs behind mDNS, and on it can stop some peer connections from opening): WebRTC uses only the default route's public address: no local or VPN-bypassing IPs (settings-backend.js attachTab)
  blockTrackingPings: true, // hyperlink-auditing pings (<a ping>) and navigator.sendBeacon reports are not sent (features/adblock.js)
  httpsOnly: false,
  passkeys: true, // passkeys, Windows Hello and security keys through Windows' own WebAuthn (features/passkeys.js); off: pages get no passkey API
  safeBrowsing: false, // Google Safe Browsing warnings (features/safe-browsing.js); needs the user's API key
  focusSites: ['youtube.com', 'youtu.be', 'reddit.com', 'tiktok.com', 'instagram.com', 'x.com', 'twitter.com', 'facebook.com', 'twitch.tv', 'netflix.com'], // [focus] the sites blocked while focus mode is on (features/focus.js; test/units/focus-units.js keeps this the same as its DEFAULT_SITES)
  focusSchedules: [], // [focus] recurring focus: { id, days, from, to, on } (features/focus.js)
  adblock: true,
  adblockAllow: [],
  warmConnections: true, // [warm connections] a link's site (hovered ~65 ms) and the address bar's top suggestion are connected to before the click: DNS, TCP, TLS only (features/warm-connections.js)
  adblockCname: true, // [cname] the built-in blocker also checks the real host behind a first-party subdomain that is a CNAME for a tracker (features/cname-uncloak.js)
  linkPeek: true, // [link peek] Shift+click, "Peek" in the link menu, links in AI replies and the reading list open in a card over the tab (features/link-peek.js); off: tabs, as before
  signInEmailCodes: true, // [email codes] after the AI's sign_in, Lumen enters the code (or opens the link) a site emails, from the mailbox connected in Apps and connections (Gmail or Email (IMAP)); nothing happens with none (features/email-codes.js)
  cookieConsent: true, // [cookie pop-ups] refuse optional cookies on a site's consent pop-up for the person (features/autoconsent.js); a site in adblockAllow is left alone
  adBlocker: 'lumen',// [uBlock mode] lumen (the built-in blocker) | ublock (uBlock Origin Lite) | ublock-origin (uBlock Origin): the user's own extension (features/ublock-mode.js)
  permissionDefaults: {}, // permission -> 'ask' | 'block'
  downloadDir: '',
  projectsDir: '', // [projects] the folder new projects' folders are made in; empty: <Documents>Lumen Projects (main.js projectsParent)
  askWhereToSave: false,
  pdfViewer: 'lumen', // lumen | chrome: which viewer a PDF opens in (features/pdf-viewer.js)
  readerPrefs: { font: 'serif', size: 2, width: 'medium', theme: 'app', voice: '', rate: 1 }, // [reader] Reader mode's Aa popover and Listen (features/reader-prefs.js)
  spellcheck: true,
  spellcheckLanguages: [],
  languages: [], // Accept-Language, most preferred first; empty = Chromium's default
  reduceMotion: false,
  minimumFontSize: 0,
  focusRings: false,
  linkHintsKey: false, // [link hints] F (outside a field) shows a label on every link and button (features/link-hints.js); Ctrl+Shift+. and the command bar always do
  screenReaderSupport: 'auto', // [a11y mode] auto | on | off: how much accessibility another program may switch on (features/a11y-mode.js)
  hardwareAcceleration: true, // restart
  tabSleep: true, // free memory from long-unused background tabs (main.js sweepSleep); false = off, whatever the mode
  tabSleepMode: 'both', // [tabs] off | idle (after tabSleepMinutes) | memory (only when memory is low) | both (features/tab-sleep.js)
  tabSleepMinutes: 20, // [tabs] idle time before a tab sleeps (1 to 10080)
  tabSleepHow: 'unload', // [tabs] unload (close the page, reload on return) | freeze (keep it paused in memory)
  tabSleepFreePercent: 10, // [tabs] memory is low when under this % of the computer's memory is free
  tabSleepLumenGb: 0, // [tabs] ...or when Lumen itself uses more than this many GB (0: not checked)
  tabSleepMaxAwake: 0, // [tabs] most background tabs kept awake; the least recently used sleep (0: no limit)
  tabSleepKeepPinned: true, // [tabs] pinned tabs never sleep
  tabSleepKeepRecent: 3, // [tabs] the most recently used background tabs stay awake whatever the idle timer says (0: none; features/tab-sleep.js)
  tabSleepNever: [], // [tabs] sites whose tabs never sleep
  tabSleepFreezeFirstMinutes: 10, // [tabs] an idle tab that would unload is frozen first for this many minutes (instant to wake); 0: unload at once
  tabSleepPressure: 'medium', // [tabs] off | low | medium | aggressive: how soon unused tabs unload when memory is low (features/tab-sleep.js PRESSURE_LEVELS)
  tabSleepKeepAudio: true, // [tabs] tabs playing sound or video never unload
  tabSleepKeepForms: true, // [tabs] tabs with typed, unsent text (or a page that asks "Leave site?") never unload
  tabSleepKeepTransfers: true, // [tabs] tabs with a download coming in (or a chosen upload) never unload
  tabSleepKeepGroups: false, // [tabs] tabs in a tab group never unload
  tabSleepSoon: [], // [tabs] sites whose tabs unload sooner (their own timer, tabSleepSoonMinutes); patterns, * allowed
  tabSleepSoonMinutes: 5, // [tabs] ...after this many minutes unused
  tabSleepDim: true, // [tabs] an unloaded tab shows a dimmed icon in the strip
  tabSleepShowFreed: true, // [tabs] an unloaded tab's hover card says about how much memory it freed
  tabSleepOnReturn: 'reload', // [tabs] reload | placeholder: switching to an unloaded tab loads it at once, or shows a page with a Reload button
  tabReadyRecent: 3, // [tabs] keep this many of the latest background tabs' renderers out of the OS background state (efficiency mode), so a switch to them draws at once; the tab under the pointer always is (0: only that; features/tab-ready.js)
  tabPreload: 1, // [tabs] after startup, wake this many likely next tabs in the background (0 off; features/tab-wake.js)
  performanceMode: 'auto', // auto | on | off: lighter running on a slow PC (features/performance.js)
  graphicsMode: 'auto', // [look] auto (Light on an integrated GPU) | full | light: no backdrop blur, cheaper effects (settings-backend.js [igpu])
  proxy: { mode: 'system', rules: '', pacUrl: '', bypass: '' },
  secureDns: 'auto', // [secure DNS] auto | off | cloudflare | google | quad9 | custom: the DNS-over-HTTPS server for site addresses (browser/secure-dns.js)
  secureDnsCustom: '', // [secure DNS] the server address when secureDns is custom (a DoH URI template, https)
  keepRunningInBackground: true, // macOS: keep running with no windows
  organizeOnlyMixed: true, // [tabs] automatic organize only when the loose tabs are a mix of topics
  organizeDelaySeconds: 5, // [tabs] seconds after the tabs change before loose tabs are organized (features/organize-learn.js ORGANIZE_DELAYS)
  maxSteps: 0, // [ai] most steps the sidebar AI takes per task; 0: unlimited (agent.js stepLimit, loop-guard.js STEP_CHOICES)
  aiSubagents: 'auto', // [ai] off | auto | on: the sidebar AI may hand independent read-only jobs to helpers working side by side (the delegate tool; ai/subagents.js). Auto offers the tool only for a request with several independent parts (ai/helpers-auto.js); an older true / false is on / off. The sidebar's Helpers row and Settings → AI are this one setting
  aiCursor: true, // [agent cursors] Settings → AI → "Show the AI's cursor": the AI's arrow on the page where it clicks, types and scrolls (agent.js pointAt)
  actingHelpers: true, // [ai] (on by default since 0.5.103) Settings → AI → "Let helpers act in tabs": the sidebar AI may hand up to 3 browser jobs to helpers that click and type side by side, each in a background tab (parallel_tasks; ai/acting-helpers.js). API engines only
  aiSubagentModel: 'auto', // [ai] auto: helpers use a cheaper model of the chat's provider (subagents.js helperModel); same: the chat's own model
  maxChatRuns: 0, // [ai] sidebar chats that may work at once (one per tab); 0 = no limit; past a limit they wait their turn (features/tab-chats.js)
  autoModel: true, // [ai] Claude Code with no model picked: choose haiku (everyday) / sonnet (code, multi-step) / opus (hard) per message (features/model-route.js)
  usageSaver: false, // [usage saver] every chat is summarized at about 100k tokens, so each message of a long one costs less; off: at each AI's own, later point (ai/agent.js longChats)
  autoCompact: true, // [ai] an API chat near what one request can carry is summarized (/compact) instead of losing its oldest turns (features/chat-compact.js)
  autoExclude: [], // [ai] providers / models the picker's Auto never chooses: ids like 'openai', 'claudecode' or 'claude-opus-5' (ai/auto-model.js, docs/auto-model.md)
  imageGen: 'auto', // [ai] pictures the AI is asked to make: auto (a connected provider that makes pictures, the chat's own first; an Antigravity chat's are agy's) | off | one provider to ask first, then the others: grokbuild, xai, gemini, openai, openrouter, antigravity (ai/image-router.js)
  keysOff: [], // [key switches] API keys switched off in Settings → AI → API keys: kept saved, never used (main.js providerKey). Provider ids: anthropic, openai, xai, gemini, openrouter
  usageBars: true, // [ai] the small usage bars in the model pickers and the AI status card (renderer/usage-bars.js)
  recordSwitchTimings: false, // [diagnostics] time each tab switch on this computer, for Settings > Advanced > Export timings (features/switch-timing.js); no URLs or sites
  aiGapLog: true, // [ai] keep a private local list of what the AI still couldn't do after its second try (ai/capability-gaps.js; Settings → AI: Show what the AI couldn't do)
  autoFallback: true, // [ai] a model out of usage or unreachable: the same turn goes on another connected model, and back when it recovers (ai/fallback.js)
  aiSignedInSites: [], // [ai] hosts the sidebar's AI may always read with the user's signed-in session: [{ host, added }] (features/signed-in-sites.js); added only from its approval card
  aiSharedFiles: [], // [ai] local files the user let the sidebar's AI see with "Allow always for this file": their file:// addresses (features/shared-files.js); added only from its card
  claudeCodeSidebar: true, // [ai] Claude Code is offered in the sidebar's model menu once found (features/ai-agents.js modelOptions); off hides it without uninstalling
  grokSidebar: false, // [ai] Grok Build is offered in the model menu (set by "Use your own Grok Build" and by connecting it; Settings → AI → AI providers)
  antigravitySidebar: false, // [ai] Antigravity is offered in the model menu (set by "Use in the sidebar"; Settings → AI → AI providers)
  aiEffort: {}, // [ai] reasoning effort per AI: { claudecode: 'high', openai: 'low', … }; no entry = the AI's own default (ai/effort.js)
  pinchZoom: true, // [zoom] a trackpad pinch magnifies the page in place, as in Chrome (settings-backend.js pinchZoom); Ctrl/Cmd +/- still change page zoom
  featureCardNever: false, // [offers] "Don't show again" on the New in Lumen card (features/feature-offers.js); Lumen records it itself
  connectorAlways: [], // [connectors] "<app>:<action>" of actions that only add something (a task, an event, a draft) the user chose Always allow for; added from the card, removed in Settings → Apps and connections (features/connectors/always.js)
  featureOffersSeen: [], // [offers] features that ship off and were already offered after an update (features/feature-offers.js); Lumen records it itself
  telegramChannel: false, // [telegram] Settings → AI → Let agents use Lumen → Phone (Telegram): messages from the paired chat of the user's own bot run as background tasks, results go back to it (features/telegram.js); only while Lumen runs
  telegramFiles: true, // [phone files] photos and files sent to the bot are saved to Downloads/From phone, and links open as tabs (features/phone-inbox.js)
  telegramSignedIn: false, // [telegram] ...and those tasks use the user's sign-ins (a background task's "Use my sign-ins")
  automationsKeepTabs: false, // [automations] an item's tab stays open after it is done (features/automations-runtime.js)
  jobAddon: false, // [job add-on] the job features (the Job applications template and dashboard, Automations, the applications tool); decided once on update by decideJobAddon
  bypassBackground: false, // [ai] with Bypass permissions on, background tasks and routines bypass too: their approval cards (new sites, buy / send / submit steps) are answered Allow (features/background-runner.js)
  aiDesktopControl: false, // [ai] the AI may operate other programs on this computer, each one only after the user allows it (src/desktop/; Windows only for now); security prompts, password managers, banking apps and password fields stay out of reach
  aiFilesInApps: 'auto', // [ai] app: the AI opens a file in the app that owns it (Word, Excel, PowerPoint...) and reads and edits it there; auto: it chooses; file: it reads and edits the file's own data and does not open apps (agent.js filesInApps, src/word/)
  aiWordControl: true, // [ai] the AI may work with Microsoft Word documents directly (src/word/): Word's own automation on Windows, .docx files without Word; every edit and save still asks first, and nothing starts until the AI first uses it
  aiDesktopTerminals: false, // [ai] ...and may also use terminals (cmd, PowerShell, Windows Terminal), which can run anything; off by default even with the switch above on
  aiWordAlways: [], // [word] saved documents the AI changes (kind 'edit') or reads (kind 'read') without asking: [{ key, name, added, kind }] (src/word/always.js clean); added only from the cards (Always)
  aiDesktopApps: [], // [ai] programs the AI may always use: [{ app, name, added }] (src/desktop/policy.js clean); added only from its approval card (Always)
  routineWebhooks: false, // [routines] routine web links: a listener on 127.0.0.1 that starts a routine on POST /routines/<id>/run with its key (features/routine-webhooks.js)
  routineWebhookPort: 47821, // [routines] the port it listens on (1024-65535)
  aiDeviceAccess: false, // [ai] the AI may use files on this computer: upload_file paths, list_files, clipboard (features/device-access.js); credentials folders and Lumen's own profile stay out of reach
  filesRemember: true, // [files] Settings > Downloads and files > Files > Remember files I open: local files opened in Lumen go on the new-tab page's Files list and the Ctrl+Shift+F picker (features/files.js); off: pins only
  claudeCodeFullAccess: false, // [ai] Claude Code in the sidebar runs as in a terminal: its own tools (shell, files), the user's MCP servers and slash commands, no prompts (ai/claude-code.js ARGS_FULL)
  ccUserSettings: false, // [ai] Claude Code chats also load the user's own ~/.claude setup (CLAUDE.md, rules, memory, hooks, settings); off: --setting-sources project (ai/claude-code.js buildArgs)
  grokBuildFullAccess: false, // [ai] Grok Build in the sidebar runs with --always-approve and its own tools (shell, files), no Lumen tool allow-list (ai/grok-build.js ARGS_FULL)
  codexSidebar: true, // [ai] the Codex CLI is offered in the sidebar's model menu once found (ai/codex.js; Settings → AI)
  codexFullAccess: false, // [ai] Codex in the sidebar runs with --sandbox danger-full-access and its own shell, patch and web tools on (ai/codex.js FULL_ON)
  antigravityFullAccess: false, // [ai] Antigravity in the sidebar runs with --dangerously-skip-permissions and no sandbox (ai/antigravity.js FULL_FLAGS)
  grokTerminal: true, // [ai] Grok Build in the sidebar may ask to run terminal commands (approval card each time); off: every call is denied without asking (automation/mcp-http.js terminalDecision)
  grokWarmup: true, // [ai] prepare Grok Build in the background after startup (features/grok-warmup.js); acts only while Grok Build is connected or picked
  grokKeepConnected: false, // [ai] each Grok Build chat keeps its own `grok agent stdio` process between messages (features/grok-warm.js)
  codexKeepConnected: true, // [ai] each Codex chat keeps its own `codex app-server` process between messages (features/codex-warm.js); ~80 MB each while it waits
  grokKeepIdleMinutes: 15, // [ai] an idle kept Grok Build process ends after this many minutes; 0: only when its chat goes
  researchTabs: true, // [ai] web_search / read_urls also open what they look at in background tabs, grouped "AI: <query>" (features/research-tabs.js)
  groupAiTabs: true, // [ai] tabs the AI opens join one folded "AI tabs" group in their window (main.js joinAiGroup); research tabs keep their own "AI: <query>" groups
  hideAiTabs: false, // [ai] the sidebar's toggle: tabs the AI opened are left out of the tab strip (still open, still the AI's to use; the tab in front stays shown)
  agentsNoAsk: true, // [mcp] INVERTED in Settings (switch "Ask before agents act in their own window" is on when this is false): true = an outside agent in its own Lumen window acts without approval cards (features/ai-agents.js agentsNoAsk, agent.js autoAllows)
  askBeforeActing: true, // [ai] false: "Auto-allow actions", the sidebar's AI skips the per-site cards (features/permission-mode.js; the bolt menu, main.js autoApprove)
  bypassPermissions: false, // [ai] "Bypass permissions": every approval card is answered allow, with a step saying so (agent.js askApproval; features/permission-mode.js)
  aiPreferFractions: false, // [ai] Settings → AI → Prefer fractions: the AI writes exact fractions (as stacked LaTeX), not decimals, in math answers (agent.js FRACTIONS_STYLE; renderer/markdown.js stacks a plain 3/4)
  aiInstructionsOn: true, // [ai] Settings → AI → Instructions and memory: the two notes below go into the system prompt (ai/custom-instructions.js)
  aiInstructionsAbout: '', // [ai] "What should Lumen know about you"
  aiInstructionsStyle: '', // [ai] "How should Lumen respond"
  planModeDefault: false, // [ai] [plan mode] new sidebar chats start with the composer's Plan chip on (ai/plan-mode.js, renderer/plan-mode.js)
  skillsAutoUse: true, // [skills] skills marked "AI can use this on its own" are listed in the system prompt and loaded with use_skill (features/skills.js)
  skillsFromClaudeCode: false, // [skills] also list ~/.claude/skills/*/SKILL.md, read-only (features/skill-md.js)
  skillsSuggest: false, // [skills] offer "Save how I did this as a skill?" after a long run and "Update the skill?" after corrections; never saves by itself
  autoSaveSkills: true, // [auto-saved] Settings → Skills: a task that worked on a site is saved as a skill for it, and as a switched-off routine once it worked on two days (features/learned-skills.js; encrypted)
  aiMemory: false, // [ai] Settings → AI → Instructions and memory: the sidebar AI keeps short notes between chats and gets them in its system prompt (ai/memory.js); never in temporary chats
  aiMemoryChatSearch: true, // [ai] ...and, while Memory is on, may search the titles and text of your saved chats (the memory tool's search_chats)
  sitePlaybooks: true, // [site playbooks] Settings → AI → Instructions and memory: after a task works on a site, the steps that worked are saved for that site (encrypted) and the AI can look them up there (features/site-playbooks.js)
  aiSchedule: true, // [schedule] Settings → AI → Instructions and memory → Schedule: the AI keeps the classes, deadlines and reminders you tell it (ai/schedule.js), reminds you, and /assistant opens one ongoing chat for it
  aiHandsOff: false, // [ai] INVERTED in Settings (switch "Let the AI act on my pages" is on when this is false): true = hands-off mode: the AI reads the user's tabs but only clicks, types and navigates in tabs it opened itself (features/ai-manners.js)
  autoNewChat: true, // [ai] a typed message with nothing in common with the open chat moves to a new chat by itself, with "Keep in last chat" (renderer/chat-topic.js, chat-core.js askOnNewTopic); off: every message stays in the open chat
  sidebarNewChat: true, // [ai] the AI button (and Ctrl+J) opens the sidebar on a new empty chat (an empty open chat is reused); off: it reopens the chat it had (renderer/sidebar-open.js)
  replySuggestions: true, // [reply suggestions] chips under a finished reply: Yes / No for a yes/no question, and follow-ups from the chat's own provider's cheaper model (renderer/reply-suggest.js, ai/reply-suggest.js)
  chatAutocomplete: true, // [autocomplete] the chat box shows a guess at the rest of the message being typed; Tab takes it (renderer/chat-autocomplete.js, ai/autocomplete.js)
  chatAutoDeleteDays: 0, // [auto-delete chats] a saved chat in no project, not pinned and unused this many days is deleted (features/chat-auto-delete.js; main.js autoDeleteSweep); 0: never
  oneChatPerTab: false, // [chat per tab] off: a tab with no chat of its own keeps showing the chat you are in; on: it starts empty (features/tab-chats.js followPlan)
  aiStayOnMyTab: false, // [ai] INVERTED in Settings (switch "Bring tabs the AI opened to the front" is on when this is false): true = the AI never brings a tab to the front (open_tab / switch_tab show:true is ignored): the user's tab stays in view (main.js stayOnUsersTab)
  closeAiTabs: 'always', // [ai] close the tabs the AI opened when it finishes: off | ask | always (features/ai-manners.js). Always by default: a tab the user needs stays (the one in front, typed text, sound, keep:true)
  aiTabsTidy: true, // [ai tab tidy] Lumen tidies the AI's tabs itself (features/ai-tab-tidy.js): a finished run's leftovers close, the tabs its answer links to are kept, sleep, then close after aiTabsGrace; about 8 per chat
  aiTabsGrace: '1h', // [ai tab tidy] how long a kept AI tab no one uses stays open: 15m | 1h | 4h
  keepViewedAiTabs: true, // [ai] a tab the AI opened stays open after it finishes if the user clicked it in the tab strip to look at it (main.js 'tab:switch'); off: it closes like any other
  dictationProvider: 'auto', // [dictation] who turns the chat box's voice input into text: auto (OpenAI, then Gemini, then on this device: the keyed ones first, each falling back to the next) | local (on this device, ai/local-stt.js, no key) | openai | gemini | off (ai/dictation.js)
  dictationAutoSend: false, // [dictation] on: the transcript is sent at once; off: it goes into the box to read over first
  readAloudVoices: 'auto', // [read aloud] the voice for a reply's Read aloud and Reader's Listen: auto (a natural on-device voice where the computer can run it, asked once) | natural (download and use it) | system (the computer's own voices) (ai/local-tts.js, features/read-aloud.js)
  translateOffer: true, // offer to translate pages in another language (features/translate.js); never automatic
  translateTarget: '', // '' = Lumen's language
  translateNever: [], // sites where the offer stays away
  translateConsent: [], // providers the user allowed to receive page text
  translateEngine: 'local', // 'local' (on this device, Mozilla's Bergamot) | 'ai' (the connected AI first)
  translateLocalAuto: false, // download an on-device language pack without asking first
  autoDownloadUpdates: true, // Windows setup installs: fetch new versions in the background (features/updates.js)
  showWhatsNew: true, // the release notes come up once after Lumen updates (features/whats-new.js)
  lastSeenVersion: '', // the newest Lumen version run in this profile ('' until the first run records it); internal
};
const RESTART_KEYS = ['hardwareAcceleration', 'forceDarkWebsites'];
const PERMISSIONS = { geolocation: 'Location', media: 'Camera and microphone', notifications: 'Notifications', 'clipboard-read': 'Clipboard' };
const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const FONT_SIZES = [9, 12, 16, 20, 24];
// Site storage cleared along with cookies (Clear browsing data).
const SITE_STORAGES = ['filesystem', 'indexdb', 'localstorage', 'shadercache', 'websql', 'serviceworkers', 'cachestorage'];
// [look] Accent colors (features/theme-colors.js): Apple's system colors and a few more, each with its light- and dark-mode shade,
// fitted so text, buttons and focus rings pass their contrast rules; 'wallpaper' takes the colour from the new-tab background.
const ACCENTS = TC.ACCENTS;
const NEW_TAB_BACKGROUNDS = BG.IDS;
const NEW_TAB_EFFECTS = BG.EFFECT_IDS;
const EFFECT_LEVELS = { newTabEffectAmount: ['few', 'normal', 'many'], newTabEffectSpeed: ['slow', 'normal', 'fast'], newTabEffectSize: ['small', 'normal', 'large'] };
const HEX = /^#[0-9a-f]{6}$/i;
const accentOf = (value, wallpaperHex) => TC.accentOf(value, wallpaperHex); // { light, dark }: the fitted colours ("wallpaper": from wallpaperHex)
const RANGES = { hour: 3600e3, day: 86400e3, week: 7 * 86400e3, month: 28 * 86400e3, all: Infinity };

const translate = require('../features/translate');
const WS = require('../features/widget-system'); // the clock's steps and the search bar's width range
const slackView = () => require('../features/slack-view'); // [widgets] the prefilled "create app" link (loaded with the first Slack setup step)
const CS = require('../features/clock-styles'); // [look] the clock's styles and the greeting's fonts
const TS = require('../features/tab-sleep'); // [tabs] the sleep settings' choices
const KEY_PROVIDERS = ['anthropic', 'openai', 'xai', 'gemini', 'openrouter']; // [key switches] the API keys Settings lists (keysOff)
const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
// [extensions] The saved pins, checked here without loading renderer/ext-pins-core.js (which holds the rules and loads when a pin changes).
const EXT_ID = /^[a-p]{32}$/;
const extIds = (list) => [...new Set((Array.isArray(list) ? list : []).filter((id) => typeof id === 'string' && EXT_ID.test(id)))].slice(0, 200);
const cleanPins = (v) => {
  if (!v || typeof v !== 'object') return null;
  const order = extIds(v.order);
  return { order, seen: [...new Set([...extIds(v.seen), ...order])].slice(-200), migrated: v.migrated === true };
};
const webUrl = (u) => /^https?:\/\/[^\s]+$/i.test(String(u || '').trim());
const langTag = (l) => /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(String(l));
// The saved version every start checks, with whats-new.js's rule (cleanVersion; a unit test holds them equal), so that module loads only
// when there are notes to show, not at startup (perf-budget's module count).
const cleanVersion = (v) => (typeof v === 'string' && /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.test(v.trim()) && v.trim().length <= 40 ? v.trim() : null);

// Coerce a value for `key` to something valid, or throw.
// [newtab tiles] { favorites: [url], frequent: [host] }: bounded, deduped, strings only (the page sends these back as the user removes tiles).
function cleanHiddenTiles(value) {
  if (!value || typeof value !== 'object') return null;
  const list = (v, ok, fix = (x) => x) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x.length <= 2048 && ok(x)).map(fix))].slice(0, 500) : []);
  return { favorites: list(value.favorites, (u) => /^https?:[/][/]/i.test(u)), frequent: list(value.frequent, (h) => /^[a-z0-9.-]{1,253}$/i.test(h), (h) => h.toLowerCase()) };
}
function validate(key, value) {
  switch (key) {
    case 'theme': return pick(value, ['system', 'light', 'dark'], null);
    case 'accentColor': return TC.isAccentValue(String(value).toLowerCase()) ? String(value).toLowerCase() : null;
    case 'newTabBackground': return pick(value, NEW_TAB_BACKGROUNDS, null);
    case 'newTabEffect': return pick(value, NEW_TAB_EFFECTS, null);
    case 'newTabWidgetGlass': return pick(value, ['solid', 'frosted', 'clear'], null);
    case 'newTabEffectColor': return ['auto', 'accent', 'rainbow'].includes(value) || HEX.test(String(value)) ? String(value).toLowerCase() : null;
    case 'newTabEffectAmount': case 'newTabEffectSpeed': case 'newTabEffectSize': return pick(value, EFFECT_LEVELS[key], null);
    case 'newTabClockSize': return WS.cleanClockSize(value);
    case 'newTabClockStyle': return CS.cleanStyle(value);
    case 'newTabClockHours': return CS.cleanHours(value);
    case 'newTabClockCard': return CS.cleanCard(value);
    case 'newTabGreetingFont': return CS.cleanGreetingFont(value);
    case 'newTabSearchWidth': return WS.cleanSearchWidth(value);
    case 'newTabName': return String(value ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40);
    case 'newTabImage': return Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
    case 'defaultZoom': return pick(Number(value), ZOOMS, null);
    case 'fontSize': return pick(Number(value), FONT_SIZES, null);
    case 'minimumFontSize': return pick(Number(value), [0, 6, 9, 12, 16, 20, 24], null);
    case 'screenReaderSupport': return pick(value, require('../features/a11y-mode').MODES, null);
    case 'maxSteps': return pick(Number(value), [0, ...require('../ai/loop-guard').STEP_CHOICES], null); // (0: unlimited)
    case 'routineWebhookPort': return require('../features/routines').cleanWebhookPort(value); // (routines.js, not the listener's module)
    case 'aiSubagents': return value === true ? 'on' : value === false ? 'off' : pick(value, ['auto', 'on', 'off'], null); // (true / false: saved before Auto existed)
    case 'aiSubagentModel': return pick(value, ['auto', 'same'], null);
    case 'aiFilesInApps': return pick(value, ['app', 'auto', 'file'], null);
    case 'maxChatRuns': return pick(Number(value), [0, 1, 2, 3, 4, 6, 8], null);
    case 'chatAutoDeleteDays': return require('../features/chat-auto-delete').cleanDays(value);
    case 'grokKeepIdleMinutes': return pick(Number(value), [5, 15, 30, 60, 0], null);
    case 'aiEffort': return require('../ai/effort').cleanAll(value);
    case 'aiInstructionsAbout': case 'aiInstructionsStyle': return typeof value === 'string' ? require('../ai/custom-instructions').clean(value) : null;
    case 'closeAiTabs': return pick(value, ['off', 'ask', 'always'], null);
    case 'aiTabsGrace': return pick(value, ['15m', '1h', '4h'], null);
    case 'dictationProvider': return pick(value, require('../ai/dictation').SETTINGS, null);
    case 'readAloudVoices': return pick(value, ['auto', 'natural', 'system'], null);
    case 'imageGen': return pick(value, require('../ai/image-router').SETTINGS, null);
    case 'keysOff': return Array.isArray(value) ? [...new Set(value.map(String).filter((v) => KEY_PROVIDERS.includes(v)))] : null;
    case 'autoExclude': return Array.isArray(value) ? [...new Set(value.map((v) => String(v).trim()).filter((v) => /^[\w.:/@+-]{1,100}$/.test(v)))].slice(0, 60) : null;
    case 'organizeDelaySeconds': return pick(Number(value), [2, 5, 10, 30, 60], null);
    case 'startup': return pick(value, ['restore', 'newtab', 'pages'], null);
    case 'tabLayout': return pick(value, ['top', 'side'], null);
    case 'bookmarksBar': return pick(value, ['newtab', 'always', 'never'], null);
    case 'extensionsToolbar': return pick(value, ['pinned', 'all', 'none'], null);
    case 'extensionPins': return cleanPins(value);
    case 'sideTabsWidth': return Number.isFinite(Number(value)) ? Math.min(420, Math.max(160, Math.round(Number(value)))) : null;
    case 'tabSleepMode': return pick(value, TS.MODES, null);
    case 'tabSleepHow': return pick(value, TS.HOWS, null);
    case 'tabSleepMinutes': return TS.cleanAfter(value); // 0: Never
    case 'tabSleepPressure': return pick(value, TS.PRESSURES, null);
    case 'tabSleepOnReturn': return pick(value, TS.ON_RETURN, null);
    case 'tabSleepSoonMinutes': return pick(Number(value), TS.SOON_MINUTE_CHOICES, null);
    case 'tabSleepSoon': return TS.cleanHosts(value);
    case 'tabSleepFreePercent': return pick(Number(value), TS.FREE_PERCENT_CHOICES, null);
    case 'tabSleepLumenGb': return pick(Number(value), TS.LUMEN_GB_CHOICES, null);
    case 'tabSleepMaxAwake': return TS.cleanMaxAwake(value);
    case 'tabSleepKeepRecent': return pick(Number(value), TS.KEEP_RECENT_CHOICES, null);
    case 'tabSleepNever': return TS.cleanHosts(value);
    case 'tabSleepFreezeFirstMinutes': return pick(Number(value), require('../features/tab-wake').FREEZE_FIRST_CHOICES, null);
    case 'tabReadyRecent': return pick(Number(value), require('../features/tab-ready').RECENT_CHOICES, null);
    case 'tabPreload': return pick(Number(value), require('../features/tab-wake').PRELOAD_CHOICES, null);
    case 'performanceMode': return pick(value, ['auto', 'on', 'off'], null);
    case 'graphicsMode': return pick(value, ['auto', 'full', 'light'], null);
    case 'pdfViewer': return pick(value, ['lumen', 'chrome'], null);
    case 'readerPrefs': return value && typeof value === 'object' ? require('../features/reader-prefs').clean(value) : null;
    case 'searchKeywords': return require('../browser/bangs').cleanKeywords(value);
    case 'bangUsage': return require('../browser/bangs').cleanUsage(value);
    case 'startupPages':
      return Array.isArray(value) ? value.map((u) => String(u).trim()).filter(webUrl).slice(0, 20) : null;
    case 'aiSharedFiles': return require('../features/shared-files').clean(value);
    case 'aiDesktopApps': return require('../desktop/policy').clean(value);
    case 'aiWordAlways': return require('../word/always').clean(value);
    case 'aiSignedInSites': return require('../features/signed-in-sites').clean(value); // no sensitive hosts, valid hosts only
    case 'translateNever': return translate.cleanHosts(value);
    case 'translateConsent': return translate.cleanConsent(value);
    case 'translateEngine': return translate.cleanEngine(value);
    case 'translateLocalAuto': return typeof value === 'boolean' ? value : null;
    case 'translateTarget': return value === '' || translate.LANG_CODES.includes(value) ? value : null;
    case 'focusSites': return require('../features/focus').cleanSites(value); // [focus]
    case 'focusSchedules': return require('../features/focus').cleanSchedules(value);
    case 'adBlocker': return pick(value, ['lumen', 'ublock', 'ublock-origin'], null); // (features/ublock-mode.js MODES, not loaded at start-up; ublock-origin-units checks they match)
    case 'adblockAllow':
      return Array.isArray(value) ? [...new Set(value.map((h) => String(h).trim().toLowerCase().replace(/^www\./, '')).filter((h) => /^[a-z0-9.-]+$/.test(h)))] : null;
    case 'permissionDefaults':
      if (!value || typeof value !== 'object') return null;
      return Object.fromEntries(Object.keys(PERMISSIONS).filter((p) => value[p]).map((p) => [p, pick(value[p], ['ask', 'block'], 'ask')]));
    case 'projectsDir':
    case 'downloadDir': {
      const dir = String(value || '');
      return dir === '' || (path.isAbsolute(dir) && fs.existsSync(dir)) ? dir : null;
    }
    case 'spellcheckLanguages':
    case 'languages':
      return Array.isArray(value) ? [...new Set(value.map(String).filter(langTag))].slice(0, 12) : null;
    case 'homeWidgets': return cleanWidgets(value);
    case 'homeWidgetSizes': return cleanSizes(value);
    case 'newTabHiddenTiles': return cleanHiddenTiles(value);
    case 'weatherLocation': return pick(value, ['unset', 'granted', 'denied'], null);
    case 'lastSeenVersion': return value === '' ? '' : cleanVersion(value);
    case 'connectorAlways': return require('../features/connectors/always').cleanList(value);
    case 'featureOffersSeen': return Array.isArray(value) ? value.filter((k) => typeof k === 'string').slice(0, 200) : null;
    case 'secureDns': return require('../browser/secure-dns').cleanChoice(value);
    case 'secureDnsCustom': return value === '' ? '' : require('../browser/secure-dns').cleanTemplate(value) || null;
    case 'proxy': {
      if (!value || typeof value !== 'object') return null;
      const mode = pick(value.mode, ['system', 'direct', 'fixed_servers', 'pac_script', 'auto_detect'], null);
      if (!mode) return null;
      return { mode, rules: String(value.rules || '').trim().slice(0, 500), pacUrl: String(value.pacUrl || '').trim().slice(0, 500), bypass: String(value.bypass || '').trim().slice(0, 500) };
    }
    default:
      return typeof DEFAULTS[key] === 'boolean' && typeof value === 'boolean' ? value : null;
  }
}

// q-weighted Accept-Language: en-US,en;q=0.9,fr;q=0.8
const acceptLanguage = (langs) => require('../browser/chrome-identity').acceptLanguageHeader(langs);
const languageList = (langs) => require('../browser/chrome-identity').languageList(langs); // (the one list navigator.languages uses too)

const isLocalHost = (host) => host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host) || host === '[::1]'
  || /^(10|192\.168)\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || !host.includes('.');

// [chat per tab] "No limit" (0) replaced 3 as the default for maxChatRuns. A profile that still holds the old default
// moves to the new one, once; a number chosen since (marked by MAX_CHAT_RUNS_MARK) or any other number is kept.
// Returns the settings to write, or null when nothing changes.
const MAX_CHAT_RUNS_MARK = 'maxChatRunsNoLimitDefault';
function migrateMaxChatRuns(settings) {
  if (!settings || settings[MAX_CHAT_RUNS_MARK] || settings.maxChatRuns === undefined) return null;
  return { ...settings, ...(Number(settings.maxChatRuns) === 3 ? { maxChatRuns: 0 } : {}), [MAX_CHAT_RUNS_MARK]: true };
}

// [job add-on] Settings → AI → Projects → Job applications (jobAddon). It ships off; a profile from before it was a setting gets it on
// when it already uses the job features (a Job applications project, or an automations file), once. A jobAddon already in the file
// (chosen in Settings) is kept. Returns the settings to write, or null when this was decided before.
const JOB_ADDON_MARK = 'jobAddonDecided';
function decideJobAddon(settings, { jobProject = false, automations = false } = {}) {
  if (!settings || settings[JOB_ADDON_MARK] === true) return null;
  const on = typeof settings.jobAddon === 'boolean' ? settings.jobAddon : Boolean(jobProject || automations);
  return { ...settings, jobAddon: on, [JOB_ADDON_MARK]: true };
}

// [dead setting] meetingHelper was written by the settings page's defaults but nothing read it (the meeting panel has no switch).
// Dropped from a settings file that still holds it, once; returns the settings to write, or null when nothing changes.
function dropMeetingHelper(settings) {
  if (!settings || !('meetingHelper' in settings)) return null;
  const { meetingHelper, ...rest } = settings;
  return rest;
}

// Settings read before the app is ready: GPU and Chromium feature switches only apply at launch.
function applyAtLaunch(app, settings) {
  const launched = { hardwareAcceleration: settings.hardwareAcceleration !== false, forceDarkWebsites: settings.forceDarkWebsites === true };
  // --lumen-safe-gpu (the "safe drawing mode" restart of features/gpu-health.js): software drawing for this run only; the setting is untouched.
  if (!launched.hardwareAcceleration || process.argv.includes('--lumen-safe-gpu')) app.disableHardwareAcceleration();
  // Chromium gives up on the GPU for the whole session after a few GPU process crashes in a short time (a driver reset, a GPU-mode switch): keep restarting it.
  else if (!process.env.LUMEN_TEST_KEEP_GPU_CRASH_LIMIT) app.commandLine.appendSwitch('disable-gpu-process-crash-limit'); // (the env: a test that shows what happens without it)
  // (forceDarkWebsites is applied per page, over DevTools: applyChromeIdentity in main.js)
  return launched;
}

// ---- [igpu] Graphics: Automatic / Full effects / Light (Settings → Advanced). "Light" is Lumen's integrated-GPU path: no backdrop blur
// (a solid, slightly more opaque tint instead), a cheaper particle effect (fewer particles, a smaller canvas, 24 fps) and no
// effect that repaints every frame while nothing happens. Automatic picks Light on an integrated GPU.
//
// Decided once, at start-up, from the GPU Chromium is really drawing with (app.getGPUInfo) and the setting. It never listens to
// power, battery or speed-limit events (Performance mode does, features/performance.js; it is not read here), so a power source that
// flips every few seconds cannot toggle it.
const GFX_MODES = ['auto', 'full', 'light'];
const GPU_INTEL = 0x8086;
const GPU_AMD = 0x1002;
const GPU_MICROSOFT = 0x1414; // "Microsoft Basic Render Driver": the software fallback, never a real choice

// Is this device an integrated GPU? Intel (except the discrete Arc A/B cards) and GPU_AMD's APU graphics ("Radeon(TM) Graphics", "Radeon 780M",
// "Vega 8"); not an RX, a Pro or an Instinct card.
function isIntegratedGpu(d) {
  const name = String(d.deviceString || d.name || '');
  const vendor = Number(d.vendorId ?? d.vendor);
  if (vendor === GPU_INTEL) return !/\bArc\b.*\b[AB]\d{3}\b/i.test(name) && !/\bData Center\b|\bMax\b/i.test(name);
  if (vendor === GPU_AMD) return /Radeon(?:\(TM\))?\s+(?:Graphics|\d{3}M\b)|Vega\s*\d+\s+Graphics/i.test(name) && !/\bRX\b|\bPro\b|\bInstinct\b/i.test(name);
  return false;
}

// devices: getGPUInfo's gpuDevice list. Returns { integrated, why, device }.
function classifyGpu(devices) {
  const real = (Array.isArray(devices) ? devices : []).filter((d) => Number(d.vendorId ?? d.vendor) !== GPU_MICROSOFT && (d.deviceString || d.name));
  if (!real.length) return { integrated: false, why: 'no GPU reported', device: null };
  const active = real.find((d) => d.active);
  const device = active || (real.length === 1 ? real[0] : null);
  if (!device) return { integrated: false, why: 'several GPUs, none reported as active', device: null };
  const name = device.deviceString || device.name;
  const other = real.find((d) => d !== device && !isIntegratedGpu(d)); // a discrete card that is not the one drawing (a hybrid laptop): the Settings hint names it
  const discrete = other ? (other.deviceString || other.name) : null;
  if (isIntegratedGpu(device)) return { integrated: true, why: 'the active GPU is integrated', device: name, discrete };
  if (real.length === 1) return { integrated: true, why: 'the only GPU', device: name, discrete: null }; // one GPU shared with the display: the same budget
  return { integrated: false, why: 'the active GPU is a discrete card', device: name };
}

const BATTERY_HOLD_MS = 10e3; // a change of power source must hold this long before the effects follow it

// deps: { app, readSettings, onChange?, setTimer?, clearTimer? }
function createGraphics(deps) {
  const { app, readSettings, onChange } = deps;
  let detected = { integrated: false, why: 'not checked yet', device: null };
  let last = null;
  let softSeen = deps.launchSoftware === true; // drawing is in software: hardware acceleration off at launch (the setting or --lumen-safe-gpu), or Chromium fell back / was started with --disable-gpu
  let lastSoft = null;
  let onBattery = false; // [battery] the laptop is unplugged (committed state; see watchPower)
  let batteryTimer = null;
  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;
  const mode = () => (GFX_MODES.includes(readSettings().graphicsMode) ? readSettings().graphicsMode : 'auto');
  // Software drawing: Automatic is Light, and the software level goes further (no backdrop blur anywhere, a still new-tab effect, the sidebar without a page snapshot,
  // short transitions). Full effects, chosen by hand, keeps every effect even here. See renderer/prefs.css .pref-gfx-soft, newtab.html body.gfx-soft.
  const software = () => softSeen && mode() !== 'full';
  const light = () => mode() === 'light' || (mode() === 'auto' && (detected.integrated || softSeen || onBattery)) || software();
  const info = () => ({ mode: mode(), light: light(), software: software(), integrated: detected.integrated, onBattery, device: detected.device, why: software() ? 'drawing is in software' : detected.why, drawing: softSeen, discrete: detected.discrete || null });
  const refresh = () => { const now = light(); const soft = software(); if (now !== last || soft !== lastSoft) { last = now; lastSoft = soft; onChange?.(info()); } };
  // Chromium's feature-status words (app.getGPUFeatureStatus): compositing or rasterization not on the GPU.
  const softStatus = (st) => Boolean(st) && (/disabled_software|disabled_off|unavailable/i.test(String(st.gpu_compositing ?? '')) || /disabled_software|unavailable/i.test(String(st.rasterization ?? '')));
  const markSoftware = (on = true) => { softSeen = on === true; refresh(); }; // (gpu-health.js calls this when drawing falls to software during the session)
  // Once, after the GPU process has reported.
  async function detect() {
    try { detected = classifyGpu((await app.getGPUInfo('complete')).gpuDevice); } catch { /* keep "not checked" */ }
    try { if (softStatus(app.getGPUFeatureStatus?.())) softSeen = true; } catch { /* keep what is known */ }
    refresh();
    return detected;
  }
  // [battery] Automatic also follows the power source: unplugged, Lumen's own pages drop the blur and the new-tab effect runs lighter, which saves the GPU's
  // power on any laptop (not only an integrated-GPU one). A source that flips every few seconds is read with a hold (BATTERY_HOLD_MS), so the pages are not
  // re-rendered on each flip. Full and Light, chosen by hand, are not touched.
  function setBattery(now) {
    clearTimer(batteryTimer); batteryTimer = null;
    if (now === onBattery) return;
    batteryTimer = setTimer(() => { batteryTimer = null; onBattery = now; refresh(); }, BATTERY_HOLD_MS);
    batteryTimer?.unref?.();
  }
  function watchPower(powerMonitor) {
    try {
      const pm = typeof powerMonitor === 'function' ? powerMonitor() : powerMonitor;
      if (!pm) return;
      try { if (pm.isOnBatteryPower?.() === true) { onBattery = true; refresh(); } } catch { /* unknown: not on battery */ }
      pm.on('on-battery', () => setBattery(true));
      pm.on('on-ac', () => setBattery(false));
    } catch { /* no power events here */ }
  }
  return { mode, light, software, info, refresh, detect, markSoftware, softStatus, watchPower, setDetected: (d) => { detected = d; refresh(); } };
}

const graphics = { MODES: GFX_MODES, classify: classifyGpu, isIntegrated: isIntegratedGpu, create: createGraphics };

function create(deps) {
  const { app, session, nativeTheme, dialog, shell, readSettings, writeSettings } = deps;
  const launched = applyAtLaunch(app, readSettings());
  { const moved = migrateMaxChatRuns(readSettings()); if (moved) writeSettings(moved); }
  { const moved = dropMeetingHelper(readSettings()); if (moved) writeSettings(moved); } // (writeSettings replaces the file, so the key is really gone)
  { const moved = TS.migrate(readSettings()); if (moved) writeSettings({ ...readSettings(), ...moved }); } // [tabs] the old single sleep choice -> master switch, time and memory level
  const userZoomed = new Set(); // hosts the user zoomed by hand: the default zoom leaves them alone
  const siteZoom = createSiteZoom({ readSettings, writeSettings }); // and their level, kept across restarts
  const upgraded = new Map(); // webContents id -> { from, to } while an HTTPS-only upgrade loads
  const httpAllowed = new Set(); // hosts the user chose to visit over http this session
  // Another in-memory session (a private window's, the research tabs') keeps its own of both: a site zoomed
  // or let through over http there is not remembered for normal tabs, and goes with that session.
  const ownSets = new WeakMap(); // session -> { userZoomed, httpAllowed }
  const setsOf = (wc) => {
    const ses = wc?.session;
    if (!ses || ses === session?.defaultSession || ses.isPersistent?.() !== false) return { userZoomed, httpAllowed };
    if (!ownSets.has(ses)) ownSets.set(ses, { userZoomed: new Set(), httpAllowed: new Set() });
    return ownSets.get(ses);
  };

  // Every setting checked, as the app uses them. Callers are many and frequent (the tab strip's state asks for the default zoom on
  // nearly every tab event; a tab's creation, a request's headers), and checking the home widgets alone re-lays-out the whole home
  // grid, so the result is worked out once per settings object (main's cache is replaced on every write) and handed out as a copy of
  // the top level; the values inside are shared, and read-only for every caller.
  let prefsMemo = null; // { ref, value }
  function prefs() {
    const ref = deps.peekSettings?.();
    if (ref && prefsMemo?.ref === ref) return { ...prefsMemo.value };
    const s = ref ? { ...ref } : readSettings();
    const out = {};
    for (const [key, fallback] of Object.entries(DEFAULTS)) {
      const valid = s[key] === undefined ? null : validate(key, s[key]);
      out[key] = valid === null ? structuredClone(fallback) : valid;
    }
    if (ref) prefsMemo = { ref, value: out };
    return ref ? { ...out } : out;
  }
  const ses = () => session.defaultSession;

  // ---- appearance ----
  const isGoogleSearch = (url) => /^https:\/\/(www\.)?google\.[a-z.]+\/(search|webhp)?/i.test(url);
  function applyTheme() {
    nativeTheme.themeSource = prefs().theme;
  }
  // Google renders its theme on the server from the Sec-CH-Prefers-Color-Scheme hint, so an open
  // results page only follows a theme change once it reloads.
  function reloadGoogleTabs() {
    for (const wc of deps.tabContents()) if (isGoogleSearch(wc.getURL())) wc.reload();
  }
  function applyDefaultZoom(wc) {
    let host;
    try { host = new URL(wc.getURL()).host; } catch { return; }
    if (!/^https?:/.test(wc.getURL()) || setsOf(wc).userZoomed.has(host)) return;
    const saved = siteZoom.levelFor(host); // zoomed by hand in an earlier run
    if (saved !== null) { setsOf(wc).userZoomed.add(host); wc.setZoomLevel(saved); return; }
    wc.setZoomFactor(prefs().defaultZoom);
  }
  function uiPrefs() {
    const p = prefs();
    return { compactTabs: p.compactTabs, tabLayout: p.tabLayout, sideTabsWidth: p.sideTabsWidth, sideTabsCollapsed: p.sideTabsCollapsed, showBookmarkButton: p.showBookmarkButton, bookmarksBar: p.bookmarksBar, showAiOffButton: p.showAiOffButton, extensionsToolbar: p.extensionsToolbar, extensionPins: p.extensionPins, reduceMotion: p.reduceMotion, focusRings: p.focusRings, lite: Boolean(deps.performance?.active()), lightGfx: Boolean(deps.graphics?.light()), softwareGfx: Boolean(deps.graphics?.software()), safeDrawing: process.argv.includes('--lumen-safe-gpu'), accent: accentOf(p.accentColor, wallpaperSeed(p)), handsOff: p.aiHandsOff === true, hideAiTabs: p.hideAiTabs === true, permissionMode: permissionMode.modeOf(p), helpers: p.aiSubagents, sidebarNewChat: p.sidebarNewChat !== false, autoNewChat: p.autoNewChat !== false, planModeDefault: p.planModeDefault === true, preferFractions: p.aiPreferFractions === true, sleepDim: p.tabSleepDim !== false, switchTiming: p.recordSwitchTimings === true };
  }

  // ---- [look] the new-tab page's design (newtab.js reads it from the page's hash) ----
  const wallpaperFile = () => path.join(app.getPath('userData'), 'newtab-wallpaper.jpg');
  // The wallpaper's dominant colours (widgets set to "Match screen" tint themselves with them): sampled once
  // per picture from a 32 px copy, in this process, and kept until the picture changes.
  // Also whether it is a light picture (imageToneFor): the page then keeps dark text and white glass over it.
  let imageColorsCache = { v: 0, colors: [], tone: 'dark' };
  function imageColorsFor(version) { return imageSample(version).colors; }
  function imageToneFor(version) { return imageSample(version).tone; }
  function imageSample(version) {
    if (imageColorsCache.v === version) return imageColorsCache;
    let colors = []; let tone = 'dark';
    try {
      const small = require('electron').nativeImage.createFromPath(wallpaperFile()).resize({ width: 32, height: 32, quality: 'good' });
      const bgra = small.toBitmap();
      const rgba = new Uint8ClampedArray(bgra.length);
      for (let i = 0; i + 3 < bgra.length; i += 4) { rgba[i] = bgra[i + 2]; rgba[i + 1] = bgra[i + 1]; rgba[i + 2] = bgra[i]; rgba[i + 3] = bgra[i + 3]; }
      const WC = require('../features/widget-colors');
      colors = WC.dominantColors(rgba, 3); tone = WC.pictureTone(rgba);
    } catch (err) { console.error('[lumen] could not sample the background picture:', err.message); }
    imageColorsCache = { v: version, colors, tone };
    return imageColorsCache;
  }
  // The background shown: Shuffle daily's pick for today, else the chosen one ("Your picture" with no picture left is Plain).
  function lookBackground(p) {
    if (p.newTabShuffle === true) return { background: BG.dailyPick(), image: null };
    const image = p.newTabBackground === 'image' && p.newTabImage && fs.existsSync(wallpaperFile())
      ? `${pathToFileURL(wallpaperFile()).href}?v=${p.newTabImage}` : null;
    return { background: image ? 'image' : p.newTabBackground === 'image' ? 'plain' : p.newTabBackground, image };
  }
  // "Match wallpaper": the picture's dominant colour, or the gradient's own.
  function wallpaperSeed(p) {
    if (p.accentColor !== TC.MATCH_WALLPAPER) return null;
    const { background, image } = lookBackground(p);
    return image ? imageColorsFor(p.newTabImage)[0] || null : BG.byId(background)?.seed || null;
  }
  function newTabLook() {
    const p = prefs();
    const { background, image } = lookBackground(p);
    return {
      background,
      image,
      // Reduce motion draws one still frame; Performance mode keeps the effect sparser and slower.
      effect: p.newTabEffect, still: Boolean(p.reduceMotion), lite: Boolean(deps.performance?.active()), lightGfx: Boolean(deps.graphics?.light()), softwareGfx: Boolean(deps.graphics?.software()),
      effectStyle: { color: p.newTabEffectColor, amount: p.newTabEffectAmount, speed: p.newTabEffectSpeed, size: p.newTabEffectSize, interact: p.newTabEffectInteract !== false },
      accent: accentOf(p.accentColor, wallpaperSeed(p)),
      clock: p.newTabClock, clockSize: p.newTabClockSize, searchWidth: p.newTabSearchWidth, name: p.newTabName,
      clockStyle: { style: p.newTabClockStyle, hours: p.newTabClockHours, seconds: p.newTabClockSeconds, date: p.newTabClockDate, card: p.newTabClockCard, shadow: p.newTabClockShadow, greeting: p.newTabGreetingFont },
      sections: { header: p.newTabHeader !== false, favorites: p.newTabFavorites, frequent: p.newTabFrequent, privacy: p.newTabPrivacy },
      widgetsPacked: p.newTabWidgetsPacked === true,
      widgetGlass: p.newTabWidgetGlass,
      imageColors: image ? imageColorsFor(p.newTabImage) : [],
      imageTone: image ? imageToneFor(p.newTabImage) : 'dark',
    };
  }
  // A picture from disk, made at most 2560 px wide and saved as JPEG in the profile, so the page
  // never depends on the original staying where it was.
  async function pickWallpaper() {
    const { canceled, filePaths } = await dialog.showOpenDialog(deps.win(), {
      title: 'Choose a background picture',
      properties: ['openFile'],
      filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp', 'heic', 'gif', 'bmp', 'tif', 'tiff'] }],
    });
    if (canceled || !filePaths[0]) return state();
    let image = require('electron').nativeImage.createFromPath(filePaths[0]);
    if (image.isEmpty()) throw new Error('That file isn’t a picture Lumen can read.');
    const { width } = image.getSize();
    if (width > 2560) image = image.resize({ width: 2560, quality: 'best' });
    fs.writeFileSync(wallpaperFile(), image.toJPEG(88));
    writeSettings({ ...readSettings(), newTabImage: Date.now(), newTabBackground: 'image' });
    deps.refreshNewTabs?.();
    wallpaperChanged();
    return state();
  }
  // With the accent set to Match wallpaper, a new picture is a new accent.
  function wallpaperChanged() {
    if (prefs().accentColor !== TC.MATCH_WALLPAPER) return;
    deps.refreshAccent?.();
    if (deps.broadcastUi) deps.broadcastUi('prefs:ui', uiPrefs()); else deps.ui()?.send('prefs:ui', uiPrefs());
  }
  // The picker's preview of "Your picture": a 360 px copy as a data: URL (Settings' page may not load files) and the colours sampled for the page.
  let previewCache = { v: 0, shot: null };
  function wallpaperPreview() {
    const v = prefs().newTabImage;
    if (!v || !fs.existsSync(wallpaperFile())) return null;
    if (previewCache.v !== v) {
      let shot = null;
      try {
        const small = require('electron').nativeImage.createFromPath(wallpaperFile()).resize({ width: 360, quality: 'good' });
        shot = { url: `data:image/jpeg;base64,${small.toJPEG(70).toString('base64')}`, colors: imageColorsFor(v), tone: imageToneFor(v) };
      } catch (err) { console.error('[lumen] could not make the picture preview:', err.message); }
      previewCache = { v, shot };
    }
    return previewCache.shot;
  }
  function removeWallpaper() {
    try { fs.rmSync(wallpaperFile(), { force: true }); } catch (err) { console.error('[lumen] could not remove the background picture:', err.message); }
    writeSettings({ ...readSettings(), newTabImage: 0, newTabBackground: prefs().newTabBackground === 'image' ? 'plain' : prefs().newTabBackground });
    deps.refreshNewTabs?.();
    wallpaperChanged();
    return state();
  }

  // ---- languages ----
  function applySpellcheck() {
    const p = prefs();
    ses().setSpellCheckerEnabled(p.spellcheck);
    if (process.platform === 'darwin') return; // macOS picks the language itself; the API is a no-op there
    const available = ses().availableSpellCheckerLanguages;
    const wanted = p.spellcheckLanguages.filter((l) => available.includes(l));
    try {
      if (wanted.length) ses().setSpellCheckerLanguages(wanted);
    } catch (err) {
      console.error('Spell check languages:', err.message);
    }
  }

  // ---- proxy ----
  function applyProxy() {
    const { mode, rules, pacUrl, bypass } = prefs().proxy;
    const config = { mode };
    if (mode === 'fixed_servers') Object.assign(config, { proxyRules: rules, proxyBypassRules: bypass });
    if (mode === 'pac_script') config.pacScript = pacUrl;
    return Promise.all([ses(), ...mirrored].map((target) => target.setProxy(config).catch((err) => console.error('Proxy:', err.message))));
  }
  // ---- secure DNS ---- (app-wide: every session, private windows too; browser/secure-dns.js)
  let secureDnsSet = false; // a provider or Off was applied this run, so going back to Automatic must undo it
  function applySecureDns() {
    if (prefs().secureDns === 'auto' && !secureDnsSet) return; // Chromium's default, untouched (and secure-dns.js not loaded at startup: test/e2e/perf-budget.js)
    const SD = require('../browser/secure-dns');
    const config = SD.resolverConfig(prefs().secureDns, prefs().secureDnsCustom);
    if (!config && !secureDnsSet) return; // Chromium's default, untouched
    try { app.configureHostResolver(config || SD.DEFAULT_CONFIG); secureDnsSet = Boolean(config); } catch (err) { console.error('Secure DNS:', err.message); }
  }
  // Other sessions that follow the profile's network settings (proxy, request headers): the research tabs'
  // isolated session must not go around a proxy the user set, or ignore Do Not Track / language.
  const mirrored = new Set();
  function mirrorSession(target) {
    if (mirrored.has(target)) return;
    mirrored.add(target);
    applyProxy();
    setupHeaders(target);
  }
  // A private window's session, as that window closes: proxy changes no longer go to it.
  function unmirrorSession(target) {
    mirrored.delete(target);
  }

  // ---- request headers: the one onBeforeSendHeaders listener (the ad blocker owns the others) ----
  function isThirdParty(details) {
    if (details.resourceType === 'mainFrame') return false;
    const top = details.webContents?.getURL() || details.referrer || '';
    if (!/^https?:/.test(top)) return false;
    return registrableDomain(top) !== registrableDomain(details.url);
  }
  const hintOrigins = new Set(); // origins whose responses asked for Sec-CH-Prefers-Color-Scheme
  const originOf = (url) => { try { return new URL(url).origin; } catch { return ''; } };
  const GOOGLE_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*google\.[a-z.]+$/i;
  const wantsColorHint = (origin) => hintOrigins.has(origin) || GOOGLE_ORIGIN.test(origin);
  // Called with every response's headers (from the ad blocker's onHeadersReceived wrapper in main.js).
  const uaHintOrigins = new Map(); // origin -> the user-agent hints (Sec-CH-UA-Arch…) its responses asked for
  function noteResponseHeaders(details) {
    for (const [name, values] of Object.entries(details.responseHeaders || {})) {
      if (!/^(accept-ch|critical-ch)$/i.test(name)) continue;
      const value = [].concat(values).join(',');
      const origin = originOf(details.url);
      if (value.toLowerCase().includes('sec-ch-prefers-color-scheme')) {
        hintOrigins.add(origin);
        if (hintOrigins.size > 1000) hintOrigins.delete(hintOrigins.values().next().value); // oldest first
      }
      // Electron keeps no client-hints store, so what Chrome would now send to this origin (Google asks for the
      // full version list, platform version, architecture…) is remembered here and added by setupHeaders.
      const asked = deps.chromeHighEntropy ? requestedHints(value) : [];
      if (asked.length) {
        uaHintOrigins.set(origin, [...new Set([...(uaHintOrigins.get(origin) || []), ...asked])]);
        if (uaHintOrigins.size > 1000) uaHintOrigins.delete(uaHintOrigins.keys().next().value);
      }
    }
  }
  // Chrome sends client hints only to secure origins: https, and http on localhost.
  function sendsClientHints(u) {
    return u.protocol === 'https:' || u.protocol === 'wss:' || (/^(http|ws):$/.test(u.protocol) && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname));
  }
  // Every request asks: the prefs are worked out again only when the settings change (a new cache object).
  let hot = null;
  const hotPrefs = () => {
    const ref = deps.peekSettings?.();
    if (!ref) return prefs();
    if (hot?.ref !== ref) hot = { ref, value: prefs() };
    return hot.value;
  };
  // Accept-Language is not a per-request job: Chrome sends the q-weighted list of the browser's languages (Electron's
  // default is the bare "en-US"), and Chromium builds that header itself from the session's list, so it is set once
  // here and again when Settings → General → Language changes. The list is the one navigator.languages uses (and is cut to the
  // 128 bytes that keep the header a CORS-safelisted one, chrome-identity.js); Chromium adds the same q-weights.
  function applyAcceptLanguage(target) {
    const p = prefs();
    const list = p.languages.length ? p.languages : deps.systemLanguages ? deps.systemLanguages() : null;
    if (!list) return;
    try { target.setUserAgent(target.getUserAgent(), languageList(list).join(',')); } catch (err) { console.error('Accept-Language:', err.message); }
  }
  // The one onBeforeSendHeaders listener of a session. It stays registered for every request because Chrome's own
  // Sec-CH-UA hints and the color-scheme hint are added here; the work per
  // request is a single parse of the address and nothing else unless a setting or a rule above applies.
  function setupHeaders(target = ses()) {
    applyAcceptLanguage(target);
    // [uBlock mode] a session where an extension blocks (features/ublock-mode.js) has no webRequest listener: Electron would turn its rules off.
    if (deps.stepsAside?.(target)) { target.webRequest.onBeforeSendHeaders(null); return; }
    target.webRequest.onBeforeSendHeaders((details, callback) => {
      const p = hotPrefs();
      let headers = details.requestHeaders;
      let u = null;
      try { u = new URL(details.url); } catch { /* not a URL: no hints, no origin */ }
      const origin = u ? u.origin : '';
      if (deps.chromeHintHeaders && u && sendsClientHints(u)) {
        // Every Sec-CH-UA* hint is ours (Chromium's own list names no "Google Chrome"), first in the list as in Chrome.
        const asked = deps.chromeHighEntropy && uaHintOrigins.get(origin);
        headers = withHints(headers, asked ? { ...deps.chromeHintHeaders, ...deps.chromeHighEntropy(asked) } : deps.chromeHintHeaders);
      }
      if (p.sendDoNotTrack) headers.DNT = '1';
      if (p.sendGpc) headers['Sec-GPC'] = '1';
      // Electron has no client-hints store, so Chromium never sends this hint itself; Google (which
      // renders its theme on the server) and sites that asked for it get it from here.
      if (wantsColorHint(origin)) headers['Sec-CH-Prefers-Color-Scheme'] = nativeTheme.shouldUseDarkColors ? '"dark"' : '"light"';
      if (p.blockThirdPartyCookies && isThirdParty(details)) {
        for (const name of Object.keys(headers)) if (name.toLowerCase() === 'cookie') delete headers[name];
      }
      callback({ requestHeaders: languageLast(headers) });
    });
  }

  // ---- site permissions ----
  function loadPermissions(decisions) {
    for (const [key, allowed] of Object.entries(readSettings().sitePermissions || {})) {
      if (typeof allowed === 'boolean') decisions.set(key, allowed);
    }
    if (require('../browser/site-permissions').migrate(decisions)) savePermissions(decisions); // one camera-and-microphone entry -> one each
  }
  function savePermissions(decisions) {
    writeSettings({ ...readSettings(), sitePermissions: Object.fromEntries(decisions) });
  }
  // The devices the user picked for sites (WebHID, WebUSB, Web Serial: features/device-chooser.js), a plain array.
  const loadDeviceGrants = () => (Array.isArray(readSettings().deviceGrants) ? readSettings().deviceGrants : []);
  function saveDeviceGrants(rows) {
    writeSettings({ ...readSettings(), deviceGrants: rows });
  }
  // (one default, "Camera and microphone", covers both devices)
  const permissionDefault = (permission) => prefs().permissionDefaults[permission === 'camera' || permission === 'microphone' ? 'media' : permission] || 'ask';

  // ---- HTTPS-only ----
  // The ad blocker owns onBeforeRequest, so upgrades happen at navigation start: the https address
  // loads in place of the http one.
  function upgrade(wc, url) {
    if (!prefs().httpsOnly) return false;
    let u;
    try { u = new URL(url); } catch { return false; }
    if (u.protocol !== 'http:' || isLocalHost(u.hostname) || setsOf(wc).httpAllowed.has(u.host)) return false;
    const current = wc.getURL();
    if (current.startsWith(HTTPS_ONLY_URL) && new URL(current).searchParams.get('url') === url) {
      setsOf(wc).httpAllowed.add(u.host); // "Continue to site" on the warning page
      return false;
    }
    // A site whose https address sends you back to http (by redirect or script) looped forever:
    // upgrade, bounce back, upgrade again. The second time round, or after 3 upgrades of one host
    // within 10 s, the warning page shows instead, with its "Continue to site" choice.
    const pending = upgraded.get(wc.id);
    const now = Date.now();
    const recent = (recentUpgrades.get(u.host) || []).filter((t) => now - t < 10000);
    if ((pending && new URL(pending.to).host === u.host) || recent.length >= 3) {
      upgraded.delete(wc.id);
      recentUpgrades.delete(u.host);
      setImmediate(() => { if (!wc.isDestroyed()) wc.loadURL(`${HTTPS_ONLY_URL}?${new URLSearchParams({ url })}`).catch(() => {}); });
      return true;
    }
    recentUpgrades.set(u.host, [...recent, now]);
    if (recentUpgrades.size > 200) recentUpgrades.delete(recentUpgrades.keys().next().value);
    u.protocol = 'https:';
    upgraded.set(wc.id, { from: url, to: u.href });
    // (Calling wc.stop() inside did-start-navigation crashes Electron; the new load replaces it.)
    setImmediate(() => { if (!wc.isDestroyed()) wc.loadURL(u.href).catch(() => {}); });
    return true;
  }
  const recentUpgrades = new Map(); // host -> times it was upgraded lately (the loop guard above)
  // Called from did-fail-load: true when the failure was an upgraded load (the warning shows instead).
  function onFailLoad(wc, failedUrl) {
    const pending = upgraded.get(wc.id);
    if (!pending || pending.to !== failedUrl) return false;
    upgraded.delete(wc.id);
    wc.loadURL(`${HTTPS_ONLY_URL}?${new URLSearchParams({ url: pending.from })}`).catch(() => {});
    return true;
  }

  // Every ordinary tab: default zoom, HTTPS-only.
  // WebRTC (video calls, and pages that use it only to learn your addresses): with the setting on, only the public
  // address of the default route is offered, so a page can't read your local network address or the real one behind
  // a VPN that doesn't take all traffic. Calls still connect (through the default route, or a relay).
  function webrtcPolicy(wc) {
    try { wc.setWebRTCIPHandlingPolicy(prefs().webrtcIpProtection ? 'default_public_interface_only' : 'default'); } catch (err) { console.error('WebRTC policy:', err.message); }
  }
  function attachTab(wc) {
    pinchZoom(wc);
    webrtcPolicy(wc);
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) upgrade(wc, details.url);
    });
    wc.on('will-redirect', (event, url, _inPlace, isMainFrame) => {
      if (isMainFrame && prefs().httpsOnly && /^http:/i.test(url) && upgrade(wc, url)) event.preventDefault();
    });
    wc.on('did-navigate', (_e, url) => {
      // The upgraded load committed (maybe after an https redirect elsewhere on the site): done.
      if (upgraded.has(wc.id) && /^https:/i.test(url)) upgraded.delete(wc.id);
      applyDefaultZoom(wc);
      pinchZoom(wc);
    });
    wc.once('destroyed', () => upgraded.delete(wc.id));
  }
  // A trackpad pinch (and a touch screen's) magnifies the page in place as in Chrome, without reflowing it; Electron turns this
  // visual zoom off by default. Set again after each navigation: a new renderer process starts with Electron's 1..1 limits.
  function pinchZoom(wc) {
    const max = prefs().pinchZoom === false ? 1 : 3;
    wc.setVisualZoomLevelLimits(1, max).catch(() => {}); // (a page going away mid-call)
  }
  // `level`: the zoom level the page is being set to, remembered for its host (features/site-zoom.js).
  function noteUserZoom(wc, level) {
    let host;
    try { host = new URL(wc.getURL()).host; } catch { return; }
    setsOf(wc).userZoomed.add(host);
    // (Never from a private window: its session isn't persistent, and nothing it does is kept on disk.)
    if (level !== undefined && /^https?:/.test(wc.getURL()) && wc.session?.isPersistent?.() !== false) siteZoom.set(host, level);
  }
  // "Actual size" means the default zoom from Settings for web pages (100% for Lumen's own pages),
  // and the site follows that default again from now on.
  function resetZoom(wc) {
    try { const host = new URL(wc.getURL()).host; setsOf(wc).userZoomed.delete(host); siteZoom.forget(host); } catch {}
    if (/^https?:/.test(wc.getURL())) wc.setZoomFactor(prefs().defaultZoom);
  }

  // The settings tab: nothing but the settings page may load in it.
  function guardSettingsTab(wc, leave) {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-frame-navigate', (event) => { if (!event.isMainFrame || !isSettingsUrl(event.url)) event.preventDefault(); });
    wc.on('will-navigate', (event) => { if (!isSettingsUrl(event.url)) event.preventDefault(); });
    wc.on('will-redirect', (event) => event.preventDefault());
    // Anything else that commits here (a browser-initiated load that got past the hooks) moves to a
    // normal tab and this one closes. The preload and the IPC checks ignore non-settings documents.
    // (did-start-navigation fires before will-frame-navigate is prevented, so it can't be used.)
    wc.on('did-navigate', (_e, url) => { if (!isSettingsUrl(url)) setImmediate(() => leave(url)); });
    wc.on('will-attach-webview', (event) => event.preventDefault());
  }

  function tabWebPreferences(privileged) {
    const p = prefs();
    return {
      defaultFontSize: p.fontSize,
      defaultMonospaceFontSize: Math.round(p.fontSize * 0.8125),
      ...(p.minimumFontSize ? { minimumFontSize: p.minimumFontSize } : {}),
      spellcheck: p.spellcheck,
      // Chromium gives a page the keyboard on every navigation by default, which pulled it out of the address bar while the
      // user typed. Lumen focuses the page itself where the user asked to go there (goFromAddress, openTab, Back...).
      focusOnNavigation: false,
      plugins: true, // Widevine CDM registers as a Pepper plugin; needed for DRM playback (castlabs ECS)
      disableBlinkFeatures: 'AutomationControlled', // navigator.webdriver stays false in every renderer, whatever the process-wide switch did (ai-agents.js prepareAutomation)
      ...(privileged ? { preload: SETTINGS_PRELOAD } : {}),
    };
  }

  // Spelling suggestions at the top of the context menu.
  function spellingItems(wc, params) {
    if (!params.misspelledWord) return [];
    const suggestions = params.dictionarySuggestions.slice(0, 5);
    return [
      ...(suggestions.length
        ? suggestions.map((word) => ({ label: word, click: () => wc.replaceMisspelling(word) }))
        : [{ label: t('spelling.none'), enabled: false }]),
      { label: t('spelling.addToDictionary'), click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord) },
      { type: 'separator' },
    ];
  }

  // ---- downloads ----
  const downloadDir = () => prefs().downloadDir || app.getPath('downloads');
  const askWhereToSave = () => prefs().askWhereToSave;

  // ---- startup ----
  function startupPlan() {
    const { startup, startupPages } = prefs();
    return { mode: startup === 'pages' && !startupPages.length ? 'newtab' : startup, pages: startupPages };
  }

  // Apply a changed preference to the running browser.
  function apply(key) {
    switch (key) {
      case 'theme': applyTheme(); reloadGoogleTabs(); break;
      case 'defaultZoom': for (const wc of deps.tabContents()) applyDefaultZoom(wc); break;
      case 'pinchZoom': for (const wc of deps.tabContents()) pinchZoom(wc); break;
      case 'spellcheck': case 'spellcheckLanguages': applySpellcheck(); break;
      case 'languages': for (const target of [ses(), ...mirrored]) applyAcceptLanguage(target); break;
      case 'proxy': return applyProxy();
      case 'secureDns': case 'secureDnsCustom': applySecureDns(); break;
      case 'routineWebhooks': case 'routineWebhookPort': return deps.onRoutineWebhooksChange?.(); // [routines] the web links' listener starts, stops or moves
      // The blocker reads these on every request, so the change applies to whatever loads next.
      // Open tabs are left alone: reloading every one of them lost whatever was typed in their forms.
      case 'adblock': case 'adblockAllow': case 'adblockCname': case 'cookieConsent': case 'warmConnections': break;
      case 'linkPeek': break; // [link peek] read at each click
      case 'jobAddon': deps.onJobAddonChange?.(); break; // [job add-on] the project lists, the AI's project tools and the automation schedules follow
      case 'safeBrowsing': deps.onSafeBrowsingChange?.(); break;
      case 'focusSites': case 'focusSchedules': deps.onFocusChange?.(); break; // [focus]
      case 'telegramChannel': deps.onTelegramChange?.(); break; // [telegram]
      case 'usageSaver': deps.onUsageSaverChange?.(); break; // [usage saver] the model menus' switch follows
      case 'keysOff': deps.onKeysOffChange?.(); break; // [key switches] the model list and the Claude client follow
      case 'performanceMode': deps.performance?.refresh(); break;
      case 'graphicsMode': deps.graphics?.refresh(); break; // (the pages follow through the onChange below, or the checks that already push for this key)
      case 'tabSleep': case 'tabSleepMode': case 'tabSleepMinutes': case 'tabSleepHow': case 'tabSleepFreePercent': case 'tabSleepLumenGb': case 'tabSleepMaxAwake': case 'tabSleepKeepPinned': case 'tabSleepKeepRecent': case 'tabSleepNever': case 'tabSleepFreezeFirstMinutes': case 'tabSleepPressure': case 'tabSleepKeepAudio': case 'tabSleepKeepForms': case 'tabSleepKeepTransfers': case 'tabSleepKeepGroups': case 'tabSleepSoon': case 'tabSleepSoonMinutes': case 'tabSleepOnReturn': deps.onTabSleepChange?.(key); break;
      case 'screenReaderSupport': deps.onScreenReaderChange?.(); break;
      case 'bookmarksBar': deps.onBookmarksBarChange?.(); break; // [bookmarks bar] every window lays out again (the new-tab page's room for it)
      case 'tabSleepDim': case 'tabSleepShowFreed': deps.onTabSleepChange?.(key); break; // (the strip and the hover card follow: main.js sends the tab list again)
      case 'tabPreload': deps.onTabPreloadChange?.(key); break;
      case 'tabReadyRecent': deps.onTabReadyChange?.(); break;
      case 'recordSwitchTimings': deps.onSwitchTimingChange?.(); break;
      case 'hideTabActivity': case 'hideWindowSize': case 'fingerprintProtection': case 'sendGpc': deps.onHideActivityChange?.(); break;
      case 'webrtcIpProtection': for (const wc of deps.tabContents()) webrtcPolicy(wc); break; // [hide activity] pages loaded from now on
      default: break;
    }
    const wallpaperAccent = prefs().accentColor === TC.MATCH_WALLPAPER && ['newTabBackground', 'newTabShuffle', 'newTabImage'].includes(key); // [look] "Match wallpaper": the accent follows the background
    if (key === 'accentColor' || wallpaperAccent) deps.refreshAccent?.(); // [look] Lumen's own pages take the new shades
    if (wallpaperAccent || ['compactTabs', 'tabLayout', 'sideTabsWidth', 'sideTabsCollapsed', 'showBookmarkButton', 'bookmarksBar', 'showAiOffButton', 'extensionsToolbar', 'extensionPins', 'reduceMotion', 'focusRings', 'accentColor', 'askBeforeActing', 'bypassPermissions', 'aiHandsOff', 'hideAiTabs'].includes(key) || key === 'aiSubagents' || key === 'tabSleepDim' || key === 'recordSwitchTimings' || key === 'sidebarNewChat' || key === 'autoNewChat' || key === 'planModeDefault' || key === 'aiPreferFractions' || key === 'graphicsMode') (deps.broadcastUi ? deps.broadcastUi('prefs:ui', uiPrefs()) : deps.ui()?.send('prefs:ui', uiPrefs()));
    if (key === 'accentColor' || key.startsWith('newTab') || key === 'homeWidgets' || key === 'reduceMotion' || key === 'performanceMode' || key === 'graphicsMode') deps.refreshNewTabs?.(); // [look] open new-tab pages follow at once
    return undefined;
  }

  async function set(key, value) {
    if (key === 'aiPermissionMode') { // [bypass permissions] Settings → AI's Ask / Auto-allow / Bypass choice: both settings change together
      const patch = permissionMode.patchOf(value);
      if (!patch) throw new Error(`Invalid value for ${key}`);
      writeSettings({ ...readSettings(), ...patch });
      await apply('bypassPermissions');
      return state();
    }
    if (key === 'adBlocker') { // [uBlock mode] installs or removes uBlock Origin Lite or uBlock Origin, and moves Lumen's own hooks (main.js setAdBlocker)
      const mode = validate(key, value);
      if (mode === null || !deps.setAdBlocker) throw new Error(`Invalid value for ${key}`);
      await deps.setAdBlocker(mode);
      return state();
    }
    if (process.env.CLAUDE_BROWSER_TEST && globalThis.__failPrefsSet === key) throw new Error('Test: the save failed'); // (a hidden e2e makes one save fail to see the page's error and the switch going back)
    if (!(key in DEFAULTS)) throw new Error(`Unknown setting: ${key}`);
    if ((key === 'focusSites' || key === 'focusSchedules') && deps.focusLocked?.()) throw new Error('Focus mode is on: its sites and schedules can be changed when it ends.'); // [focus] (editing the list is not a way out of a session)
    if (key === 'homeWidgets') throw new Error('Widgets are changed with prefs:widget-save'); // each one is looked up and checked first
    if (['homeWidgetSizes', 'weatherPlaces', 'weatherHere', 'weatherLocation'].includes(key)) throw new Error('That is changed through the widget calls'); // [widgets]
    if (key === 'extensionPins') throw new Error('Pins are changed with prefs:extension-pin'); // [extensions]
    if (key === 'lastSeenVersion') throw new Error('Lumen records the version itself'); // [what's new]
    if (key === 'featureCardNever') throw new Error('Lumen records the offers itself'); // [offers]
    if (key === 'connectorAlways') throw new Error('An action is always allowed from its approval card and removed in Settings → Apps and connections'); // [connectors]
    if (key === 'featureOffersSeen') throw new Error('Lumen records the offers itself'); // [offers]
    if (key === 'aiSharedFiles') throw new Error('Shared files are added from the AI\'s approval card and removed with settings:remove-shared-file'); // [screen context]
    if (key === 'aiWordAlways') throw new Error('A document is added from the AI’s edit card and removed with settings:remove-word-always'); // [word]
    if (key === 'aiDesktopApps') throw new Error('Apps are added from the AI\'s approval card and removed with settings:remove-desktop-app'); // [desktop apps]
    if (key === 'aiSignedInSites') throw new Error('Signed-in sites are added from the AI\'s approval card and removed with settings:remove-signed-in-site'); // [signed-in sites]
    const valid = validate(key, value);
    if (valid === null) throw new Error(`Invalid value for ${key}`);
    writeSettings({ ...readSettings(), [key]: valid, ...(key === 'maxChatRuns' ? { [MAX_CHAT_RUNS_MARK]: true } : {}), ...(key === 'jobAddon' ? { [JOB_ADDON_MARK]: true } : {}) }); // (a 3 chosen now is not the old default; [job add-on] a choice made here is never decided again)
    await apply(key);
    return state();
  }

  function state() {
    const p = prefs();
    return {
      prefs: { ...p, aiPermissionMode: permissionMode.modeOf(p) },
      performance: deps.performance?.info() ?? null, // Settings → Advanced notes why Performance mode is on
      graphics: deps.graphics?.info() ?? null, // ...and which GPU Graphics (Automatic) found
      passkeys: deps.passkeys?.info() ?? null, // Settings → Privacy and security says whether passkeys can work on this computer
      accent: accentOf(p.accentColor, wallpaperSeed(p)), // [look]
      resetAreas: RS().AREAS.map(({ id, label }) => ({ id, label })), // the Reset row's text and confirmation
      resetLocked: Boolean(deps.focusLocked?.()), // Reset is refused while Focus is on
      restartNeeded: RESTART_KEYS.filter((k) => p[k] !== launched[k]),
      platform: process.platform,
      zooms: ZOOMS,
      tabSleepChoices: { minutes: TS.MINUTE_CHOICES, freePercent: TS.FREE_PERCENT_CHOICES, lumenGb: TS.LUMEN_GB_CHOICES, maxAwake: TS.MAX_AWAKE_CHOICES, maxAwakeLimit: TS.MAX_AWAKE_LIMIT, soonMinutes: TS.SOON_MINUTE_CHOICES, keys: TS.KEYS, pressures: TS.PRESSURES, maxMinutes: TS.MAX_MINUTES, keepRecent: TS.KEEP_RECENT_CHOICES, freezeFirst: require('../features/tab-wake').FREEZE_FIRST_CHOICES, preload: require('../features/tab-wake').PRELOAD_CHOICES, readyRecent: require('../features/tab-ready').RECENT_CHOICES }, // [tabs] Settings → Tabs and browsing > Memory's pickers
      fontSizes: FONT_SIZES,
      clockStyles: CS.CLOCK_STYLES, greetingFonts: CS.GREETING_FONTS, clockPx: WS.CLOCK_PX, // [look] Settings → New tab page's pickers
      permissions: PERMISSIONS,
      defaultDownloadDir: app.getPath('downloads'),
      spellcheckAvailable: process.platform === 'darwin' ? [] : ses().availableSpellCheckerLanguages,
      spellcheckActive: process.platform === 'darwin' ? [] : ses().getSpellCheckerLanguages(),
      systemLocale: app.getLocale(),
      acceptLanguagePreview: p.languages.length ? acceptLanguage(p.languages) : '',
    };
  }

  // ---- clear browsing data ----
  async function clearData({ range = 'hour', history = false, cookies = false, cache = false, downloads = false } = {}) {
    const span = RANGES[range] ?? RANGES.hour;
    const since = span === Infinity ? 0 : Date.now() - span;
    const done = {};
    // Sites active in the range, read before history is cleared: the origins of pages visited, and
    // the domains that stored cookies (features/site-activity.js).
    const recent = span === Infinity ? null : recentSites(since);
    if (history) {
      const map = deps.history();
      let removed = 0;
      for (const [url, entry] of map) if ((entry.last || 0) >= since) { map.delete(url); removed++; }
      deps.saveHistory();
      deps.forgetPlaybooks?.({ since }); // [site playbooks] which sites the AI worked on is a trace of them too
      done.history = removed;
    }
    // [account tabs] Every account's session is cleared with the main one (deps.accountSessions).
    const all = [ses(), ...(deps.accountSessions?.() || [])];
    if (cookies && !recent) {
      for (const s of all) await s.clearStorageData({ storages: ['cookies', ...SITE_STORAGES] });
      deps.siteActivity?.clear();
      done.cookies = true;
    } else if (cookies) {
      // Cookies have no creation time and Electron clears site storage only for all time or per
      // origin, so a time range means: everything stored by the sites active in that range.
      const hosts = recent.hosts;
      let removed = 0;
      for (const s of all) {
        for (const c of await s.cookies.get({})) {
          const d = String(c.domain || '').replace(/^\./, '').toLowerCase();
          if (!hosts.some((h) => related(d, h))) continue;
          const url = `${c.secure ? 'https' : 'http'}://${d}${c.path || '/'}`;
          await s.cookies.remove(url, c.name).then(() => { removed++; }, () => {});
        }
        for (const origin of recent.origins) await s.clearStorageData({ origin, storages: SITE_STORAGES }).catch(() => {});
      }
      deps.siteActivity?.forget(hosts);
      done.cookies = true;
      done.sites = hosts.length;
      done.cookieCount = removed;
    }
    if (cache) {
      // Electron has no time range for the HTTP cache: it is cleared for all time.
      for (const s of all) await s.clearCache();
      done.cache = true;
    }
    if (downloads) done.downloads = clearDownloads(since);
    if (history || cache) await deps.forgetBlockerLookups?.(); // [cname] the ad blocker's host -> CNAME answers are a trace of the sites visited
    return done;
  }
  function recentSites(since) {
    const origins = new Set();
    const hosts = new Set(deps.siteActivity?.since(since) || []);
    for (const [url, entry] of deps.history()) {
      if ((entry.last || 0) < since) continue;
      try {
        const u = new URL(url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
        origins.add(u.origin);
        hosts.add(u.hostname.toLowerCase());
      } catch { /* not a URL */ }
    }
    for (const h of hosts) { origins.add(`https://${h}`); origins.add(`http://${h}`); }
    return { hosts: [...hosts], origins: [...origins] };
  }
  function clearDownloads(since = 0) {
    if (!Number.isFinite(since)) since = 0; // prefs:clear-downloads: the whole list
    const list = deps.downloads;
    const before = list.length;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].state !== 'progressing' && (list[i].started || 0) >= since) list.splice(i, 1);
    deps.sendDownloads();
    return before - list.length;
  }

  // ---- about / task manager / internals ----
  function about() {
    return {
      name: app.getName(),
      version: app.getVersion(),
      versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, v8: process.versions.v8 },
      cliPinned: deps.cliPinnedVersion(),
      appPath: app.getAppPath(),
      exePath: process.execPath,
      userData: app.getPath('userData'),
      packaged: app.isPackaged,
      os: `${process.platform} ${process.getSystemVersion()} (${process.arch})`,
      updatesUrl: UPDATES_URL,
    };
  }
  function taskManager() {
    const byPid = new Map();
    for (const { id, title, wc } of deps.tabsInfo()) {
      const pid = wc.getOSProcessId();
      byPid.set(pid, [...(byPid.get(pid) || []), { id, title }]);
    }
    return app.getAppMetrics().map((m) => {
      const tabsHere = byPid.get(m.pid) || [];
      const name = tabsHere.length ? tabsHere.map((t) => `Tab: ${t.title || 'Untitled'}`).join(', ')
        : m.type === 'Browser' ? 'Browser' : m.type === 'GPU' ? 'GPU process' : m.name || m.serviceName || m.type;
      return {
        pid: m.pid,
        type: m.type,
        name,
        cpu: Math.round((m.cpu?.percentCPUUsage || 0) * 10) / 10,
        memoryKB: m.memory?.workingSetSize || 0,
        tabIds: tabsHere.map((t) => t.id),
      };
    }).sort((a, b) => b.memoryKB - a.memoryKB);
  }
  function restartTabProcess(tabId) {
    const tab = deps.tabsInfo().find((t) => t.id === tabId);
    if (!tab || tab.settings) return false;
    tab.wc.forcefullyCrashRenderer();
    setTimeout(() => { if (!tab.wc.isDestroyed()) tab.wc.reload(); }, 300);
    return true;
  }
  // The graphics devices never change while Lumen runs, but asking for them costs the main thread ~30 ms (Settings builds Internals as it opens):
  // asked once, and every later Settings tab reads the answer.
  let gpuInfo = null;
  const gpuInfoOnce = () => (gpuInfo ||= Promise.resolve().then(() => app.getGPUInfo('basic')).catch(() => null));
  async function internals() {
    const s = ses();
    const gpu = await gpuInfoOnce();
    const cookieCount = await s.cookies.get({}).then((c) => c.length).catch(() => null);
    return {
      gpuFeatures: app.getGPUFeatureStatus(),
      gpuDevices: (gpu?.gpuDevice || []).map((d) => ({ vendorId: d.vendorId, deviceId: d.deviceId, active: d.active, driver: d.driverVersion || '' })),
      hardwareAcceleration: launched.hardwareAcceleration,
      sessions: [{
        name: 'Default',
        persistent: s.isPersistent(),
        storagePath: s.storagePath,
        cacheBytes: await s.getCacheSize().catch(() => null),
        cookies: cookieCount,
        userAgent: s.getUserAgent(),
        proxyForExample: await s.resolveProxy('https://example.com').catch(() => ''),
        spellcheck: s.isSpellCheckerEnabled(),
      }],
      commandLine: process.argv.slice(1).filter((a) => a.startsWith('--')),
    };
  }

  // ---- extensions ----
  const installedExtensions = () => ses().extensions.getAllExtensions().filter((ext) => ext.manifest.name && !ext.id.startsWith('chrome-web-store') && !deps.lumenOwnExtension?.(ext)); // ([uBlock mode] not Lumen's own request rules)
  // Has a toolbar button (the extension library draws one for each extension whose manifest has an action): only these can be pinned.
  const hasAction = (ext) => { const a = ext.manifest.manifest_version === 3 ? ext.manifest.action : ext.manifest.manifest_version === 2 ? ext.manifest.browser_action : undefined; return typeof a === 'object' && a !== null; };
  // [extensions] Site access: offered when the extension has an id Lumen can keep (a Web Store install) and asks for all sites
  // or is already narrowed; "sites" is what the user saved (empty: all sites, as installed), "siteMode" 'all', 'only' or 'except'.
  function siteAccess(ext) {
    const X = require('../browser/extension-sites');
    const { mode, sites } = X.accessOf((deps.extensionSitesSaved?.() || {})[ext.id]);
    const canNarrow = Boolean(X.idOfKey(ext.manifest.key)) && (sites.length > 0 || X.hasBroadAccess(ext.manifest));
    return { canNarrow, siteMode: mode, sites, suggestedSites: canNarrow ? X.suggestedSites(ext.id) : [] };
  }
  // [extensions] On/off and unpacked extensions (browser/extension-manage.js), made on first use.
  let manager = null;
  const manage = () => (manager ||= require('../browser/extension-manage').createManager({ ses, userData: app.getPath('userData'), readSettings, writeSettings, isLocked: (id) => Boolean(deps.isBlockerExtension?.(id)) }));
  const hasManaged = () => Boolean(Object.keys(readSettings().extensionsOff || {}).length || (readSettings().extensionsUnpacked || []).length);
  let pickedFolder = null; // the folder the last Load unpacked picker returned: the only one prefs:unpacked-add loads
  function listExtensions() {
    const pinned = prefs().extensionPins.order;
    const M = hasManaged() ? manage() : null;
    const on = installedExtensions().map((ext) => ({
      id: ext.id,
      name: ext.name,
      version: ext.version,
      description: ext.manifest.description || '',
      options: ext.manifest.options_ui?.page || ext.manifest.options_page || '',
      button: hasAction(ext), // false: no toolbar button, so nothing to pin
      pinned: hasAction(ext) && pinned.includes(ext.id),
      enabled: true,
      locked: Boolean(deps.isBlockerExtension?.(ext.id)), // [uBlock mode] its on/off is Settings → Ad blocker
      unpacked: Boolean(M?.unpackedOf(ext.id)),
      source: M?.unpackedOf(ext.id)?.source || '',
      ...siteAccess(ext),
    }));
    // Off: unloaded, still installed (no pin, options or site access until it is on again).
    const offOnes = M ? M.offList().filter((e) => !on.some((x) => x.id === e.id)).map((e) => ({ ...e, options: '', button: false, pinned: false, enabled: false, locked: false, unpacked: Boolean(M.unpackedOf(e.id)), source: M.unpackedOf(e.id)?.source || '', canNarrow: false, siteMode: 'all', sites: [], suggestedSites: [] })) : [];
    return [...on, ...offOnes];
  }
  // [extensions] Pins: renderer/ext-pins-core.js has the rules (a new extension starts pinned while fewer than three are).
  const pinsCore = () => require('../renderer/ext-pins-core');
  async function savePins(next) {
    if (JSON.stringify(next) === JSON.stringify(prefs().extensionPins)) return false;
    writeSettings({ ...readSettings(), extensionPins: next });
    await apply('extensionPins');
    return true;
  }
  // Until the extensions installed before pins existed have loaded (extensionsLoaded, from main.js), nothing is decided: they would be taken for new ones.
  let extensionsReady = false;
  const syncExtensionPins = async () => {
    const cur = prefs().extensionPins;
    if (!cur.migrated && !extensionsReady) return cur;
    const ids = installedExtensions().filter(hasAction).map((e) => e.id);
    const seen = Array.isArray(cur.seen) ? cur.seen : [];
    if (ids.every((id) => seen.includes(id))) { // nothing new: the rules file stays unloaded (startup module budget)
      if (cur.migrated || !extensionsReady) return cur;
      await savePins({ order: cur.order, seen, migrated: true });
      return prefs().extensionPins;
    }
    await savePins(pinsCore().reconcile(cur, ids, extensionsReady));
    return prefs().extensionPins;
  };
  const extensionsLoaded = () => { extensionsReady = true; return syncExtensionPins(); }; // [extensions] migration: every extension installed before this version starts pinned, in its current order
  async function pinExtension(id, on) {
    if (!installedExtensions().some((e) => e.id === id && hasAction(e))) return;
    await syncExtensionPins();
    await savePins(pinsCore().setPinned(prefs().extensionPins, id, on === true));
  }
  // The pinned buttons in the order the toolbar now shows them (a drag, or Alt+Arrow on a focused button).
  async function orderExtensionPins(order) {
    const cur = pinsCore().clean(prefs().extensionPins);
    const want = extIds(order).filter((id) => cur.order.includes(id));
    await savePins({ order: [...want, ...cur.order.filter((id) => !want.includes(id))], seen: cur.seen });
  }

  // ---- reset ----
  // The page-unloading section's own "Reset to defaults": its settings only.
  async function resetSleep() {
    const s = readSettings();
    for (const key of TS.KEYS) delete s[key];
    writeSettings(s);
    for (const key of TS.KEYS) await apply(key);
    return state();
  }
  async function reset() {
    if (deps.focusLocked?.()) throw new Error(RS().FOCUS_MESSAGE); // [focus] (a reset is not a way out of a session either)
    const s = readSettings();
    const keys = RS().resetKeys(); // only what the Reset row lists (reset-scope.js)
    for (const key of keys) delete s[key];
    writeSettings(s);
    deps.permissionDecisions.clear();
    deps.deviceGrants?.clear();
    userZoomed.clear();
    httpAllowed.clear();
    for (const key of keys) if (key in DEFAULTS) await apply(key);
    deps.onSearchEngineReset?.();
    return state();
  }

  // ---- IPC: only the settings tab's own document may call these ----
  function registerIpc(ipcMain) {
    const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
      if (!deps.isSettingsSender(event)) throw new Error('Not allowed');
      return fn(...args);
    });
    handle('prefs:get', state);
    handle('prefs:set', set);
    handle('prefs:clear-data', clearData);
    handle('prefs:clear-downloads', clearDownloads);
    handle('prefs:downloads', () => deps.downloads.map(({ id, name, path: file, state: st, received, total }) => ({ id, name, path: file, state: st, received, total })));
    handle('prefs:open-download', (id) => {
      const d = deps.downloads.find((x) => x.id === id);
      if (d?.state === 'completed') shell.showItemInFolder(d.path);
    });
    // [tabs] Settings → Tabs and browsing > Page unloading: the status panel, the "unload everything now" button, "Add current site", and its own reset
    handle('prefs:sleep-status', () => deps.tabSleep?.status() ?? null);
    handle('prefs:sleep-unload-all', () => deps.tabSleep?.unloadAll() ?? 0);
    handle('prefs:sleep-site', () => deps.tabSleep?.currentSite() ?? '');
    handle('prefs:sleep-reset', resetSleep);
    handle('prefs:switch-timing-count', () => deps.switchTiming?.count() ?? 0); // [diagnostics] Settings > Advanced > Record tab-switch timings
    handle('prefs:switch-timing-export', () => deps.switchTiming?.export() ?? { ok: false, reason: 'unavailable' });
    handle('prefs:switch-timing-clear', () => deps.switchTiming?.clear());
    handle('prefs:pick-wallpaper', pickWallpaper); // [look]
    handle('prefs:remove-wallpaper', removeWallpaper);
    handle('prefs:wallpaper-preview', wallpaperPreview);
    // [widgets] the new-tab page's widgets (features/widgets.js): tokens go in, never come back out
    handle('prefs:widgets', () => deps.widgets.state());
    handle('prefs:widget-test', (input) => deps.widgets.test(input));
    handle('prefs:widget-save', async (input, id) => { const out = await deps.widgets.save(input, typeof id === 'string' ? id : null); return { message: out.message, state: deps.widgets.state() }; });
    handle('prefs:widget-remove', (id, opts) => { deps.widgets.remove(String(id), { keepSecret: opts?.keepSecret === true }); return deps.widgets.state(); });
    handle('prefs:widget-secret', (type, value) => { deps.widgets.setServiceSecret(String(type), typeof value === 'string' ? value : ''); return deps.widgets.state(); }); // Apps and connections: a service's key or token, saved or forgotten without a card
    handle('prefs:widget-gmail-connect', async (input) => { const out = await deps.widgets.gmailConnect(input); return { message: out.message, state: deps.widgets.state() }; });
    handle('prefs:widget-gmail-cancel', () => deps.widgets.gmailCancel());
    handle('prefs:widget-gmail-disconnect', async () => { await deps.widgets.gmailDisconnect(); return deps.widgets.state(); });
    // Gmail's default mode: sign in to Google in a Lumen tab, which accounts are signed in, and the client-file reader of the Advanced setup.
    handle('prefs:widget-gmail-signin', () => deps.widgets.gmailOpenSignIn());
    handle('prefs:widget-gmail-accounts', () => deps.widgets.gmailAccounts());
    handle('prefs:widget-gmail-parse-client', (text) => require('../features/google-client').parseClientJson(typeof text === 'string' ? text : ''));
    handle('prefs:widget-projects', (token) => deps.widgets.projects(token));
    handle('prefs:widget-tv-lists', () => deps.widgets.tradingviewLists());
    // A "Where do I get this?" link on a widget's page: only these fixed addresses, chosen by name, open in the browser.
    const WIDGET_HELP = {
      todoist: 'https://app.todoist.com/app/settings/integrations/developer', github: 'https://github.com/settings/personal-access-tokens', twelvedata: 'https://twelvedata.com/account/api-keys',
      coingecko: 'https://www.coingecko.com/en/api', muse: 'https://dev.meta.ai', spotify: 'https://developer.spotify.com/dashboard', gmail: 'https://console.cloud.google.com/apis/credentials',
      // The guided setup of Gmail's Advanced mode (your own Google Cloud client), one page per step.
      gmailProject: 'https://console.cloud.google.com/projectcreate', gmailApi: 'https://console.cloud.google.com/apis/library/gmail.googleapis.com',
      gmailConsent: 'https://console.cloud.google.com/apis/credentials/consent', gmailClient: 'https://console.cloud.google.com/apis/credentials/oauthclient',
      slack: 'https://api.slack.com/apps', calendar: 'https://support.google.com/calendar/answer/37648',
    };
    handle('prefs:widget-help', (key) => { const url = Object.hasOwn(WIDGET_HELP, key) ? WIDGET_HELP[key] : null; if (url) shell.openExternal(url).catch(() => {}); return Boolean(url); });
    // Slack setup (features/slack-setup.js, features/slack-view.js explains the flow). Slack's pages open in a
    // small Lumen window that only shows slack.com; when Slack sends it to the app's redirect address, the
    // address is taken from the navigation (no pasting) and checked against the pending state.
    let slackSetupMade = null; // (the module loads with the first Slack setup step, not at start)
    const slackSetup = new Proxy({}, { get: (_t, key) => (slackSetupMade ||= require('../features/slack-setup').create({ BrowserWindow: deps.BrowserWindow, clipboard: deps.clipboard }))[key] });
    const slackTokenSeen = (token) => { slackSetup.close(); deps.widgets.slackAuto('token', token); };
    const slackOwner = () => { try { return require('os').userInfo().username; } catch { return ''; } };
    handle('prefs:slack-create-app', (opts) => {
      const url = slackView().manifestUrl({ name: slackOwner() });
      if (opts && opts.browser === true) shell.openExternal(url).catch(() => {}); // for a sign-in the setup window can't do (SSO): the default browser
      else slackSetup.open(url, { followToTokenPage: true });
      slackSetup.watchClipboard(slackTokenSeen);
      return deps.widgets.state();
    });
    handle('prefs:slack-start', (input) => {
      const out = deps.widgets.slackStart(input);
      slackSetup.open(out.url, { redirectUri: out.redirectUri, onRedirect: (address) => { deps.widgets.slackAuto('address', address); } });
      return { redirectUri: out.redirectUri, state: deps.widgets.state() };
    });
    handle('prefs:slack-paste', async (text) => {
      const out = await deps.widgets.slackPaste(text);
      if (out.kind === 'approve') slackSetup.open(out.url, { redirectUri: out.redirectUri, onRedirect: (address) => { deps.widgets.slackAuto('address', address); } });
      else if (out.kind === 'connected') { slackSetup.stopWatch(); slackSetup.close(); }
      return { kind: out.kind, message: out.message || '', missing: out.missing || '', state: deps.widgets.state() };
    });
    handle('prefs:slack-finish', async (pasted) => { const out = await deps.widgets.slackFinish(pasted); slackSetup.close(); return { message: out.message, state: deps.widgets.state() }; });
    handle('prefs:slack-cancel', () => { deps.widgets.slackCancel(); slackSetup.stopWatch(); slackSetup.close(); return deps.widgets.state(); });
    handle('prefs:slack-disconnect', async () => { slackSetup.stopWatch(); slackSetup.close(); await deps.widgets.slackDisconnect(); return deps.widgets.state(); });
    handle('prefs:slack-channels', () => deps.widgets.slackChannels());
    // GitHub sign-in (features/github-auth.js): the code comes back at once; the rest arrives as widgets:changed. Never a token.
    handle('prefs:github-start', (opts) => deps.widgets.githubStart(opts));
    handle('prefs:github-cli', () => deps.widgets.githubCli());
    handle('prefs:github-cancel', () => deps.widgets.githubCancel());
    handle('prefs:github-signout', () => deps.widgets.githubSignOut());
    handle('prefs:widget-search', (query) => deps.widgets.search(query));
    handle('prefs:widget-saved-places', (list) => { deps.widgets.setSavedPlaces(list); return deps.widgets.state(); });
    handle('prefs:widget-location', (choice) => { deps.widgets.setLocationConsent(String(choice)); return deps.widgets.state(); });
    handle('prefs:widget-reset-layout', () => { deps.widgets.resetLayout(); return deps.widgets.state(); });
    handle('prefs:widget-move', (id, delta) => { deps.widgets.move(String(id), Number(delta)); return deps.widgets.state(); });
    handle('prefs:pick-projects-dir', async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog(deps.win(), { properties: ['openDirectory', 'createDirectory'], defaultPath: prefs().projectsDir || app.getPath('documents') });
      return canceled || !filePaths[0] ? state() : set('projectsDir', filePaths[0]);
    });
    handle('prefs:pick-download-dir', async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog(deps.win(), { properties: ['openDirectory', 'createDirectory'], defaultPath: downloadDir() });
      return canceled || !filePaths[0] ? state() : set('downloadDir', filePaths[0]);
    });
    handle('prefs:site-permissions', () => [...deps.permissionDecisions].map(([key, allowed]) => {
      const i = key.lastIndexOf('|');
      return { origin: key.slice(0, i), permission: key.slice(i + 1), label: { ...PERMISSIONS, camera: 'Camera', microphone: 'Microphone' }[key.slice(i + 1)] || key.slice(i + 1), allowed };
    }));
    // [devices] What each site may use: the devices picked in the chooser (WebHID, WebUSB, Web Serial), and removing one.
    handle('prefs:device-grants', () => (deps.deviceGrants ? deps.deviceGrants.list() : []));
    handle('prefs:remove-device-grant', (origin, key) => (deps.deviceGrants ? deps.deviceGrants.remove(String(origin), String(key)) : false));
    // Site data (features/site-data.js): the sites with cookies, and removing one of them.
    handle('prefs:site-data', async () => siteData.groupCookies(await ses().cookies.get({}), registrableDomain));
    handle('prefs:clear-site', async (site) => (deps.forgetPlaybooks?.({ site: String(site || '') }), { removed: await siteData.clearSite(ses(), String(site || '')), list: siteData.groupCookies(await ses().cookies.get({}), registrableDomain) }));
    handle('prefs:revoke-permission', (origin, permission) => {
      const removed = deps.permissionDecisions.delete(`${origin}|${permission}`);
      savePermissions(deps.permissionDecisions);
      return removed;
    });
    // [translate] on-device language packs (features/translate-local.js): sizes and deletes; downloads report progress to the page
    const packCodes = (code) => (translate.LANG_CODES.includes(code) ? code : null);
    const packs = () => deps.translateLocal().overview(translate.LANG_CODES);
    handle('prefs:translate-packs', packs);
    handle('prefs:translate-pack-delete', (from, to) => {
      const [a, b] = [from, to].map((c) => (c === 'en' ? 'en' : packCodes(c)));
      if (a && b) deps.translateLocal().removePair(a, b);
      return packs();
    });
    handle('prefs:translate-pack-delete-all', () => { deps.translateLocal().removeAll(); return packs(); });
    handle('prefs:translate-pack-cancel', (code) => { deps.translateLocal().cancelLanguage(code ? packCodes(code) : undefined); return true; }); // only what this page started, never a tab's download
    ipcMain.handle('prefs:translate-pack-download', async (event, code) => {
      if (!deps.isSettingsSender(event)) throw new Error('Not allowed');
      const lang = packCodes(code);
      if (!lang) throw new Error('Unknown language');
      let cancelled = false;
      // The page was closed or reloaded: stop what it started (its download is no one's to finish).
      const unwatch = require('../features/translate-local').cancelWhenGone(event.sender, () => deps.translateLocal().cancelLanguage(lang));
      try {
        await deps.translateLocal().downloadLanguage(lang, { onProgress: (fraction, received, total) => { try { event.sender.send('translate-packs:progress', { code: lang, fraction, received, total }); } catch { /* the page closed */ } } });
      } catch (err) {
        if (err?.code !== 'cancelled') return { ...(await packs()), failed: String(err?.message || err).slice(0, 160) };
        cancelled = true;
      } finally { unwatch(); }
      return { ...(await packs()), cancelled };
    });
    handle('prefs:extensions', async () => { await syncExtensionPins(); return listExtensions(); });
    handle('prefs:extension-pin', async (id, on) => { await pinExtension(String(id), on === true); return listExtensions(); }); // [extensions] Settings → Extensions: Show in toolbar
    handle('prefs:remove-extension', async (id) => {
      if (hasManaged() && manage().forget(String(id))) return listExtensions(); // [extensions] an unpacked one: its copy goes, the user's folder stays
      await deps.uninstallExtension(id, { session: ses() }).catch(() => {});
      return listExtensions();
    });
    // [extensions] The on/off switch: off unloads it and keeps it installed, across restarts.
    handle('prefs:extension-enabled', async (id, on) => {
      if (!EXT_ID.test(String(id))) throw new Error('Unknown extension');
      await manage().setEnabled(String(id), on === true);
      return listExtensions();
    });
    // [extensions] Developer mode → Load unpacked: pick a folder, check its manifest and say what it asks for; the page asks, then adds it.
    // (The hidden e2e passes the folder: there is no picker to click.)
    handle('prefs:unpacked-pick', async (testDir) => {
      if (!prefs().extensionsDevMode) throw new Error('Turn on Developer mode first');
      let dir = process.env.CLAUDE_BROWSER_TEST && typeof testDir === 'string' ? testDir : null;
      if (!dir) {
        const { canceled, filePaths } = await dialog.showOpenDialog(deps.win(), { title: 'Load unpacked extension', properties: ['openDirectory'] });
        if (canceled || !filePaths[0]) return { canceled: true };
        dir = filePaths[0];
      }
      const check = require('../browser/extension-manage').validateManifest(dir);
      pickedFolder = check.ok ? dir : null;
      return check.ok ? { ok: true, dir, name: check.name, version: check.version, lines: check.lines } : { ok: false, dir, error: check.error };
    });
    handle('prefs:unpacked-add', async (dir) => {
      if (!prefs().extensionsDevMode) throw new Error('Turn on Developer mode first');
      if (!pickedFolder || dir !== pickedFolder) throw new Error('Choose the folder again');
      pickedFolder = null;
      try { await manage().addUnpacked(dir); } catch (err) { return { list: listExtensions(), error: String(err?.message || err).slice(0, 300) }; }
      return { list: listExtensions() };
    });
    handle('prefs:unpacked-reload', async (id) => {
      try { await manage().reloadUnpacked(String(id)); } catch (err) { return { list: listExtensions(), error: String(err?.message || err).slice(0, 300) }; }
      return { list: listExtensions() };
    });
    handle('prefs:extension-sites', async (id, sites, mode) => { // [extensions] Settings → Extensions: Site access (an empty list is all sites; mode 'except': all but these)
      if (!EXT_ID.test(String(id))) throw new Error('Unknown extension');
      await deps.setExtensionSites(String(id), sites, mode === 'except' ? 'except' : 'only');
      return listExtensions();
    });
    handle('prefs:extension-options', (id) => {
      const ext = listExtensions().find((e) => e.id === id);
      if (ext?.options) deps.openTab(`chrome-extension://${id}/${ext.options}`);
    });
    handle('prefs:open-url', (url) => { if (/^https:\/\//.test(url)) deps.openTab(url); });
    handle('prefs:reset', reset);
    handle('prefs:relaunch', () => {
      if (require('../test-mode').isTest()) return false; // tests check the saved value instead
      app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--lumen-safe-gpu') }); // (a restart from safe drawing is a normal start, as gpu:restart's)
      app.quit();
      return true;
    });
    handle('prefs:about', about);
    handle('prefs:whats-new', () => { deps.showWhatsNew?.(); return true; }); // the notes open over the window; the page doesn't wait for them
    handle('prefs:task-manager', taskManager);
    handle('prefs:restart-tab', restartTabProcess);
    handle('prefs:internals', internals);
    handle('prefs:usage', (options) => deps.usage?.summary({ refresh: Boolean(options?.refresh), cached: Boolean(options?.cached) }) ?? null); // [usage]
    handle('prefs:clear-usage', () => { deps.usage?.clear(); return true; });
    handle('prefs:usage-budget', (budget) => deps.usage?.setBudget(budget, budget && typeof budget.engine === 'string' ? budget.engine : 'grokbuild') ?? null); // [usage] a provider's budget (Grok's when no engine is named)
    handle('prefs:cli-info', () => (deps.cliInfo ? deps.cliInfo() : [])); // [ai] version, path, sign-in and menu state of each CLI
    ipcMain.handle('prefs:ui', () => uiPrefs()); // the browser UI's own classes (compact tabs, …)
    ipcMain.handle('ext:pins-sync', syncExtensionPins); // [extensions] the toolbar saw its buttons change: new extensions get their first pin choice
    ipcMain.handle('ext:pins-order', (_e, order) => orderExtensionPins(order)); // [extensions] a drag in the toolbar
  }

  // Once the app is ready.
  function start(ipcMain) {
    applyTheme();
    applySpellcheck();
    applyProxy();
    applySecureDns();
    setupHeaders();
    registerIpc(ipcMain);
  }

  return {
    prefs, set, state, start, refreshHeaders: () => setupHeaders(), attachTab, pinExtension, syncExtensionPins, extensionsLoaded, listExtensions,
    forgetExtension: (id) => hasManaged() && manage().forget(String(id)), loadUnpackedAtStart: () => manage().loadAtStart(), /* [extensions] (main.js) */
    mirrorSession, unmirrorSession, pushUiPrefs: () => (deps.broadcastUi ? deps.broadcastUi('prefs:ui', uiPrefs()) : deps.ui()?.send('prefs:ui', uiPrefs())), guardSettingsTab, tabWebPreferences, spellingItems, onFailLoad,
    noteUserZoom, resetZoom, siteZoom, noteResponseHeaders, downloadDir, askWhereToSave, startupPlan, loadPermissions, savePermissions, loadDeviceGrants, saveDeviceGrants, permissionDefault,
    clearData, uiPrefs, launched, newTabLook, reset,
  };
}

module.exports = { graphics, create, validate, cleanVersion, cleanHiddenTiles, migrateMaxChatRuns, dropMeetingHelper, decideJobAddon, ACCENTS, NEW_TAB_BACKGROUNDS, NEW_TAB_EFFECTS, SETTINGS_URL, HTTPS_ONLY_URL, SECTIONS, SECTION_ALIASES, SECTION_SUBPAGES, SECTION_LINKS, isSettingsUrl, urlFor, displayUrl, parseSettingsInput, acceptLanguage, DEFAULTS };
