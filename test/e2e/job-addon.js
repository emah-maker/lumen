// [job add-on] Settings → AI → Projects → Job applications (jobAddon), in a real (invisible) window:
//  - a new profile has it off (decided once and written down): no Job applications template in the New project dialog, and
//    lumen://automations says it is off and offers Turn on, which turns it on;
//  - on: a Job applications project is made, the page offers the type, and a chat in it gets the applications tool and the job rules;
//  - off again: the project shows as a standard one (no template, profile or job rules; the type isn't offered), the chat gets no
//    applications tool, a save can't make a project a job one, and its instructions edited meanwhile keep the job rules in the store;
//  - on again: it is a job project as before, with the edit;
//  - a profile from before the setting (no decision written) that has a job project gets it on at the next launch.
// Hidden: LUMEN_TEST_BACKGROUND=1, a temp profile, the user's CLIs hidden; nothing is sent anywhere.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); } return v; };

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  const root = path.join(__dirname, '..', '..');
  const syntax = require('child_process').spawnSync(process.execPath, ['--check', path.join(root, 'src', 'main.js')]);
  if (syntax.status !== 0) { console.error(String(syntax.stderr)); process.exit(1); }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-job-addon-'));
  const missing = path.join(profile, 'no-such-cli');
  const settingsFile = path.join(profile, 'settings.json');
  const settingsNow = () => { try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { return {}; } };
  const launch = () => electron.launch({ args: [root], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });
  async function chatPage(app, ui) {
    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    const inPage = (code) => app.evaluate(async (_e, c) => {
      const t = global.__chatPage.tabs().find((x) => x.chat);
      if (!t) return null;
      try { return await global.__chatPage.contents(t.id).executeJavaScript(c, true); } catch (err) { return `ERROR ${err?.message || err}`; }
    }, code);
    await waitFor(async () => (await inPage('document.readyState')) === 'complete' && (await inPage("document.body.classList.contains('cp-booting')")) === false, 20000);
    return { inPage, api: (call, ...args) => inPage(`window.assistant.chats.${call}(...${JSON.stringify(args)})`) };
  }
  const setOn = (app, on) => app.evaluate((_e, v) => global.__settings.backend.set('jobAddon', v), on);
  // The chat's project settings and block, as a run would get them (a new chat in the project is the current one)
  const chatSide = (app) => app.evaluate(() => { const cid = global.__chats.id(); const s = global.__projectWorkspace.settingsFor(cid); return { applications: s.projectApplications === true, block: global.__projectWorkspace.blockFor(cid) || '' }; });

  let jobId = '';
  let app = await launch();
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await app.evaluate(() => global.__settings.backend.set('sidebarNewChat', false));
    const { inPage, api } = await chatPage(app, ui);

    // ---- a new profile: off
    const templates = await api('projectTemplates');
    check('new profile: the New project dialog has no Job applications template (the others are there)', Array.isArray(templates) && !templates.some((t) => t.id === 'job-applications') && templates.some((t) => t.id === 'coursework'), JSON.stringify(templates?.map((t) => t.id)));
    const s0 = (await waitFor(() => (settingsNow().jobAddonDecided === true ? settingsNow() : null), 5000)) || settingsNow(); // (settings.json is written a moment later)
    check('new profile: the add-on is off, decided once and written down', s0.jobAddon === false && s0.jobAddonDecided === true, JSON.stringify({ jobAddon: s0.jobAddon, decided: s0.jobAddonDecided }));
    const sneaky = await api('saveProject', { name: 'Sneaky', template: 'job-applications', folderMode: 'none' });
    check('off: a project saved with the job template is made a standard one', Boolean(sneaky?.id) && !sneaky.template && !sneaky.profileId, JSON.stringify(sneaky).slice(0, 200));

    // lumen://automations says it is off, and Turn on turns it on
    await app.evaluate(() => global.__automations.open());
    const pageTab = await waitFor(() => app.evaluate(() => global.__settings.tabs().find((x) => /automations\.html/.test(x.url))?.id || null));
    const inAuto = (code) => app.evaluate((_e, [id, c]) => global.__settings.contents(id).executeJavaScript(c, true), [pageTab, code]);
    check('off: lumen://automations says the add-on is off and offers Turn on (no list, no nav)', await waitFor(() => inAuto("Boolean(document.getElementById('addon-off') && document.getElementById('addon-on') && !document.getElementById('list-h') && document.getElementById('nav-list').hidden)")), await inAuto("document.getElementById('view')?.innerText"));
    await inAuto("document.getElementById('addon-on').click()");
    check('Turn on on that page turns the add-on on, and the page shows Automations', await waitFor(() => inAuto("Boolean(document.getElementById('describe') && !document.getElementById('addon-off') && !document.getElementById('nav-list').hidden)")) && (await waitFor(() => settingsNow().jobAddon === true, 5000)), JSON.stringify({ jobAddon: settingsNow().jobAddon }));
    await app.evaluate((_e, id) => global.__tabs?.close?.(id), pageTab).catch(() => {});

    // ---- on: a job project
    check('on: the New project dialog has Job applications', (await api('projectTemplates')).some((t) => t.id === 'job-applications'));
    const job = await api('saveProject', { name: 'Co-op hunt', template: 'job-applications', folderMode: 'none', instructions: '' });
    jobId = job?.id || '';
    check('on: a Job applications project is made, with its profile', job?.template === 'job-applications' && Boolean(job.profileId), JSON.stringify(job).slice(0, 200));
    const got = await api('project', jobId);
    check('on: its page says the job features are on', got?.jobs === true && got.project?.template === 'job-applications', JSON.stringify({ jobs: got?.jobs, t: got?.project?.template }));
    await api('newInProject', jobId);
    const onSide = await chatSide(app);
    check('on: a chat in it gets the applications tool and the job rules', onSide.applications && /applications tracker/.test(onSide.block), JSON.stringify(onSide).slice(0, 300));

    // ---- off again: shown as a standard project, nothing lost
    await setOn(app, false);
    const offGot = await api('project', jobId);
    check('off: the project shows as a standard one (no template, profile or job rules) and the page knows', offGot?.jobs === false && offGot.project?.template === '' && !offGot.project.profileId && !/applications tracker/.test(offGot.project.instructions || ''), JSON.stringify({ jobs: offGot?.jobs, p: offGot?.project }).slice(0, 300));
    const listed = await api('list');
    check('off: the project lists show it as a standard one', listed?.projects?.find((p) => p.id === jobId)?.template === '', JSON.stringify(listed?.projects?.find((p) => p.id === jobId)).slice(0, 200));
    const offSide = await chatSide(app);
    check('off: a chat in it gets no applications tool and no job rules', !offSide.applications && !/applications tracker/.test(offSide.block), JSON.stringify(offSide).slice(0, 300));
    const stored = await app.evaluate((_e, id) => global.__chats.store().projects().find((p) => p.id === id), jobId).catch(() => null);
    check('off: the store still has it as a job project with its profile', stored.template === 'job-applications' && Boolean(stored.profileId), JSON.stringify(stored).slice(0, 200));
    await api('saveProject', { id: jobId, name: 'Co-op hunt', instructions: 'Boston only.' });
    const typed = await api('saveProject', { id: sneaky.id, name: 'Sneaky', type: 'job-applications' });
    check('off: a project can\'t be switched to Job applications', !typed?.template, JSON.stringify(typed).slice(0, 200));
    // the page: no Job applications type choice, no menu item for it
    await waitFor(() => inPage(`Boolean(document.querySelector('.cp-pj-item[data-project="${jobId}"]'))`));
    await inPage(`document.querySelector('.cp-pj-item[data-project="${jobId}"] .cp-pj').click()`);
    await waitFor(() => inPage("Boolean(document.querySelector('#cp-project-page .pjp-tab[data-view=\"settings\"]'))"));
    const tabs = await inPage("[...document.querySelectorAll('#cp-project-page .pjp-tab')].map((b) => b.dataset.view)");
    check('off: the project page has no Applications or About you tab', Array.isArray(tabs) && !tabs.includes('jobs') && !tabs.includes('about') && tabs.includes('settings'), JSON.stringify(tabs));
    await inPage("document.querySelector('#cp-project-page .pjp-tab[data-view=\"settings\"]').click()");
    const offPage = await waitFor(() => inPage("(() => { const opts = [...document.querySelectorAll('#cp-project-page .pjp-type-opt')]; return opts.length ? { job: opts.some((b) => b.classList.contains('job')), n: opts.length } : null; })()"), 6000);
    check('off: the project page offers no Job applications type', offPage?.job === false && offPage.n >= 2, JSON.stringify(offPage));

    // ---- on again: as before, with the edit
    await setOn(app, true);
    const back = await api('project', jobId);
    check('on again: it is a Job applications project again, with its profile, the job rules and the edit made meanwhile', back?.project?.template === 'job-applications' && Boolean(back.project.profileId) && /Boston only\./.test(back.project.instructions) && /applications tracker/.test(back.project.instructions), JSON.stringify(back?.project).slice(0, 300));
    check('no page errors', errors.length === 0, errors.join(' | '));
  } catch (err) {
    check('the run finished', false, err?.stack || err);
  } finally {
    await app.close().catch(() => {});
  }

  // ---- a profile from before the setting, with a job project: on at the next launch
  const s = settingsNow();
  delete s.jobAddon; delete s.jobAddonDecided;
  fs.writeFileSync(settingsFile, JSON.stringify(s));
  app = await launch();
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');
    const { api } = await chatPage(app, ui);
    const templates = await api('projectTemplates');
    const s1 = settingsNow();
    check('an undecided profile with a job project gets the add-on on at its next launch', s1.jobAddon === true && s1.jobAddonDecided === true && templates.some((t) => t.id === 'job-applications'), JSON.stringify({ jobAddon: s1.jobAddon, decided: s1.jobAddonDecided }));
    check('…and its job project is shown as one', (await api('project', jobId))?.project?.template === 'job-applications');
  } catch (err) {
    check('the second launch finished', false, err?.stack || err);
  } finally {
    await app.close().catch(() => {});
  }
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
