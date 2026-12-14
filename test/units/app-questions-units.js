// [obvious answers] features/app-questions.js: which job-application questions only confirm the user wants to apply (answered Yes without
// asking), which depend on the user (a saved answer, matched even when reworded, else the user), and the demographic ones; plus how
// background runs (automations.js planFill) and the give-up detector (ai/handoff.js) use it. Real wordings from Workday, ADP, Greenhouse,
// iCIMS, Lever and Taleo forms. Plain Node.
const Q = require('../../src/features/app-questions');
const auto = require('../../src/features/automations');
const handoff = require('../../src/ai/handoff');
const about = require('../../src/features/project-about');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const J = JSON.stringify;

// ---- 1. Consent: applying already answers it.
const CONSENT = [
  ['ADP', 'Are you willing to participate in their hiring process, including interviews, reference checks, and a possible assessment?'],
  ['ADP', 'Are you willing to participate in our hiring process, including interviews, reference checks and a possible assessment?'],
  ['ADP', 'If offered employment, are you willing to complete new hire paperwork, including Form I-9?'],
  ['Workday', 'I certify that the information provided in this application is true and complete to the best of my knowledge.'],
  ['Workday', 'By checking this box, I acknowledge that I have read and agree to the Candidate Privacy Notice.'],
  ['Workday', 'Do you consent to a background check if an offer of employment is extended?'],
  ['Workday', 'Are you willing to undergo a pre-employment background check?'],
  ['Workday', 'Do you consent to a criminal background check as a condition of employment?'],
  ['Greenhouse', 'I have read and agree to the Applicant Privacy Policy.'],
  ['Greenhouse', 'By submitting this application, I agree that Acme may contact me by text message about my application.'],
  ['Greenhouse', 'I consent to Acme storing and processing my personal data for recruitment purposes.'],
  ['Greenhouse', 'Would you be willing to complete a take-home coding challenge?'],
  ['iCIMS', 'Do you agree to complete an online assessment as part of the application process?'],
  ['iCIMS', 'I authorize Acme to verify the information in my application, including contacting references and former employers.'],
  ['iCIMS', 'Do you understand that employment with Acme is at-will?'],
  ['Lever', 'Do you consent to being contacted about this application by email or phone?'],
  ['Workday (P&G, 2026-12-14)', "Have you read and do you consent to P&G's candidate privacy terms?"],
  ['Lever', 'Are you available for a video interview in the next two weeks?'],
  ['Taleo', 'I certify that all information I have provided is true and accurate, and I understand that falsification of information may result in disqualification.'],
  ['Taleo', 'I acknowledge that I have read and accept the Terms and Conditions.'],
  ['Taleo', 'Are you willing to provide references upon request?'],
];
for (const [ats, q] of CONSENT) {
  const c = Q.classify(q);
  check(`consent (${ats}): ${q.slice(0, 70)}`, c.kind === 'consent' && c.answer === 'Yes', J(c));
}

