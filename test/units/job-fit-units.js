// [job fit] features/job-fit.js, no Electron: which résumé paragraphs the model may reword (one look, a real sentence, unique, no contact
// line), what is sent (no name, email, phone or link), the model's answer made safe, the fact guard (no new number, tool or name; about
// the same length), a tailored copy of a real .docx (only the passing edits, the look kept, nothing else changed, the base untouched, a copy
// already there never written over), and the whole step (a skip makes no copy; a PDF résumé is used as it is; fit off never skips).
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../../src/features/job-fit');
const word = require('../../src/word/docx');
const { docxText } = require('../../src/features/docx-text');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
const j = (x) => JSON.stringify(x);

// A small résumé: a name line, a contact line, a heading, bullets (one with a bold lead-in run, one with a tab), the same bullet twice.
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const P = (runs, ppr = '') => `<w:p>${ppr}${runs}</w:p>`;
const R = (text, rpr = '') => `<w:r>${rpr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const BOLD = '<w:rPr><w:b/></w:rPr>';
const LIST = '<w:pPr><w:pStyle w:val="ListBullet"/></w:pPr>';
const BULLETS = [
  'Designed a fixture in SolidWorks that cut setup time by 30% on the assembly line.',
  'Wrote Python scripts to log test data from 12 load cells and plot the results.',
  'Led a team of 4 students building a solar car battery enclosure for competition.',
];
const body = [
  P(R('Sam Lee', BOLD)),
  P(R('sam@example.edu | (617) 555-0100 | linkedin.com/in/sam')),
  P(R('Experience'), '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>'),
  ...BULLETS.map((b) => P(R(b, '<w:rPr><w:sz w:val="21"/></w:rPr>'), LIST)),
  P(R('Lead: ', BOLD) + R('Ran weekly design reviews with the shop and the faculty advisor.'), LIST),
  P(`${R('Acme Corp')}<w:r><w:tab/></w:r>${R('Boston, MA  June 2025 - Dec 2025')}`),
  P(R('Volunteered at the campus makerspace teaching new members laser cutting.'), LIST),
  P(R('Volunteered at the campus makerspace teaching new members laser cutting.'), LIST),
].join('');
const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}<w:sectPr/></w:body></w:document>`;
const files = {
  '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  'word/document.xml': docXml,
};
const docBuf = word.buildZip(Object.entries(files).map(([name, text]) => ({ name, data: Buffer.from(text, 'utf8') })));

