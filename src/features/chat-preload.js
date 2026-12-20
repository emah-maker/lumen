// Preload for the lumen://chat tab only (features/chat-page.js). main.js gives it to that one tab,
// it exposes the chat calls and nothing else (no generic privileged IPC), and main checks every
// call again: it must come from the top frame of a chat tab showing renderer/chat-page.html.
const { contextBridge, ipcRenderer: electronIpc } = require('electron');

// A spare page (main.js makeSpareChat) loads in the background before any chat tab needs it, so its scripts are parsed and its
// markup laid out by the time a tab takes it. It is no tab yet, so its calls wait (main would refuse them) until main hands it to
// one ('chat:adopt'); from then on it starts exactly as a page opened fresh does.
const spare = process.argv.includes('--lumen-spare-chat'); // (features/chat-page.js SPARE_FLAG)
const adopted = spare ? new Promise((resolve) => electronIpc.once('chat:adopt', () => resolve())) : null;
const ipcRenderer = spare
  ? { on: (...args) => electronIpc.on(...args), sendSync: (...args) => electronIpc.sendSync(...args), invoke: (...args) => adopted.then(() => electronIpc.invoke(...args)), send: (...args) => { adopted.then(() => electronIpc.send(...args)); } }
  : electronIpc;

if (location.protocol === 'file:' && /\/renderer\/chat-page\.html$/.test(location.pathname)) {
  const on = (channel) => (callback) => ipcRenderer.on(channel, (_e, payload) => callback(payload));

  contextBridge.exposeInMainWorld('lumenI18n', ipcRenderer.sendSync('ui:strings'));
  window.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add(`platform-${process.platform}`));

  // The same shape the sidebar's window.assistant has, cut down to what a conversation needs.
  contextBridge.exposeInMainWorld('assistant', {
    ask: (text, runId, images, tabIds, files, screen, opts, forChat) => ipcRenderer.send('agent:ask', text, runId, images, tabIds, files, screen, opts, forChat),
    dropScreen: (id) => ipcRenderer.invoke('agent:screen-drop', id),
    uploads: {
      stash: (file) => ipcRenderer.invoke('uploads:stash', file),
      discard: (ref) => ipcRenderer.send('uploads:discard', ref),
      thumb: (ref) => ipcRenderer.invoke('uploads:thumb', ref), // a Word, Excel or PowerPoint file's first page, for its chip
      choose: (approvalId) => ipcRenderer.invoke('agent:upload-choose', approvalId),
    },
    askTabs: () => ipcRenderer.invoke('tabs:ask-list'), // the "@" picker's tabs
    stop: (chatId) => ipcRenderer.send('agent:stop', chatId), // (as the sidebar's: the chat the page shows)
    steer: (chatId, uid, text) => ipcRenderer.invoke('agent:steer', chatId, uid, text), // [mid-run messages] (as the sidebar's)
    unsteer: (chatId, uid) => ipcRenderer.invoke('agent:unsteer', chatId, uid),
    resync: () => Promise.resolve(null), // (the chat page has no tab of its own to follow)
    reset: () => ipcRenderer.send('agent:reset'),
    rewind: (expected) => ipcRenderer.invoke('agent:rewind', expected),
    rewindUser: (ordinal, expected) => ipcRenderer.invoke('agent:rewind-user', ordinal, expected),
    switchVersion: (at, target) => ipcRenderer.invoke('agent:version', at, target),
    feedback: (ordinal, value) => ipcRenderer.invoke('agent:feedback', ordinal, value),
    btw: (id, text) => ipcRenderer.invoke('agent:btw', id, text), // /btw: a side question answered beside the running task
    btwCancel: (id) => ipcRenderer.send('agent:btw-cancel', id),
    onBtw: on('agent:btw-event'),
    autocomplete: (prefix) => ipcRenderer.invoke('agent:autocomplete', typeof prefix === 'string' ? prefix.slice(-2000) : ''), // [autocomplete] (as the sidebar's)
    autocompleteCancel: () => ipcRenderer.send('agent:autocomplete-cancel'),
    replySuggest: (chatId) => ipcRenderer.invoke('agent:reply-suggest', typeof chatId === 'string' || typeof chatId === 'number' ? chatId : null), // [reply suggestions] (as the sidebar's)
    humanize: (text, kind) => ipcRenderer.invoke('agent:humanize', String(text ?? '').slice(0, 20000), kind === 'paste' ? 'paste' : 'reply'), // [humanize] (as the sidebar's)
    humanizeCancel: () => ipcRenderer.send('agent:humanize-cancel'),
    // Pictures the AI made (renderer/gen-images.js): the picture as a data URL, Save image, Copy image, and a web picture the user clicked.
    images: {
      data: (id) => ipcRenderer.invoke('images:data', id),
      save: (id) => ipcRenderer.invoke('images:save', id),
      copy: (id) => ipcRenderer.invoke('images:copy', id),
      remote: (url) => ipcRenderer.invoke('images:remote', url),
      openTab: (dataUrl) => ipcRenderer.invoke('images:open-tab', dataUrl), // the viewer's "Open in a tab"
    },
    // Files the AI made (renderer/ai-files.js): the file card's preview, and Open in a tab / the system app / Show in folder. By card id only.
    files: {
      preview: (id) => ipcRenderer.invoke('aifiles:preview', id),
      open: (id, how, opts) => ipcRenderer.invoke('aifiles:open', id, how, opts),
    },
    notes: { act: (op, arg) => ipcRenderer.invoke('notes:act', op, arg) }, // [notes] "Add to notes" under a reply (features/notes-hub.js)
    memory: { // [memory] the chat's "Remembered" row (Undo / Forget) and /memory (ai/memory.js)
      list: () => ipcRenderer.invoke('memory:list'),
      undo: (token) => ipcRenderer.invoke('memory:undo', token),
      forget: (id) => ipcRenderer.invoke('memory:forget', id),
    },
    personal: { // [schedule] /assistant: the Assistant chat's id (or null: start one and claim it)
      open: () => ipcRenderer.invoke('assistant:open'),
      claim: () => ipcRenderer.invoke('assistant:claim'),
    },
    preferences: { // [ai preferences] the chat's Changed row (Undo) and the project page's list (ai/preferences.js)
      list: (projectId) => ipcRenderer.invoke('ai-changes:list', projectId),
      undo: (token) => ipcRenderer.invoke('ai-changes:undo', token),
    },
    chats: {
      list: () => ipcRenderer.invoke('chats:list'),
      open: (id) => ipcRenderer.invoke('chats:open', id),
      showTab: (id) => ipcRenderer.invoke('chats:show-tab', id),
      share: (id) => ipcRenderer.invoke('chats:share', id),
      stopChat: (id) => ipcRenderer.invoke('chats:stop', id),
      rename: (id, title) => ipcRenderer.invoke('chats:rename', id, title),
      remove: (id) => ipcRenderer.invoke('chats:delete', id),
      undoRemove: (id) => ipcRenderer.invoke('chats:undo-delete', id),
      pin: (id, on) => ipcRenderer.invoke('chats:pin', id, on),
      archive: (id, on) => ipcRenderer.invoke('chats:archive', id, on),
      search: (query) => ipcRenderer.invoke('chats:search', query),
      exportChat: (id, format) => ipcRenderer.invoke('chats:export', id, format),
      markdown: (id) => ipcRenderer.invoke('chats:markdown', id),
      temporary: () => ipcRenderer.invoke('chats:temporary'),
      saveProject: (project) => ipcRenderer.invoke('chats:project-save', project),
      removeProject: (id) => ipcRenderer.invoke('chats:project-delete', id),
      restoreProject: (id) => ipcRenderer.invoke('chats:project-undo', id), // [project workspace] Undo of a delete
      project: (id) => ipcRenderer.invoke('chats:project-get', id), // everything the project page shows
      projectFilesAdd: (id, files) => ipcRenderer.invoke('chats:project-files-add', id, files), // [{ name, bytes }]
      projectFileRemove: (id, fileId) => ipcRenderer.invoke('chats:project-file-remove', id, fileId),
      projectSearch: (id, query) => ipcRenderer.invoke('chats:project-search', id, query),
      projectLink: (id, change) => ipcRenderer.invoke('chats:project-link', id, change), // { add: { url, title, site? } } | { remove: url } | { rename: { url, title } } | { refresh: url }
      projectAddTab: (id, tabIds) => ipcRenderer.invoke('chats:project-add-tab', id, tabIds), // the tab the chat works with, or the tabs picked in the page's list
      projectImport: () => ipcRenderer.invoke('chats:project-import'), // "Open folder as project": asks for the folder
      projectTabs: (id) => ipcRenderer.invoke('chats:project-tabs', id), // the web pages open in your windows
      projectFileRename: (id, fileId, name) => ipcRenderer.invoke('chats:project-file-rename', id, fileId, name),
      projectMemoryForget: (id, entryId) => ipcRenderer.invoke('chats:project-memory-forget', id, entryId),
      projectPlaces: (id, change) => ipcRenderer.invoke('chats:project-places', id, change), // [project places] { open } | { pin } | { rename } | { remove } | { add }
      projectTemplates: () => ipcRenderer.invoke('chats:project-templates'), // [project templates] the New project dialog's templates
      projectApplications: (id, action, arg) => ipcRenderer.invoke('chats:project-applications', id, action, arg), // [project templates] the job dashboard: get / export / open / stage / add / resume
      paletteKey: (on) => ipcRenderer.send('chatpage:palette-key', Boolean(on)), // [job dashboard look] while the dashboard shows, Ctrl+K / ⌘K opens its palette (main.js)
      projectMemory: (id, change) => ipcRenderer.invoke('chats:project-memory', id, change), // [project memory] { add } | { update: { id, text } } | { pin: { id, on } } | { tidy: [ids] }
      projectDefaults: (id, defaults) => ipcRenderer.invoke('chats:project-defaults', id, defaults),
      projectTools: (id, change) => ipcRenderer.invoke('chats:project-tools', id, change), // [project tools] the Tools view: { catalog }, or one switched: { kind, id, on }
      projectConnect: (id, connectorId) => ipcRenderer.invoke('chats:project-connect', id, connectorId), // [project tools] Connect from the project page
      projectAbout: (id, change) => ipcRenderer.invoke('chats:project-about', id, change), // [about you] the project's profile: read, { create }, { fields }, { highlights }, { answer }, { removeAnswer }, { resumeDrive }, { pick }, { clear }
      projectFolders: (id, change) => ipcRenderer.invoke('chats:project-folders', id, change), // [linked folders] { add: 'local' } | { add: 'drive', url, name } | { remove } | { rename } | { open }
      projectPermissions: (id, patch) => ipcRenderer.invoke('chats:project-permissions', id, patch), // [project permissions] { permissionMode, allowedHosts }
      projectFlag: (id, key, on) => ipcRenderer.invoke('chats:project-flag', id, key, on), // [project list] 'pinned' | 'archived'
      projectDrive: (id, change) => ipcRenderer.invoke('chats:project-drive', id, change), // [project drive] { on } | { save }
      driveList: () => ipcRenderer.invoke('chats:drive-list'), // [project drive] the projects saved in Drive
      driveImport: (folderId) => ipcRenderer.invoke('chats:drive-import', folderId), // [project drive] one brought back as a new project
      projectsOverview: () => ipcRenderer.invoke('chats:projects-overview'), // [project list] the All projects cards: { [id]: { line, docs, docCount } }
      newTempProject: () => ipcRenderer.invoke('chats:project-temp-new'), // [temp projects] made at once, no folder; deleted a week after last use unless kept
      setProject: (id, projectId) => ipcRenderer.invoke('chats:project-set', id, projectId),
      moveToProject: (ids, projectId) => ipcRenderer.invoke('chats:project-move', ids, projectId),
      restoreProjects: (moves) => ipcRenderer.invoke('chats:project-restore', moves),
      runNow: () => ipcRenderer.invoke('chats:run-now'),
      newInProject: (projectId, opts) => ipcRenderer.invoke('chats:new-in-project', projectId, opts), jobAssistant: (projectId) => ipcRenderer.invoke('chats:job-assistant', projectId), // [job assistant] a job project's main chat ({ jobMain: true } makes the new one it)
      pickProjectFolder: () => ipcRenderer.invoke('chats:project-pick-folder'), // [project folders] "Use an existing folder…"
      projectFolder: (id, action, arg) => ipcRenderer.invoke('chats:project-folder', id, action, arg), // open / locate / recreate / rename / work / work-clear / write-all
      workFolder: (action, arg, confirmed) => ipcRenderer.invoke('chats:work-folder', action, arg, confirmed), // [work folder] the open chat's folder: get / pick / set / clear / open
      closeTabs: (id) => ipcRenderer.invoke('chats:close-tabs', id), // [ai manners]
      onUsage: on('chats:usage'),
      onContext: on('chats:context'),
      onChanged: on('chats:changed'),
    },
    onEvent: on('agent:event'),
    onRunStart: on('chat:run-start'),
    onSync: on('chat:sync'),
    onShowProject: on('chat:show-project'), // the sidebar's project rows: open that project's page
    onTarget: on('chat:target'),
    approve: (approvalId, ok) => ipcRenderer.send('agent:approve', approvalId, ok),
    sendUndo: (id) => ipcRenderer.send('agent:send-undo', id), // Gmail send: Undo within the 10 seconds
    sendStop: () => ipcRenderer.send('agent:send-stop'), // Gmail send: Stop "sending without asking in this chat"
    desktopOpen: (id, hint) => ipcRenderer.invoke('desktop:open', id, hint && typeof hint.path === 'string' ? { path: hint.path } : undefined), desktopControl: (what) => ipcRenderer.send('desktop:control', what), // [desktop apps]
    hideAiTabs: (on) => ipcRenderer.invoke('tabs:hide-ai', on), // [activity cards] the card's "Hide tabs the AI opened" (no argument: read it)
    tabChips: { info: (keys, snaps) => ipcRenderer.invoke('chips:info', keys, snaps), watch: (keys) => ipcRenderer.invoke('chips:watch', keys), open: (request) => ipcRenderer.invoke('chips:open', request), onUpdate: on('chips:update') }, // [tab chips] a tab the chat names, as a chip
    openPreview: (target) => ipcRenderer.invoke('agent:open-preview', target), // [activity cards] the tab a Browser card shows (or its page again)
    thumbsVisible: (visible) => ipcRenderer.send('agent:thumbs-visible', Boolean(visible)), // a Browser card is on screen: its thumbnail may refresh
    jobCards: (req, have) => ipcRenderer.invoke('jobcards', req, have), // [job run cards] a job run's posting cards: where each stands, or { open } its tab in a view
    undoRun: (runId) => ipcRenderer.invoke('agent:undo', runId),
    chatTabs: (chatId) => ipcRenderer.invoke('chat:ai-tabs', chatId), // [ai tab finder]
    closeAiTabs: (opts) => ipcRenderer.invoke('agent:ai-tabs-close', opts), // [ai manners]
    undoCloseAiTabs: (token) => ipcRenderer.invoke('agent:ai-tabs-undo', token),
    autoAllow: (on) => ipcRenderer.invoke('agent:auto-allow', on),
    projectPermissions: (id, patch) => ipcRenderer.invoke('chats:project-permissions', id, patch), // [project permissions] the bolt menu's "This project only"
    onPermProject: on('agent:perm-project'), // [project permissions] a project's level changed: { id, name, permissionMode | null }
    permissionMode: (mode) => ipcRenderer.invoke('agent:permission-mode', mode), // [bypass permissions]
    helpers: (mode) => ipcRenderer.invoke('agent:helpers', mode), // [subagents]
    preferFractions: (on) => ipcRenderer.invoke('agent:prefer-fractions', on), // [prefer fractions] /fractions
    stopHelper: (key) => ipcRenderer.invoke('agent:helper-stop', key), // [acting helpers]
    routines: { preview: (text) => ipcRenderer.invoke('chat:routine-preview', { text }), create: (spec) => ipcRenderer.invoke('chat:routine-create', spec) }, // [routines] "Schedule this" (renderer/chat-routines.js)
    tts: { status: () => ipcRenderer.invoke('tts:status'), choose: (answer) => ipcRenderer.invoke('tts:choose', answer), speak: (req) => ipcRenderer.invoke('tts:speak', req), cancel: (id) => ipcRenderer.send('tts:cancel', id), pageText: () => ipcRenderer.invoke('tts:page-text'), onEvent: (fn) => ipcRenderer.on('tts:event', (_e, p) => fn(p)) }, // [read aloud] the natural voice (renderer/read-aloud.js)
    dictation: { status: () => ipcRenderer.invoke('dictation:status'), transcribe: (bytes, format) => ipcRenderer.invoke('dictation:transcribe', bytes, format), onProgress: (fn) => ipcRenderer.on('dictation:progress', (_e, p) => fn(p)), live: { start: () => ipcRenderer.invoke('dictation:live-start'), audio: (pcm) => ipcRenderer.send('dictation:live-audio', pcm), stop: () => ipcRenderer.invoke('dictation:live-stop'), cancel: () => ipcRenderer.send('dictation:live-cancel'), onText: (fn) => ipcRenderer.on('dictation:live-text', (_e, p) => fn(p)) } }, // [dictation] voice input (renderer/dictation.js), live included
    offers: { get: () => ipcRenderer.invoke('offers:get'), act: (action, arg) => ipcRenderer.invoke('offers:act', action, arg) }, // the "New in Lumen" card (renderer/offer-card.js)
    getSettings: () => ipcRenderer.invoke('settings:get'),
    setModel: (id) => ipcRenderer.invoke('settings:set-model', id),
    setEffort: (level) => ipcRenderer.invoke('settings:set-effort', level),
    setLongMemory: (on) => ipcRenderer.invoke('settings:set-long-memory', on === true), // [long memory]
    onModelsUpdated: on('models-updated'), // the model was picked elsewhere (sidebar, Settings, another window): the page's picker follows at once
    openRouterModels: () => ipcRenderer.invoke('openrouter:models'),
    // Page only
    state: () => ipcRenderer.invoke('chatpage:state'),
    backToSidebar: () => ipcRenderer.send('chatpage:back'),
    home: () => ipcRenderer.send('chatpage:home'),
    openLink: (url) => ipcRenderer.send('chatpage:link', url),
  });
  contextBridge.exposeInMainWorld('lumenPrefs', {
    openSettingsPage: (section) => ipcRenderer.send('settings-page:open', section),
    get: () => ipcRenderer.invoke('prefs:ui'),
    onChange: on('prefs:ui'),
  });
  // The "/" menu (features/skills.js); no right-click "Run skill" here: that opens the sidebar.
  contextBridge.exposeInMainWorld('skillsApi', {
    menu: () => ipcRenderer.invoke('skills:menu'),
    context: (options) => ipcRenderer.invoke('skills:context', options),
    prepare: (request) => ipcRenderer.invoke('skills:prepare', request),
    draftFromChat: () => ipcRenderer.invoke('skills:draft-from-chat'),
    offerSave: (token) => ipcRenderer.invoke('skills:offer-save', token),
    offerUpdate: (token) => ipcRenderer.invoke('skills:offer-update', token),
    onChanged: on('skills:changed'),
  });
  contextBridge.exposeInMainWorld('lumenExtras', {
    usage: (refresh, cached) => ipcRenderer.invoke('usage:get', { refresh: Boolean(refresh), cached: Boolean(cached) }),
    openUsage: () => ipcRenderer.send('settings-page:open', 'usage'),
  });
}