// ---- 2. Personal: the user's own answer (saved, else asked).
const PERSONAL = [
  ['ADP', 'Do you have relatives employed by Penn Engineering?', 'relatives'],
  ['Workday', 'Are any of your family members currently employed by Acme or its subsidiaries?', 'relatives'],
  ['Greenhouse', 'Do you know anyone who currently works at Acme?', 'relatives'],
  ['Workday', 'Will you now or in the future require sponsorship for employment visa status (e.g., H-1B visa status)?', 'sponsorship'],
  ['Greenhouse', 'Are you legally authorized to work in the United States?', 'workAuth'],
  ['iCIMS', 'Are you willing to relocate for this position?', 'relocation'],
  ['Lever', 'What are your salary expectations?', 'salary'],
  ['Taleo', 'Have you ever been convicted of a felony?', 'criminal'],
  ['Taleo', 'Have you ever been convicted of a crime? A conviction will not necessarily disqualify you; we conduct background checks.', 'criminal'],
  ['Workday', 'Are you subject to a non-compete or non-solicitation agreement with your current or former employer?', 'nonCompete'],
  ['iCIMS', 'Are you at least 18 years of age?', 'age'],
  ['Lever', 'Are you willing to travel up to 25% of the time?', 'travel'],
  ['Workday', 'Have you previously worked for Acme as an employee or contractor?', 'previousEmployer'],
  ['iCIMS', 'If selected, are you willing to submit to a background check and drug screening?', 'drugTest'], // (a drug screen is the user's call)
  ['Greenhouse', 'What is your earliest available start date?', 'startDate'],
  ['ADP', 'Are you able to reliably commute to our Danboro, PA office?', 'onsite'],
];
for (const [ats, q, topic] of PERSONAL) {
  const c = Q.classify(q);
  check(`personal (${ats}, ${topic}): ${q.slice(0, 60)}`, c.kind === 'personal' && c.topic === topic && !c.answer, J(c));
}
for (const q of ['What is your gender?', 'Are you Hispanic or Latino?', 'Veteran Status', 'Disability status (Form CC-305)', 'Race/Ethnicity']) {
  check(`eeo: ${q}`, Q.classify(q).kind === 'eeo', J(Q.classify(q)));
}
// Opt-ins applying doesn't need: never ticked for the user.
for (const q of ['Can we contact you about future opportunities?', 'Join our talent community to receive job alerts', 'I agree to receive marketing communications from Acme', 'Yes, send me SMS alerts about new jobs', 'I consent to Acme sharing my data with partners for marketing purposes', 'Sign up for our newsletter']) {
  check(`opt-in, not a consent: ${q}`, Q.classify(q).kind !== 'consent', J(Q.classify(q)));
}
check('other: a long answer is not a consent', Q.classify('Why do you want to work at Acme?').kind === 'other');
check('other: "how did you hear" is not a consent', Q.classify('How did you hear about this position?').kind === 'other');
check('not a consent: "any reason you would be unable to pass a background check?"', Q.classify('Is there any reason you would be unable to pass a background check?').kind !== 'consent');
check('the EEO policy statement is a consent, not a demographic question', Q.classify('I acknowledge that I have read the Equal Employment Opportunity statement.').kind === 'consent');

// ---- 3. A saved answer to the same question in other words.
const saved = [
  { question: 'Do you have relatives employed by Penn Engineering?', answer: 'No' },
  { question: 'Will you now or in the future require sponsorship?', answer: 'No' },
  { question: 'Are you willing to relocate?', answer: 'Yes, anywhere in the US' },
  { question: 'Have you ever been convicted of a felony?', answer: 'No' },
];
check('relatives, reworded, another employer: the saved No', Q.savedFor('Are any of your family members currently employed by Acme or its affiliates?', saved)?.answer === 'No');
check('relatives at one employer: a saved Yes is not carried to another', Q.savedFor('Do you have relatives working at Acme?', [{ question: 'Do you have relatives employed by Boeing?', answer: 'Yes, my father' }]) === null);
check('sponsorship reworded: the saved No', Q.savedFor('Do you require visa sponsorship to work for us?', saved)?.answer === 'No');
check('sponsorship turned around ("without"): not the saved No', Q.savedFor('Are you able to work without sponsorship?', saved) === null);
check('relocation reworded', /anywhere/.test(Q.savedFor('Would you consider relocating for this role?', saved)?.answer || ''));
check('criminal history reworded', Q.savedFor('Have you been convicted of a misdemeanor or felony in the last 7 years?', saved)?.answer === 'No');
check('no saved answer on the topic: null', Q.savedFor('What are your salary expectations?', saved) === null);
check('a consent never reads saved answers', Q.savedFor('Are you willing to interview?', saved) === null);

// ---- 4. Options: "I agree" and "Yes" are yes; "I do not agree" never.
const pick = (texts) => Q.consentOption(texts.map((t, i) => ({ value: `v${i}`, text: t })))?.text || null;
check('consent option: Yes', pick(['Select One', 'Yes', 'No']) === 'Yes');
check('consent option: I agree, not I do not agree', pick(['I do not agree', 'I agree']) === 'I agree');
check('consent option: I acknowledge', pick(['I acknowledge', 'I decline']) === 'I acknowledge');
check('consent option: none', pick(['Maybe', 'Not sure']) === null);

