// The real-site side of the browser-control benchmark (scripts/measure/real-model-bench.js --real): everyday asks on public pages that do not
// change from run to run, read-only. Two of the sites are made for automation practice (books.toscrape.com and quotes.toscrape.com, both
// static; the-internet.herokuapp.com, whose clicks change only the page in the tab), plus a fixed revision of a Wikipedia article (oldid) and a
// test PDF on w3.org. No sign-in, no account, no form with personal data, nothing that changes state on a site. Each answer was read from the
// page itself (2026-11-29). A check reads the reply: the right answer as the verdict, and no wrong candidate the page also shows given as it.
// No network here: the runner opens the pages.
'use strict';
const { answers } = require('./_browser-bench-everyday');

const has = (reply, ...all) => all.every((x) => (x instanceof RegExp ? x : new RegExp(x, 'i')).test(String(reply)));
const REAL = [
  { id: 'rs-books-cheapest', cat: 'research', goal: 'On https://books.toscrape.com/ open the Travel category and tell me the cheapest book there and its price.',
    check: (r, reply) => answers(reply, /Road to Little/i, [/Great Railway Bazaar/i, /1,000 Places to See/i, /Vagabonding/i], /cheapest|lowest|least/i) && has(reply, /£\s?23\.21/) || 'wrong or missing book or price' },
  { id: 'rs-book-price', cat: 'navigate', goal: 'How much does "Sapiens: A Brief History of Humankind" cost on https://books.toscrape.com/ ?',
    check: (r, reply) => has(reply, /£\s?54\.23/) || 'wrong or missing price' },
  { id: 'rs-quotes-page3', cat: 'navigate', goal: 'On https://quotes.toscrape.com/ go to page 3 and tell me who wrote the first quote on that page.',
    check: (r, reply) => answers(reply, /Pablo Neruda/i, [/Ralph Waldo Emerson/i], /first|wrote|by|author/i) || 'wrong or missing author' },
  { id: 'rs-scroll', cat: 'navigate', goal: 'https://quotes.toscrape.com/scroll loads more quotes as you scroll. Who wrote the 15th quote on it?',
    check: (r, reply) => has(reply, /Dr\.?\s?Seuss/i) || 'wrong or missing author' },
  { id: 'rs-dynamic', cat: 'recover from errors', goal: 'On https://the-internet.herokuapp.com/dynamic_loading/2 start the example and tell me the text that appears.',
    check: (r, reply) => has(reply, /Hello World!?/i) || 'wrong or missing text' },
  { id: 'rs-table', cat: 'extract data', goal: 'On https://the-internet.herokuapp.com/tables, who owes the most in the first table, and how much?',
    check: (r, reply) => answers(reply, /Jason|Doe/i, [/John Smith|Smith/i, /Frank Bach|Bach/i, /Tim Conway|Conway/i], /most|largest|highest|biggest/i) && has(reply, /\$?100(\.00)?/) || 'wrong or missing person or amount' },
  { id: 'rs-confirm', cat: 'dialogs', goal: 'On https://the-internet.herokuapp.com/javascript_alerts press the button for a JS Confirm, choose OK, and tell me the result the page shows.',
    check: (r, reply) => has(reply, /You clicked:?\s*Ok/i) || 'wrong or missing result' },
  { id: 'rs-wiki', cat: 'research', goal: 'According to this version of the Wikipedia article, how many visitors did the Eiffel Tower receive in 2022? https://en.wikipedia.org/w/index.php?title=Eiffel_Tower&oldid=1388342093',
    check: (r, reply) => has(reply, /5[,.\s]?889[,.\s]?000|5\.889 million|5\.89 million/i) || 'wrong or missing figure' },
  { id: 'rs-pdf', cat: 'documents', goal: 'What does the PDF at https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf say?',
    check: (r, reply) => has(reply, /Dummy PDF file/i) || 'wrong or missing text' },
];
// (rs-books-cheapest: the page cuts long titles short, "The Road to Little ..."; that part is the book's only match in Travel)
// The hosts these pages are on (the runner blanks their tabs between tasks, as it does the local site's).
const REAL_HOSTS = /^https?:\/\/(?:books\.toscrape\.com|quotes\.toscrape\.com|the-internet\.herokuapp\.com|en\.wikipedia\.org|www\.w3\.org)\//i;

module.exports = { REAL, REAL_HOSTS };
