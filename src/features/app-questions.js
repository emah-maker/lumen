// [obvious answers] What a job application's question is, so nobody asks the user what applying already answers. Pure (no Electron),
// unit-tested in test/units/app-questions-units.js; used by background runs (features/automations.js answerFor), the give-up detector
// (ai/handoff.js: a reply that asks one of these is sent back) and, in words, the chat's rules (features/project-about.js).
//   consent   only confirms the user wants to go through with the application: willing to interview or take an assessment, allow
//             reference or background checks, agree to the privacy notice or terms, certify the information is accurate, be contacted
//             about the application, do onboarding paperwork. Answered Yes (or the form's "I agree") without asking.
//   personal  the answer depends on the user (work authorization, sponsorship, relocation, relatives employed there, salary, start date,
//             criminal history, non-competes…): a saved answer, else the user. `topic` names it, so a reworded question finds the
//             saved answer (savedFor).
//   eeo       a voluntary demographic question: the user's saved choice, else the form's "decline to answer".
//   other     anything else.
'use strict';

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[‘’ʼ′]/g, "'").replace(/[^\p{L}\p{N}'%$]+/gu, ' ').replace(/\s+/g, ' ').trim();

// Demographic (EEO) questions (the same words as automations.js DEMOGRAPHIC).
const EEO = /\b(?:gender|sex|race|racial|ethnic\w*|hispanic|latin[oax]|veterans?|disab\w*|sexual orientation|transgender|pronouns?)\b/;
// A question about a fact of the user's life ("Have you ever…", "Do you have…", "Are you currently…"): never a consent.
const FACT = /^(?:have|has|had) you\b(?! (?:read|reviewed|seen)\b)|\bhave you (?:ever|previously|been)\b|^(?:do|does) you (?:currently )?(?:have|know|hold|possess)\b|^are you (?:currently |now )?(?:a |an )?(?:citizen|veteran|related|employed|bound|subject|party|at least|over|under|enrolled|a current|currently)\b/;
// What depends on the user. The first that matches names the topic. `company`: the answer is about one employer ("relatives employed
// by Acme"), so only a "No" saved for another employer holds for this one (a "Yes" names the place it is true of).
const PERSONAL = [
  { topic: 'relatives', company: true, re: /\b(?:relatives?|family members?|related to|immediate family|spouse|domestic partner|household members?|relationship with (?:an? |any )?(?:current |existing )?(?:employee|director|officer|member)|know (?:anyone|someone) (?:who )?(?:works?|is employed|currently works))\b/ },
  { topic: 'previousEmployer', company: true, re: /\b(?:previously (?:been )?(?:employed|worked)|(?:ever|before) (?:been )?(?:employed|worked) (?:by|for|at)|worked (?:for|at) .{0,40} (?:before|previously|in the past)|former (?:employee|intern|co ?op)|current employee of|currently employed (?:by|at) (?:us|this|the company))\b/ },
  { topic: 'sponsorship', re: /\bsponsor\w*|\bvisa\b|\bh ?1 ?b\b|\bopt\b|\bcpt\b/ },
  { topic: 'workAuth', re: /\b(?:authori[sz]ed to work|work authori[sz]ation|legally (?:authori[sz]ed|eligible|permitted|able) to work|eligible to work|right to work|employment eligibility|permitted to work)\b/ },
  { topic: 'citizenship', re: /\b(?:citizen\w*|export control\w*|itar|u ?s person|green card|permanent resident|lawful permanent)\b/ },
  { topic: 'clearance', re: /\bclearance\b/ },
  { topic: 'relocation', re: /\breloca\w*/ },
  { topic: 'salary', re: /\b(?:salary|compensation|pay (?:expectations?|rate|range|requirements?)|desired pay|expected pay|hourly rate|wages?|expected rate)\b/ },
  { topic: 'startDate', re: /\b(?:start date|available to start|when (?:can|could) you start|earliest (?:possible )?(?:start|date|availability)|availability date|date (?:you are|you're) available)\b/ },
  { topic: 'nonCompete', re: /\b(?:non ?compete|non ?solicitation|restrictive covenant|bound by (?:an? |any )?(?:agreement|contract|covenant)|agreement with (?:a |your )?(?:current|former|previous) employer)\b/ },
  { topic: 'criminal', re: /\b(?:convicted|convictions?|felon(?:y|ies)|misdemeanou?rs?|pleaded (?:guilty|no contest)|pending (?:criminal )?charges|criminal (?:record|history|offen[cs]es?|charges?))\b/ },
  { topic: 'age', re: /\b(?:at least (?:16|18|21)|(?:16|18|21) years|years of age|over (?:16|18|21)|your age|date of birth|birth ?date)\b/ },
  { topic: 'drugTest', re: /\b(?:drug|alcohol|substance) (?:tests?|testing|screen\w*)\b/ },
  { topic: 'travel', re: /\btravel\w*\b/ },
  { topic: 'schedule', re: /\b(?:nights?|weekends?|overtime|shifts?|on ?call|full ?time|part ?time|hours per week|\d+ hours)\b/ },
  { topic: 'onsite', re: /\b(?:on ?site|in (?:the )?office|in ?person|hybrid|remote|commute|reliably commute)\b/ },
  { topic: 'graduation', re: /\bgraduat\w*/ },
  { topic: 'gpa', re: /\bgpa\b|grade point/ },
];
// The ways a job application asks the user to confirm they want to go through with it.
const CHECKS = '(?:interviews?|interview process|assessments?|tests?|testing|evaluations?|exercises?|case stud(?:y|ies)|coding challenges?|skills? (?:tests?|assessments?)|aptitude|personality|background (?:checks?|screen\\w*|investigations?)|reference (?:checks?|calls?)|references|criminal (?:background|history) (?:checks?|screen\\w*)|employment (?:verification|history verification)|education (?:verification|check)|e ?verify|i ?9|verification of (?:my|the) information|onboarding|new hire (?:paperwork|forms?|documents?)|pre ?employment (?:paperwork|forms?|checks?|screen\\w*)|hiring process|selection process|recruit\\w* process|application process|interview(?:ing)? process)';
const CONSENT = [
  new RegExp(`\\b(?:willing|able|agree|prepared|open|consent|available|happy|comfortable) (?:to )?(?:participate in|take part in|complete|undergo|take|submit to|go through|attend|sit|provide|do|undertake|be part of|be subject to|allow|authori[sz]e|for)?(?:\\s*(?:a|an|the|any|all|our|their|its|my|this|these|required|necessary|possible|potential|further|additional|virtual|phone|video|online|take home|on ?site|pre ?employment|standard)\\b)*\\s*${CHECKS}`),
  new RegExp(`\\b(?:participate|take part) in (?:the |our |their |this |all |any )?(?:steps of (?:the |our |their )?)?${CHECKS}`),
  new RegExp(`\\b(?:authori[sz]e|consent to|agree to|permit|allow)\\b.{0,80}\\b(?:conduct|perform|run|obtain|verify|contact|check|complete|request)?.{0,40}${CHECKS}`),
  new RegExp(`\\b(?:consent to|agree to|authori[sz]e)\\b.{0,30}${CHECKS}`),
  /\b(?:agree|accept|acknowledge|consent|read|reviewed|understand|confirm)\b.{0,100}\b(?:privacy (?:notice|policy|statement|terms)|candidate (?:privacy|data)|applicant (?:privacy|data)|data (?:processing|protection|privacy)|personal (?:data|information) (?:processing|policy|notice)|gdpr|ccpa|terms (?:and|&) conditions|terms of (?:use|service)|the terms|these terms|application terms|disclosures?|notice to applicants|eeo (?:statement|policy)|equal (?:employment )?opportunity (?:statement|policy)|at ?will|e ?verify)\b/,
  /\b(?:certify|attest|affirm|declare|confirm|acknowledge|verify|represent|understand|agree)\b.{0,120}\b(?:true|accurate|correct|complete|truthful|honest)\b/,
  /\binformation (?:i have |i've |that i have |you have |you've )?(?:provided|given|submitted|entered|in this application)\b.{0,60}\b(?:true|accurate|correct|complete)\b/,
  /\b(?:falsification|misrepresentation|omission) of (?:information|facts)\b/,
  /\b(?:consent|agree|opt ?in|okay|ok|permission|authori[sz]e)\b.{0,60}\b(?:contact(?:ed|ing)?|reach(?:ed)? out|call(?:ed|s)?|e ?mail(?:ed|s)?|text(?:ed|s| messages?)?|sms|communications?|messages?|updates?|notifications?)\b.{0,80}\b(?:application|candidacy|opportunit\w*|position|role|job|hiring|recruit\w*|interview\w*)\b/,
  /\b(?:may|can) (?:we|the company|our team|a recruiter) (?:contact|reach|text|e ?mail|call|message) you\b/,
  /\b(?:receive|get) (?:text|sms|e ?mail|phone)? ?(?:messages?|communications?|updates?|notifications?|calls?) (?:about|regarding|related to|concerning) (?:this|my|your|the) (?:application|candidacy|position|role|job)\b/,
  /\b(?:complete|fill out|sign|provide|submit)\b.{0,40}\b(?:onboarding|new hire|employment eligibility verification|i ?9|tax forms?|w ?4)\b/,
  /\backnowledge\b.{0,80}\b(?:offer|employment|position|this role|the role)\b.{0,40}\b(?:contingent|conditional|subject to|at ?will|temporary|co ?op|internship)\b/,
  /\bemployment (?:is|will be) (?:at ?will|contingent|conditional)\b/,
  /\b(?:consent|agree|authori[sz]e|allow)\b.{0,80}\b(?:process\w*|stor\w*|retain\w*|retention|use|share|sharing|transfer\w*)\b.{0,60}\b(?:data|information|application|resume|cv)\b/,
];
// Opt-ins applying doesn't need: marketing, newsletters, job alerts, a talent community, future openings, sharing with others. Left unticked
// unless the user said yes (a saved answer).
const OPT_IN = /\b(?:marketing|newsletters?|promotional|talent (?:community|network|pool|pipeline)|job alerts?|new (?:jobs|openings|roles)|future (?:opportunit\w*|openings?|roles?|positions?|jobs?|vacancies)|other (?:roles|positions|jobs|openings)|partners?|third[- ]part(?:y|ies)|affiliates? for|share (?:my|your) (?:data|information|profile) with)\b/;
const NEGATIVE_FACT = /\b(?:unable|not able|cannot|can't|refuse|unwilling)\b/; // ("Is there any reason you would be unable to…": the user's call)

// -> { kind: 'consent'|'personal'|'eeo'|'other', topic, answer } (answer only for a consent: 'Yes')
function classify(question) {
  const t = norm(question);
  if (!t) return { kind: 'other', topic: '', answer: '' };
  if (EEO.test(t) && !/\beeo (?:statement|policy)\b|equal (?:employment )?opportunity (?:statement|policy)/.test(t)) return { kind: 'eeo', topic: 'eeo', answer: '' };
  if (OPT_IN.test(t)) return { kind: 'other', topic: 'optIn', answer: '' }; // (never ticked for the user)
  const personal = PERSONAL.find((p) => p.re.test(t));
  // A topic of the user's own wins, except a check they are asked to allow ("authorize a criminal background check" is a consent).
  const checkOnly = personal && ['criminal', 'previousEmployer'].includes(personal.topic) && new RegExp(`\\b(?:check|screen\\w*|verif\\w*|investigation|report)\\b`).test(t) && !FACT.test(t);
  if (!FACT.test(t) && !NEGATIVE_FACT.test(t) && (!personal || checkOnly) && CONSENT.some((re) => re.test(t))) return { kind: 'consent', topic: 'consent', answer: 'Yes' };
  if (personal) return { kind: 'personal', topic: personal.topic, answer: '' };
  return { kind: 'other', topic: '', answer: '' };
}
const isConsent = (question) => classify(question).kind === 'consent';

// The option that says yes to a consent: "Yes", "I agree", "I acknowledge", "I consent", "I certify", "I understand", "Accept".
const YES_OPTION = /^(?:yes|y|true|i (?:do )?(?:agree|accept|acknowledge|consent|certify|understand|confirm|attest|authori[sz]e)|agree|accept|acknowledged?|consent|i have read)\b/;
const NO_WORDS = /\b(?:no|not|don't|do not|decline|disagree|refuse|withdraw|unwilling)\b/;
function consentOption(options) {
  if (!Array.isArray(options)) return null;
  return options.find((o) => o && !o.placeholder && YES_OPTION.test(norm(o.text || o.value)) && !NO_WORDS.test(norm(o.text || o.value).replace(/^(?:yes|i agree)\b/, ''))) || null;
}

// "No", "None", "N/A", "Not applicable": an answer that says the thing is not so.
const SAYS_NO = /^(?:no|none|n a|na|not applicable|nope|false|i do not|i don't|i have not|i haven't)\b/;
// Words that turn a question around ("…without sponsorship?" asks the opposite of "…require sponsorship?").
const turns = (t) => (t.match(/\b(?:not|without|never|no longer|free of|n't)\b|\w+n't\b/g) || []).length % 2;

// A saved answer to the same question in other words: the one whose question has the same topic and the same sense. A topic about one
// employer carries only a "No". -> { question, answer } | null. Exact or close wordings are automations.js similarity's job; this is the rest.
function savedFor(question, answers) {
  const c = classify(question);
  if (c.kind !== 'personal' && c.kind !== 'eeo') return null;
  if (c.kind === 'eeo') return null; // (gender is not race: demographic questions match by their own wording only)
  const p = PERSONAL.find((x) => x.topic === c.topic);
  const t = norm(question);
  for (const a of Array.isArray(answers) ? answers : []) {
    if (!a?.question || !String(a.answer ?? '').trim()) continue;
    const s = classify(a.question);
    if (s.kind !== 'personal' || s.topic !== c.topic) continue;
    if (turns(norm(a.question)) !== turns(t)) continue;
    if (p.company && !SAYS_NO.test(norm(a.answer))) continue;
    return { question: a.question, answer: String(a.answer) };
  }
  return null;
}

// The questions a reply asks (sentences ending in "?"), for the give-up detector.
function questionsIn(text) {
  return String(text || '').split(/\n+|(?<=[.!?])\s+/).map((s) => s.replace(/^[\s>*\-•\d.)]+/, '').trim()).filter((s) => /\?\s*\**$/.test(s) && s.length >= 12);
}

// [base résumé] What the user's own words say about the résumé to upload: 'base' ("use my base résumé", "don't tailor it"), 'tailor' ("tailor my
// résumé for each one"), or ''. Only the user's typed words are read (agent.js recordTyped), never a page.
const RESUME_WORD = 'r[eé]sum[eé]s?|cvs?';
const SAYS_BASE = new RegExp(`\\b(?:use|upload|attach|submit|send|keep|stick (?:with|to)|go with|only)\\b[^.!?\\n]{0,30}\\b(?:base|master|original|regular|normal|main|untailored|un-tailored|own|actual|real)\\s+(?:${RESUME_WORD})(?![a-z])|\\b(?:base|master|original|untailored)\\s+(?:${RESUME_WORD})(?![a-z])[^.!?\\n]{0,20}\\b(?:only|please|for (?:all|every|each|these|them))\\b|\\b(?:don'?t|do not|no need to|stop|never|without) (?:\\w+ )?tailor(?:ing|ed)?\\b|\\bno tailor(?:ing|ed)\\b`, 'i');
const SAYS_TAILOR = new RegExp(`\\b(?:tailor|customi[sz]e)\\b[^.!?\\n]{0,30}\\b(?:${RESUME_WORD})(?![a-z])|\\b(?:use|upload) (?:a |the )?tailored (?:${RESUME_WORD}|copy|copies)\\b`, 'i');
const resumeSaid = (text) => { const t = String(text || ''); return SAYS_BASE.test(t) ? 'base' : SAYS_TAILOR.test(t) ? 'tailor' : ''; };
// The upload a 'base' choice refuses: a résumé (named so, or in a "Tailored résumés" folder, where Lumen's "Company - Role.docx" copies go;
// never a cover letter) that isn't the saved base file. `said` is the user's recent
// words, newest last (the latest that names a choice wins over the saved one); `saved` is {choice, path}. Returns the file, or null.
function notBaseResume(files, saved, said = [], same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase()) {
  const words = [...said].reverse().map(resumeSaid).find(Boolean);
  if (!saved?.path || (words || saved.choice) !== 'base') return null;
  const resume = (f) => /r[eé]sum[eé]|\bcv\b/i.test(String(f?.name || '')) || /[\\/][^\\/]*tailored[^\\/]*[\\/][^\\/]+$/i.test(String(f?.path || ''));
  return (files || []).find((f) => resume(f) && !/cover/i.test(String(f?.name || '')) && !same(f.path, saved.path)) || null;
}

module.exports = { resumeSaid, notBaseResume, classify, isConsent, consentOption, savedFor, questionsIn, PERSONAL, CONSENT };