// ---- 5. Background runs fill them (automations.js planFill), and say so (source "assumed").
const profile = auto.normalizeProfile({ fields: { fullName: 'Sam Lee', email: 'sam@example.com', workAuth: 'Yes' }, answers: saved });
const fields = [
  { ref: 1, label: 'Are you willing to participate in our hiring process, including interviews, reference checks and a possible assessment?', tag: 'select', required: true, options: [{ value: '', text: 'Select One', placeholder: true }, { value: 'y', text: 'Yes' }, { value: 'n', text: 'No' }] },
  { ref: 2, label: 'I have read and agree to the Candidate Privacy Notice', type: 'checkbox', tag: 'input', required: true },
  { ref: 3, label: 'I acknowledge that I have read the Privacy Notice', type: 'radio', tag: 'input', required: true, options: [{ value: 'a', text: 'I agree' }, { value: 'b', text: 'I do not agree' }] },
  { ref: 4, label: 'Are any of your family members currently employed by Acme?', tag: 'select', required: true, options: [{ value: 'y', text: 'Yes' }, { value: 'n', text: 'No' }] },
  { ref: 5, label: 'Gender', tag: 'select', required: true, options: [{ value: 'm', text: 'Male' }, { value: 'f', text: 'Female' }, { value: 'd', text: 'I don\'t wish to answer' }] },
  { ref: 6, label: 'What are your salary expectations?', tag: 'input', type: 'text', required: true },
  { ref: 7, label: 'Have you ever been convicted of a crime?', tag: 'select', required: true, options: [{ value: 'y', text: 'Yes' }, { value: 'n', text: 'No' }] },
  { ref: 8, label: 'Do you consent to being contacted about this application?', tag: 'input', type: 'text', required: true }, // (a box to type in: not guessed)
];
const plan = auto.planFill(fields, profile);
const by = (ref) => plan.fills.find((f) => f.ref === ref);
check('run: willing to interview -> Yes, answered for the user', by(1)?.option === 'y' && by(1)?.source === 'assumed', J(by(1)));
check('run: privacy checkbox ticked', by(2)?.checked === true && by(2)?.source === 'assumed', J(by(2)));
check('run: "I agree" radio', by(3)?.option === 'a', J(by(3)));
check('run: relatives reworded -> the saved No', by(4)?.option === 'n' && by(4)?.source === 'answer', J(by(4)));
check('run: gender with no saved answer -> the form\'s decline option', by(5)?.option === 'd' && by(5)?.source === 'decline', J(by(5)));
check('run: criminal reworded -> the saved No', by(7)?.option === 'n', J(by(7)));
check('run: salary with nothing saved -> the user', plan.unknown.some((u) => u.ref === 6), J(plan.unknown));
check('run: a consent box to type in -> the user', plan.unknown.some((u) => u.ref === 8), J(plan.unknown));
const ask = auto.normalizeProfile({ demographics: 'ask', answers: [] });
check('run: demographics "ask me" still asks', auto.planFill([fields[4]], ask).unknown.length === 1);
check('preview keeps the source, so the review says what was answered for the user', auto.preview(plan).some((r) => r.source === 'assumed'));

// Opt-in boxes stay unticked; personal facts are never guessed.
const optPlan = auto.planFill([
  { ref: 'o1', label: 'Join our talent community to receive job alerts', type: 'checkbox', tag: 'input' },
  { ref: 'o2', label: 'Text me updates about new jobs (SMS)', type: 'checkbox', tag: 'input' },
  { ref: 'p1', label: 'Are you legally authorized to work in the United States?', tag: 'select', required: true, options: [{ value: 'y', text: 'Yes' }, { value: 'n', text: 'No' }] },
  { ref: 'p2', label: 'Will you require sponsorship?', tag: 'select', required: true, options: [{ value: 'y', text: 'Yes' }, { value: 'n', text: 'No' }] },
  { ref: 'p3', label: 'Earliest start date', tag: 'input', type: 'text', required: true },
  { ref: 'p4', label: 'Do you have relatives working at Acme?', tag: 'select', required: true, options: [{ value: 'y', text: 'Yes' }, { value: 'n', text: 'No' }] },
], auto.normalizeProfile({ fields: { fullName: 'Sam Lee' }, answers: [] }));
check('run: marketing / SMS opt-ins left unticked', !optPlan.fills.some((x) => x.ref === 'o1' || x.ref === 'o2'), J(optPlan.fills));
check('run: with nothing saved, work authorization, sponsorship, start date and relatives all go to the user (never guessed)', ['p1', 'p2', 'p3', 'p4'].every((r) => optPlan.unknown.some((u) => u.ref === r)) && !optPlan.fills.length, J(optPlan));

