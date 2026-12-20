// [standing notes] What the user tells a project's chat to do from now on reaches every later reader, with no list of special words: the
// preferences tool is offered in any project chat (API and CLI engines) whatever the words; a note is in the project's instructions, said to
// win over the lines before it (a job template's "Upload the tailored copy"); a background run's one AI call (features/job-fit.js) gets the
// instructions, and a model that follows "use my base résumé" makes no copy (an older copy is not reused either); a resumed Codex or
// Antigravity thread gets the changed instructions on its next message. A different preference ("No" to relocation) travels the same way,
// and as a saved answer runs fill it themselves. Plus: a reply that ends "I haven't verified X" about the form is sent back to check it.
// Plain Node.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Agent } = require('../../src/ai/agent');
const prefs = require('../../src/ai/preferences');
const instr = require('../../src/ai/project-instructions');
const about = require('../../src/features/project-about');
const fit = require('../../src/features/job-fit');
const auto = require('../../src/features/automations');
const templates = require('../../src/features/project-templates');
const handoff = require('../../src/ai/handoff');
const word = require('../../src/word/docx');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const J = JSON.stringify;

const BASE_NOTE = 'Use my base résumé for every application; never a tailored copy';
const RELOCATION_NOTE = 'Always answer No to relocation questions';

(async () => {
  // ---- 1. The tool to keep it: in a project's chat whatever the words, on every engine; elsewhere the old gate stands.
  {
    const browser = { activeTab: () => null, tabById: () => null, listTabs: () => [], effectiveModel: (x) => x, aiOff: () => false, maxSteps: () => 0, effort: () => '', preferences: { forChat: () => ({}) }, memory: { isTemporary: () => false } };
    const agent = new Agent(browser, () => null, () => ({ model: 'codex:default' }));
    const chat = (text, settings) => { const m = [{ role: 'user', content: [{ type: 'text', text }] }]; m.settings = settings; return m; };
    for (const said of ['did I not tell you to use the base resumes', 'and no to relocation, every time', 'skip anything in Ohio']) {
      const m = chat(said, { model: 'codex:default', projectId: 'p1' });
      check(`a project's chat: "${said}" gets the tool (API and CLI engines)`, agent.preferencesOffered(m) && agent.cliPreferencesToolDefs(m).map((d) => d.name).join() === 'preferences');
    }
    const loose = chat('use the base resumes', { model: 'codex:default' });
    check('a chat in no project: the words still decide (unchanged)', !agent.preferencesOffered(loose) && agent.cliPreferencesToolDefs(loose).length === 0);
    check('…and "remember …" still gets it there', agent.preferencesOffered(chat('remember I like dark mode', { model: 'codex:default' })));
    check('a project chat with memory off: not offered', !agent.preferencesOffered(chat('use the base resumes', { projectId: 'p1', noMemory: true })));
    const temp = new Agent({ ...browser, memory: { isTemporary: () => true } }, () => null, () => ({}));
    check('a temporary chat: not offered', !temp.preferencesOffered(chat('use the base resumes', { projectId: 'p1' })));
  }

  // ---- 2. Kept in the project's instructions, and said to win over the template's defaults.
  const job = templates.byId('job-applications');
  const project = { id: 'p1', name: 'Co-op 2027', template: 'job-applications', instructions: prefs.withNote(prefs.withNote(job.instructions, BASE_NOTE), RELOCATION_NOTE) };
  const block = instr.block(project);
  check('both notes are in the block every chat of the project gets', block.includes(BASE_NOTE) && block.includes(RELOCATION_NOTE), block.slice(-400));
  check('…after the template\'s "Upload the tailored copy", and said to win over it', /Upload the tailored copy/.test(block) && block.indexOf('Upload the tailored copy') < block.indexOf(BASE_NOTE) && /what the user said since: where they differ from the lines before them, they win/.test(block), block.slice(0, 600));
  check('a project with no notes gets no such line', !/they win/.test(instr.block({ name: 'X', instructions: 'Cite in APA.' })));

  // ---- 3. A background run's AI call gets them; a model that follows the base-résumé note makes no copy.
  {
    const prompt = fit.promptFor({ posting: { title: 'ME Co-op', text: 'We use SolidWorks.' }, profile: { fields: { school: 'Northeastern' } }, resumeText: 'x', bullets: [{ id: 1, text: 'Designed a fixture.' }], instructions: block });
    check('the run\'s prompt has the notes', prompt.includes(BASE_NOTE) && prompt.includes(RELOCATION_NOTE) && /THE USER'S INSTRUCTIONS/.test(prompt), prompt.slice(0, 600));
    check('…and the model is told to follow them (no edits when they rule rewording out)', /instructions for their job search come first/.test(fit.SYSTEM) && /edits is \[\]/.test(fit.SYSTEM));
    check('no instructions: the prompt is as before', !/THE USER'S INSTRUCTIONS/.test(fit.promptFor({ posting: { title: 'ME Co-op', text: 'x' }, profile: {}, resumeText: 'x', bullets: [] })));

    const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const B = ['Designed a fixture in SolidWorks that cut setup time by 30% on the assembly line.', 'Wrote Python scripts to log test data from 12 load cells and plot the results.'];
    const p = (t) => `<w:p><w:pPr><w:pStyle w:val="ListBullet"/></w:pPr><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
    const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${B.map(p).join('')}<w:sectPr/></w:body></w:document>`;
    const files = {
      '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      'word/document.xml': doc,
    };
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-notes-')));
    try {
      const base = path.join(dir, 'Sam Lee resume.docx');
      fs.writeFileSync(base, word.buildZip(Object.entries(files).map(([name, text]) => ({ name, data: Buffer.from(text, 'utf8') }))));
      const tailored = path.join(dir, 'Tailored résumés');
      fs.mkdirSync(tailored);
      const posting = { title: 'ME Co-op', text: 'We use SolidWorks every day.' };
      const sent = [];
      // a stand-in model: it rewords a bullet unless the user's instructions rule that out
      const model = async ({ user }) => { sent.push(user); return /never a tailored copy/.test(user) ? { verdict: 'apply', reasons: [], edits: [] } : { verdict: 'apply', reasons: [], edits: [{ id: 1, text: 'Cut assembly-line setup time by 30% with a fixture designed in SolidWorks.' }] }; };
      const deps = { assess: model, tailoredDir: () => tailored };
      const plain = await fit.assess({ posting, profile: { resumePath: base }, company: 'Acme', role: 'ME Co-op' }, deps);
      check('without the note: a tailored copy, as before', plain.resume === path.join(tailored, 'Acme - ME Co-op.docx') && fs.existsSync(plain.resume) && plain.edits === 1, J(plain));
      const noted = await fit.assess({ posting, profile: { resumePath: base }, company: 'Acme', role: 'ME Co-op', instructions: block }, deps);
      check('with the note: the base goes in (no copy), and the copy made before is not reused', noted.resume === '' && !noted.reused && sent[1].includes(BASE_NOTE), J(noted));
      const other = await fit.assess({ posting, profile: { resumePath: base }, company: 'Beta', role: 'ME Co-op', instructions: block }, deps);
      check('…and no new .docx is made for the next posting', other.resume === '' && fs.readdirSync(tailored).join() === 'Acme - ME Co-op.docx', J(fs.readdirSync(tailored)));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  // ---- 4. A resumed Codex / Antigravity thread gets the changed instructions on its next message (it read the system prompt once).
  {
    const profile = auto.normalizeProfile({ name: 'Co-op', fields: { workAuth: 'Yes' } });
    const aboutBlock = about.block(profile);
    const before = `${instr.block({ ...project, instructions: job.instructions })}\n\n${aboutBlock}`;
    const after = `${block}\n\n${aboutBlock}`;
    const first = about.refreshFor(before, '', false);
    check('a new thread: nothing extra (the system prompt has it all)', first.text === '' && first.seen.includes('|'), J(first));
    const same = about.refreshFor(before, first.seen, true);
    check('a follow-up, nothing changed: nothing repeated', same.text === '' && same.seen === first.seen, J(same));
    const changed = about.refreshFor(after, first.seen, true);
    check('a note saved since: the instructions ride on the next message, the unchanged profile does not', changed.text.startsWith('<project_instructions>') && changed.text.includes(BASE_NOTE) && changed.text.includes(RELOCATION_NOTE) && !changed.text.includes('<about_user>'), changed.text.slice(0, 300));
    const legacy = about.refreshFor(after, first.seen.split('|')[0], true); // (a thread from before this release kept the profile's hash only)
    check('an older thread (profile hash only): the instructions once, not the profile again', legacy.text.includes(BASE_NOTE) && !legacy.text.includes('<about_user>'), legacy.text.slice(0, 200));
    check('no project, no profile: nothing', J(about.refreshFor('no project here', '', true)) === J({ text: '', seen: '' }));
  }

  // ---- 5. The other way to keep an answer: a saved answer, which a run fills itself (no AI call, no question back).
  {
    const r = about.remember(auto.normalizeProfile({ name: 'Co-op' }), { note: 'Are you willing to relocate?: No' }, { userText: 'and no to relocation, every time' });
    check('"No" to relocation saved as an answer', r.ok && r.patch?.answers?.some((a) => /relocate/i.test(a.question) && a.answer === 'No'), J(r));
    const prof = auto.normalizeProfile({ name: 'Co-op', ...r.patch });
    const field = { ref: 1, label: 'Would you be willing to relocate for this position?', tag: 'select', required: true, options: [{ value: '', text: 'Select', placeholder: true }, { value: 'y', text: 'Yes' }, { value: 'n', text: 'No' }] };
    const plan = auto.planFill([field], prof);
    check('a run answers the reworded question "No" without asking', plan.fills[0]?.option === 'n' && !plan.unknown.length, J(plan));
  }

  // ---- 6. "I haven't verified X" when X can be checked: sent back to check it.
  {
    const PG = 'I uploaded Evan_Mah_Resume_PG.docx to the résumé field and filled the remaining questions. I haven\'t verified whether it matches one of your base résumés.';
    const v = handoff.classify(PG, 'apply to this P&G job with my base resumes');
    check('the P&G reply is unfinished and sent back to verify', v.handoff && v.kind === 'unfinished' && v.verify === true, J(v));
    check('…with the verify follow-up', handoff.followupFor(v.kind, v) === handoff.FOLLOWUP_VERIFY && /check/i.test(handoff.FOLLOWUP_VERIFY), handoff.followupFor(v.kind, v));
    const essay = handoff.classify(`${'The market grew steadily across all regions. '.repeat(40)}I haven't verified the 2019 figure.`, 'summarize this report');
    check('a long answer with one unverified figure (not a form or file) is not a handoff', !essay.handoff, J(essay));
    const asked = handoff.classify('I haven\'t verified whether the file in the form is your base résumé. Should I replace it?', 'apply to this job');
    check('a reply that ends by asking is not sent back as unverified', !(asked.kind === 'unfinished' && asked.verify), J(asked));
  }

  if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
  console.log('\nall passed');
})().catch((err) => { console.error(err); process.exit(1); });
