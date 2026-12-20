// Asking the chat to read aloud (src/ai/read-aloud-command.js), pure Node: the messages that are only a command, the requests that
// also ask for it, and the many that look alike but are ordinary messages for the AI.
const C = require('../../src/ai/read-aloud-command');

let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`);
};
const kind = (t) => C.parse(t)?.kind || null;

// ---- commands that read the last reply
for (const t of ['read it aloud', 'Read it aloud.', 'read that out loud', 'Read this to me', 'read the answer aloud', 'read the reply out loud', 'read the last message aloud',
  'read your answer to me', 'read aloud', 'read out loud', 'Please read it out loud', 'can you read that aloud?', 'could you please read it to me', 'ok read the response aloud', 'read it back to me',
  'read that out loud to me', 'speak it aloud', 'say that out loud', 'read me the answer', 'read aloud please', "read what you just wrote out loud", 'READ IT ALOUD!!', 'go ahead and read it aloud', 'I want you to read that aloud']) {
  check(`reply command: "${t}"`, kind(t) === 'reply', JSON.stringify(C.parse(t)));
}
// ---- commands that read the page
for (const t of ['read the page aloud', 'read this article out loud', 'read the article to me', 'read this page to me', 'read the current page out loud', 'read me the article', 'read aloud the page', 'Please read this tab aloud', 'read the page I\'m on aloud']) {
  check(`page command: "${t}"`, kind(t) === 'page', JSON.stringify(C.parse(t)));
}
// ---- stop
for (const t of ['stop reading', 'Stop reading aloud.', 'stop talking', 'cancel the reading', 'stop the audio']) check(`explicit stop: "${t}"`, C.parse(t)?.kind === 'stop' && C.parse(t).explicit === true, JSON.stringify(C.parse(t)));
for (const t of ['stop', 'Stop!', 'stop it', 'be quiet']) check(`bare stop: "${t}"`, C.parse(t)?.kind === 'stop' && C.parse(t).explicit === false, JSON.stringify(C.parse(t)));

// ---- ordinary messages that look alike: not commands
for (const t of ['read this article and tell me what it says', 'read the page and summarize it', 'how do I read a file aloud in Python?', 'read it aloud in a British accent and then explain the grammar',
  'what does read aloud do', 'can you read this PDF', 'read the answer carefully and check my work', 'why does it read out loud so slowly', 'write a function that reads text aloud', 'stop the build', 'stop using bullet points',
  'please read the page', 'read the answer', 'tell me out loud', '', '   ', 'read it', 'read', 'read aloud the first three paragraphs of chapter two and compare them to the second', 'stop reading my emails and summarize them']) {
  check(`not a command: "${t}"`, C.parse(t) === null, JSON.stringify(C.parse(t)));
}

// ---- requests that also ask for it
for (const t of ['summarize this page and read it to me', 'Summarize this page and read your answer aloud', 'what is the capital of France, and read it out loud', 'explain recursion then read it aloud',
  'translate this to French and read the translation aloud', 'give me a short summary of this article and read the summary to me', 'tell me a joke, read it out loud please', 'List the top three stories and then read them aloud',
  'summarize the thread. read it aloud', 'summarize the thread, read aloud']) {
  check(`asks for it: "${t}"`, C.wantsReadAloud(t) === true, t);
}
for (const t of ['summarize this page', 'how do I make my app read it aloud', 'read this article and tell me what it says', 'read it aloud', 'stop reading', 'write a script that reads files aloud',
  'what is text to speech', 'read it to me later', 'and read', '', 'please read the report and email me a summary', 'summarize this and read about it']) {
  check(`does not ask for it: "${t}"`, C.wantsReadAloud(t) === false, t);
}
check('a command is not also "wants read aloud" (it is not sent to the AI)', C.wantsReadAloud('read it aloud') === false);
check('a very long message is never a command', C.parse(`read it aloud ${'x'.repeat(200)}`) === null);

process.exit(failures ? 1 : 0);
