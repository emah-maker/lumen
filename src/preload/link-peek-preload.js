// Link Peek's frame (renderer/link-peek.html): where to draw the card, and the buttons' words in the user's language, come from
// features/link-peek.js with each peek (a sync call from here would run before the view has its address, which the IPC gate refuses);
// the only call back is a button's action.
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = new Set(['peek:show', 'peek:layout', 'peek:info', 'peek:hide']);
contextBridge.exposeInMainWorld('linkPeek', {
  on: (channel, callback) => { if (CHANNELS.has(channel)) ipcRenderer.on(channel, (_e, info) => callback(info || {})); },
  act: (action) => ipcRenderer.send('peek:act', String(action)),
});