// ---- 6. The give-up detector sends such a question back to the AI.
const ADP_REPLY = 'Saved and entered No for relatives at PennEngineering. Are you willing to participate in their hiring process, including interviews, reference checks, and a possible assessment?';
const asked = handoff.classify(ADP_REPLY, 'yes');
check('handoff: the ADP question from 2026-12-14 is sent back', asked.handoff && asked.kind === 'obvious', J(asked));
const told = handoff.classify(ADP_REPLY, 'fill out this application');
check('handoff: after "fill out this application" it is the user-authority follow-up, with the saved-answers / one-ask / summary lines', told.handoff && told.kind === 'contradicts' && /all of it in one message/.test(handoff.followupFor(told.kind, told)) && /final summary/.test(handoff.followupFor(told.kind, told)), J(told));
check('handoff: its follow-up says to answer it and list it at the end', /answer (?:them|those|it)[^.]*yourself/i.test(handoff.followupFor('obvious')) && /summary/i.test(handoff.followupFor('obvious')));
const mixed = handoff.classify('I filled everything else. Two things left:\n1. Are you legally authorized to work in the US?\n2. Do you agree to the candidate privacy notice?', 'apply to this job');
check('handoff: a consent asked with a real question is sent back too', mixed.handoff && mixed.kind === 'obvious', J(mixed));
const pg = handoff.classify("Have you read and do you consent to P&G's candidate privacy terms? Workday requires that confirmation before the review page.", 'yes');
check('handoff: the P&G privacy question (Codex, Workday, 2026-12-14) is sent back', pg.handoff && pg.kind === 'obvious', J(pg));
// Mid-application progress is not a stop (CHA iCIMS, 0.5.144, 2026-12-14: "it also doesn't keep going").
const cha = handoff.classify('I created your CHA iCIMS account using Google sign-in with sam@example.com. No separate password was needed. The internship application is now at Step 2, Candidate Profile, and is still unsubmitted.', 'apply to this internship');
check('handoff: "now at Step 2 … still unsubmitted" carries on', cha.handoff && cha.kind === 'unfinished' && cha.step === true, J(cha));
check('handoff: its follow-up says to go through every step to the final Submit, never making up personal facts', /every step/.test(handoff.followupFor(cha.kind, cha)) && /final Submit/.test(handoff.followupFor(cha.kind, cha)) && /Never make up my personal facts/.test(handoff.followupFor(cha.kind, cha)));
check('handoff: waiting on the review page is a real stop', !handoff.classify('Everything is filled and the application is on the review page, not submitted yet. Tell me to submit when you are ready.', 'apply').handoff);
check('handoff: a step that needs the user\'s sign-in is not "carry on"', handoff.classify('The application is at step 4 of 5 and still unsubmitted: please sign in to Workday, I need your sign-in.', 'apply').kind !== 'unfinished');
const real = handoff.classify('I filled everything I could. Two things are not saved yet:\n1. Are you legally authorized to work in the US?\n2. What are your salary expectations?', 'apply to this job');
check('handoff: only real questions: left alone', !real.handoff, J(real));
const submit = handoff.classify('Everything is filled, including the privacy notice. Want me to submit the application?', 'apply');
check('handoff: asking before Submit is left alone', !submit.handoff, J(submit));

// ---- 7. The chat's rules say all this (features/project-about.js).
const block = about.block(auto.normalizeProfile({ fields: { fullName: 'Sam Lee' } }));
check('rules: consent questions answered without asking', /willing to interview/i.test(block) && /without asking/i.test(block), block.slice(0, 1500));
check('rules: reworded saved answers count', /words it differently/i.test(block));
check('rules: what was answered goes in the final summary', /final (?:message|summary)/i.test(block));
check('rules: demographics default to decline when nothing is saved', /decline/i.test(block));

// ---- 8. An older job project's rules ("leave anything legal to the user") read as today's.
const T = require('../../src/features/project-templates');
const old = 'My own rule.\n\n- Leave questions about gender, race, veteran or disability status, salary, and anything legal to the user.';
check('older project rules: the legal line is today\'s', !/anything legal/.test(T.upToDate(old)) && /applying already answers/.test(T.upToDate(old)) && /My own rule/.test(T.upToDate(old)));
const pi = require('../../src/ai/project-instructions').block({ name: 'Jobs', template: 'job-applications', instructions: old });
check('older project rules: the chat gets today\'s line', /applying already answers/.test(pi) && !/anything legal/.test(pi), pi);
const job = T.byId('job-applications');
check('older project switched back to standard: the job rules still come out', T.withoutInstructions(job.instructions.replace(/^- Answer what applying[^\n]*/m, '- Leave questions about gender, race, veteran or disability status, salary, and anything legal to the user.'), job) === '');

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
