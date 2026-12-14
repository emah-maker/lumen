// [base résumé] "Use my base résumé": the user's words are read (features/app-questions.js resumeSaid), kept on the project's profile
// (automations.js normalizeProfile), said in the About-you block, followed by background runs (test/e2e/job-fit.js) and by the upload
// guard (notBaseResume: a tailored résumé is refused, the base passes); a reply that ends "I haven't verified whether it matches one of your
// base résumés" is sent back to check (ai/handoff.js). Without the instruction, tailoring is unchanged. Plain Node.
const Q = require('../../src/features/app-questions');
const auto = require('../../src/features/automations');
const about = require('../../src/features/project-about');
const handoff = require('../../src/ai/handoff');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const J = JSON.stringify;

// ---- 1. What the user's words say.
const BASE = [
  'use my base resume',
  'use my base resumes',
  'did I not tell you to use the base resumes',
  'Use the master résumé for all of these',
  'dont tailor it',
  "Don't tailor my resume, just apply",
  'upload my original CV',
  'just upload my regular resume please',
];
for (const t of BASE) check(`"${t}" says base`, Q.resumeSaid(t) === 'base', Q.resumeSaid(t));
const TAILOR = ['Please tailor my resume for each one', 'customize the résumé for every posting', 'use a tailored resume'];
for (const t of TAILOR) check(`"${t}" says tailor`, Q.resumeSaid(t) === 'tailor', Q.resumeSaid(t));
const NEITHER = ['apply to these 5 jobs', 'résumé tips for co-op interviews', 'fill out this application', 'where is my resume saved?', ''];
for (const t of NEITHER) check(`"${t}" says nothing about it`, Q.resumeSaid(t) === '', Q.resumeSaid(t));

// ---- 2. Kept on the profile.
check('a profile keeps "base"', auto.normalizeProfile({ name: 'P', resume: 'base' }).resume === 'base');
check('a profile without it tailors (the default, unchanged)', auto.normalizeProfile({ name: 'P' }).resume === 'tailor');
check('an unknown value is the default', auto.normalizeProfile({ name: 'P', resume: 'x' }).resume === 'tailor');

// ---- 3. The About-you block says it only when chosen, and keeps the saved answers within its budget.
const prof = { resumePath: 'C:\\Users\\sam\\Resumes\\Sam Lee resume.docx', fields: { firstName: 'Sam' }, answers: [{ question: 'Are you willing to relocate?', answer: 'Yes' }] };
const withBase = about.block({ ...prof, resume: 'base' }, { tailored: 'C:\\Jobs\\Tailored résumés' });
const without = about.block({ ...prof, resume: 'tailor' }, { tailored: 'C:\\Jobs\\Tailored résumés' });
check('the block tells the AI to upload the base file and make no tailored copy', /use their base résumé/.test(withBase) && /never a tailored copy/.test(withBase) && /remove it and upload the base/.test(withBase), withBase);
check('…and the base path is in it', withBase.includes('Sam Lee resume.docx'), withBase);
check('without the choice there is no such line', !/use their base résumé/.test(without), without);
check('the saved answer still fits', /willing to relocate/i.test(withBase) && withBase.length <= 3000, withBase.length);

// ---- 4. The upload guard.
const saved = { choice: 'base', path: prof.resumePath };
const tailoredPG = { name: 'Evan_Mah_Resume_PG.docx', path: 'C:\\Jobs\\Tailored résumés\\Evan_Mah_Resume_PG.docx' };
const baseFile = { name: 'Sam Lee resume.docx', path: prof.resumePath };
check('the P&G case: a tailored résumé is refused when the user said base', Q.notBaseResume([tailoredPG], saved)?.name === 'Evan_Mah_Resume_PG.docx');
check('Lumen\'s own copy ("Company - Role.docx" in Tailored résumés) is refused too', Q.notBaseResume([{ name: 'Company2 - ME Co-op 2.docx', path: 'C:\\Jobs\\Co-op 2027\\Tailored résumés\\Company2 - ME Co-op 2.docx' }], saved)?.name === 'Company2 - ME Co-op 2.docx');
check('the base résumé passes',Q.notBaseResume([baseFile], saved) === null);
check('the base passes when the path differs only in case', Q.notBaseResume([{ ...baseFile, path: baseFile.path.toUpperCase() }], saved) === null);
check('a cover letter or a transcript passes', Q.notBaseResume([{ name: 'Cover letter - P&G.docx', path: 'C:\\x\\c.docx' }, { name: 'Transcript.pdf', path: 'C:\\x\\t.pdf' }], saved) === null);
check('the user\'s words in this chat win: "base" said now, profile still tailor', Q.notBaseResume([tailoredPG], { choice: 'tailor', path: prof.resumePath }, ['apply to these', 'use my base resumes'])?.name === tailoredPG.name);
check('…and "tailor it" said now lets the tailored copy in', Q.notBaseResume([tailoredPG], saved, ['use my base resume', 'actually, tailor my resume for this one']) === null);
check('without the instruction a tailored copy goes in as before', Q.notBaseResume([tailoredPG], { choice: 'tailor', path: prof.resumePath }, ['apply to these 5 jobs']) === null);
check('no saved base file: nothing to compare, nothing refused', Q.notBaseResume([tailoredPG], { choice: 'base', path: '' }) === null);

// ---- 5. "I haven't verified X" when X can be checked: sent back to check it.
const PG = 'I uploaded Evan_Mah_Resume_PG.docx to the résumé field and filled the remaining questions. I haven\'t verified whether it matches one of your base résumés.';
const v = handoff.classify(PG, 'apply to this P&G job with my base resumes');
check('the P&G reply is unfinished and sent back to verify', v.handoff && v.kind === 'unfinished' && v.verify === true, J(v));
check('…with the verify follow-up', handoff.followupFor(v.kind, v) === handoff.FOLLOWUP_VERIFY && /check/i.test(handoff.FOLLOWUP_VERIFY), handoff.followupFor(v.kind, v));
const essay = handoff.classify(`${'The market grew steadily across all regions. '.repeat(40)}I haven't verified the 2019 figure.`, 'summarize this report');
check('a long answer with one unverified figure (not a form or file) is not a handoff', !essay.handoff, J(essay));
const asked = handoff.classify('I haven\'t verified whether the file in the form is your base résumé. Should I replace it?', 'apply to this job');
check('a reply that ends by asking is not sent back as unverified', !(asked.kind === 'unfinished' && asked.verify), J(asked));

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