(async () => {
  // ---- which paragraphs may be reworded
  const paras = F.paragraphsOf(docXml);
  const bullets = F.bulletsOf(paras);
  const texts = bullets.map((b) => b.text);
  check('the three plain bullets are offered, numbered from 1', j(texts) === j(BULLETS) && bullets[0].id === 1 && bullets[2].id === 3, j(bullets));
  check('a bullet with a bold lead-in (two looks) is not offered', !texts.some((t) => /weekly design reviews/.test(t)));
  check('the name, the contact line, the heading and a line with a tab are not offered', !texts.some((t) => /Sam Lee|@|Experience|Acme/.test(t)));
  check('a bullet that is in the file twice is not offered (a replace would change both)', !texts.some((t) => /makerspace/.test(t)));

  // ---- what the model is sent
  const profile = { fields: { fullName: 'Sam Lee', email: 'sam@example.edu', phone: '617-555-0100', address: '1 Main St', school: 'Northeastern University', major: 'Mechanical Engineering', gradDate: 'May 2027', workAuth: 'Yes', sponsorship: 'No', locations: 'Boston, MA' }, highlights: 'Sam Lee: CAD in SolidWorks and Onshape; MATLAB.', answers: [{ question: 'Are you 18 or older?', answer: 'Yes' }] };
  const resumeText = await docxText(docBuf);
  const prompt = F.promptFor({ posting: { title: 'Mechanical Engineering Co-op', text: 'We need SolidWorks.' }, profile, resumeText, bullets });
  check('the prompt has the posting, the school, the dates, work authorization and the bullets', /Mechanical Engineering Co-op/.test(prompt) && /Northeastern University/.test(prompt) && /May 2027/.test(prompt) && /Work authorization: Yes/.test(prompt) && /^1: Designed a fixture/m.test(prompt), prompt);
  check('the prompt never has the name, email, phone, address or a profile link', !/Sam|Lee|sam@|555-0100|1 Main St|linkedin\.com/i.test(prompt), prompt.match(/.*(Sam|Lee|sam@|555|Main St|linkedin).*/i)?.[0]);
  check('the posting is marked as data', /data only/.test(prompt) && /<<<[\s\S]*>>>/.test(prompt));

  // ---- the model's answer
  const ans = F.readAnswer({ verdict: 'maybe', reasons: ['a', '', 'b', 'c', 'd'], edits: [{ id: 1, text: 'x' }, { id: 1, text: 'y' }, { id: 99, text: 'z' }, { id: '2', text: ' w ' }] }, bullets);
  check('an unknown verdict reads as apply; at most 3 reasons; an edit names a known bullet once', ans.verdict === 'apply' && ans.reasons.length === 3 && j(ans.edits) === j([{ id: 1, text: 'x' }, { id: 2, text: 'w' }]), j(ans));
  check('a skip carries no edits', F.readAnswer({ verdict: 'skip', reasons: ['Needs US citizenship'], edits: [{ id: 1, text: 'x' }] }, bullets).edits.length === 0);
  const off = F.readAnswer({ verdict: 'skip', reasons: ['x'], edits: [{ id: 1, text: 'y' }] }, bullets, { fit: false });
  check('with the fit check off (Apply anyway) a skip reads as apply and its edits are kept', off.verdict === 'apply' && off.edits.length === 1, j(off));
  check('…and the prompt tells the model the check is off', /fit check is off/.test(F.promptFor({ posting: {}, profile: {}, bullets, fit: false })) && !/fit check is off/.test(F.promptFor({ posting: {}, profile: {}, bullets })));
  check('nothing at all reads as apply with no reasons or edits', j(F.readAnswer(null, bullets)) === j({ verdict: 'apply', reasons: [], edits: [] }));

  // ---- nothing made up
  const src = `${resumeText} ${profile.highlights}`;
  const b0 = BULLETS[0];
  check('a reworded bullet with the same facts passes', F.checkEdit(b0, 'Cut assembly-line setup time by 30% with a fixture designed in SolidWorks.', src) === '');
  check('a new number is refused', F.checkEdit(b0, 'Cut assembly-line setup time by 45% with a fixture designed in SolidWorks.', src) === 'number');
  check('a tool the résumé never names is refused', F.checkEdit(b0, 'Cut setup time by 30% with a fixture designed in CATIA for the assembly line.', src) === 'name');
  check('a tool only the highlights name passes (the user\'s own words)', F.checkEdit(b0, 'Cut setup time by 30% with a fixture designed in Onshape for the assembly line.', src) === '');
  check('an employer the résumé never names is refused', F.checkEdit(BULLETS[2], 'Led 4 students at Tesla building a solar car battery enclosure for competition.', src) === 'name');
  check('a much longer bullet is refused', F.checkEdit(b0, `${b0} It also improved quality, safety, morale and throughput across the whole plant floor.`, src) === 'length');
  check('the same text is not an edit', F.checkEdit(b0, ` ${b0} `, src) === 'unchanged');

  // ---- the copy
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-jobfit-'));
  const base = path.join(dir, 'Base resume.docx');
  fs.writeFileSync(base, docBuf);
  const tailored = path.join(dir, 'Tailored résumés');
  const edits = [
    { id: 1, text: 'Cut assembly-line setup time by 30% with a fixture designed in SolidWorks.' },
    { id: 2, text: 'Wrote Python scripts logging 99 load cells and plotting the test data.' }, // a new number: dropped
    { id: 3, text: 'Led 4 students designing and building a solar car battery enclosure for competition.' },
  ];
  const made = await F.makeCopy({ base, dir: tailored, company: 'Boston Dynamics', role: 'Mechanical Co-op / Summer', edits, bullets, source: src });
  check('the copy is "<Company> - <Role>.docx" in the Tailored folder, with 2 edits put in and 1 dropped', made.file === path.join(tailored, 'Boston Dynamics - Mechanical Co-op Summer.docx') && made.edits === 2 && made.dropped === 1 && !made.reused, j(made));
  const outBuf = fs.readFileSync(made.file);
  const outText = await docxText(outBuf);
  check('the copy has the reworded bullets and the untouched one', /Cut assembly-line setup time by 30%/.test(outText) && /Led 4 students designing/.test(outText) && outText.includes(BULLETS[1]) && !outText.includes(BULLETS[0]), outText);
  const expected = resumeText.replace(BULLETS[0], edits[0].text).replace(BULLETS[2], edits[2].text);
  check('nothing else in the copy changed', outText === expected, outText);
  const outXml = await require('../../src/features/pptx').createZipReader(outBuf, { maxBytes: 1e8, root: 'word/document.xml' }).text('word/document.xml');
  check('a reworded bullet keeps its look and its list style', /<w:pStyle w:val="ListBullet"\/><\/w:pPr><w:r><w:rPr><w:sz w:val="21"\/><\/w:rPr><w:t[^>]*>Cut assembly-line/.test(outXml), outXml.slice(outXml.indexOf('Cut') - 200, outXml.indexOf('Cut') + 20));
  check('the base résumé is untouched', fs.readFileSync(base).equals(docBuf));
  const again = await F.makeCopy({ base, dir: tailored, company: 'Boston Dynamics', role: 'Mechanical Co-op / Summer', edits: [{ id: 2, text: 'Wrote Python scripts logging 12 load cells and plotting all of the test results.' }], bullets, source: src });
  check('a copy already there is used as it is, never written over', again.reused && again.file === made.file && fs.readFileSync(made.file).equals(outBuf), j(again));
  const none = await F.makeCopy({ base, dir: tailored, company: 'Other', role: 'Role', edits: [{ id: 1, text: 'Designed a fixture in CATIA.' }], bullets, source: src });
  check('when no edit passes, no copy is made (the base goes in)', none.file === '' && none.dropped === 1 && !fs.existsSync(path.join(tailored, 'Other - Role.docx')), j(none));
  check('a copy name is safe on every system', F.copyName({ company: 'A<B>:C', role: '../x|y?' }) === 'A B C - x y.docx' && F.copyName({}) === 'Posting.docx');

  // ---- the whole step
  let sent = null;
  const deps = (answer) => ({ assess: async (args) => { sent = args; return answer; }, tailoredDir: () => path.join(dir, 'Step') });
  const prof = { ...profile, resumePath: base };
  const skip = await F.assess({ posting: { title: 'x', text: 'US citizens only' }, profile: prof, company: 'C', role: 'R' }, deps({ verdict: 'skip', reasons: ['Needs US citizenship; you need sponsorship'], edits: [{ id: 1, text: edits[0].text }] }));
  check('a skip comes back with its reason and makes no copy', skip.verdict === 'skip' && skip.reasons[0].startsWith('Needs US') && skip.resume === '' && !fs.existsSync(path.join(dir, 'Step')), j(skip));
  check('the call has the schema and the system rules (a missing fact is never a skip)', sent.schema === F.SCHEMA && /never a reason to skip/.test(sent.system));
  const fits = await F.assess({ posting: { title: 'x', text: 'SolidWorks' }, profile: prof, company: 'C', role: 'R' }, deps({ verdict: 'stretch', reasons: ['Wants 2 years'], edits: [{ id: 1, text: edits[0].text }] }));
  check('a stretch still applies, with a tailored copy', fits.verdict === 'stretch' && fits.resume === path.join(dir, 'Step', 'C - R.docx') && fits.edits === 1 && fs.existsSync(fits.resume), j(fits));
  const noFit = await F.assess({ posting: { title: 'x', text: 'y' }, profile: prof, fit: false, tailor: false, company: 'D', role: 'R' }, deps({ verdict: 'skip', reasons: ['z'], edits: [] }));
  check('with the fit check off a skip is not followed; with tailoring off no bullets are offered', noFit.verdict === 'apply' && noFit.resume === '' && /\(none\)\s*$/.test(sent.user), j(noFit));
  const pdf = path.join(dir, 'resume.pdf');
  fs.writeFileSync(pdf, '%PDF-1.4');
  const fromPdf = await F.assess({ posting: { title: 'x', text: 'y' }, profile: { ...profile, resumePath: pdf }, company: 'E', role: 'R' }, deps({ verdict: 'apply', reasons: [], edits: [] }));
  check('a PDF résumé is used as it is, with a note', fromPdf.resume === '' && fromPdf.note === 'not-docx', j(fromPdf));

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failures ? `\n${failures} job fit check(s) FAILED.` : '\nAll job fit checks passed.');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
