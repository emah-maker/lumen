// Copy tabs as Markdown (features/tabs-markdown.js), pure node: the text for one tab, a group, a window and every window.
const { format, escapeTitle } = require('../../src/features/tabs-markdown');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${JSON.stringify(detail).slice(0, 400)}`}`); };
const tab = (title, url, extra = {}) => ({ title, url, ...extra });

check('escape: [ ] ) and a backslash in a title get a backslash, a line break is a space', escapeTitle('a [b] (c) d\\e\nf') === 'a \\[b\\] (c\\) d\\\\e f', escapeTitle('a [b] (c) d\\e\nf'));
check('line: one "- [Title](url)" per tab, a final newline', JSON.stringify(format([{ tabs: [tab('One', 'https://a.example/'), tab('Two', 'https://b.example/x')] }])) === JSON.stringify({ text: '- [One](https://a.example/)\n- [Two](https://b.example/x)\n', count: 2 }), format([{ tabs: [tab('One', 'https://a.example/')] }]));
check('line: parentheses and spaces in the address are %-coded so the link holds', format([{ tabs: [tab('W', 'https://en.wikipedia.org/wiki/A_(b) c')] }]).text === '- [W](https://en.wikipedia.org/wiki/A_%28b%29%20c)\n', format([{ tabs: [tab('W', 'https://en.wikipedia.org/wiki/A_(b) c')] }]).text);
check('line: an empty title shows the address', format([{ tabs: [tab('', 'https://a.example/')] }]).text === '- [https://a.example/](https://a.example/)\n', '');
check('line: the title is escaped in the line', format([{ tabs: [tab('Docs [v2] (beta)', 'https://a.example/')] }]).text === '- [Docs \\[v2\\] (beta\\)](https://a.example/)\n', format([{ tabs: [tab('Docs [v2] (beta)', 'https://a.example/')] }]).text);

const grouped = { tabs: [tab('G1', 'https://g1.example/', { group: 1, groupName: 'Research' }), tab('Loose', 'https://l.example/'), tab('G2', 'https://g2.example/', { group: 1, groupName: 'Research' }), tab('H', 'https://h.example/', { group: 2, groupName: 'Later' })] };
check('groups: loose tabs first with no heading, then ### name for each group in order', format([grouped]).text === '- [Loose](https://l.example/)\n\n### Research\n- [G1](https://g1.example/)\n- [G2](https://g2.example/)\n\n### Later\n- [H](https://h.example/)\n', format([grouped]).text);
check('groups: groups:false lists every tab flat', format([grouped], { groups: false }).text === '- [G1](https://g1.example/)\n- [Loose](https://l.example/)\n- [G2](https://g2.example/)\n- [H](https://h.example/)\n', format([grouped], { groups: false }).text);
check('groups: a group name is escaped, an empty one reads Group', format([{ tabs: [tab('A', 'https://a.example/', { group: 1, groupName: 'Q[1]' }), tab('B', 'https://b.example/', { group: 2, groupName: '' })] }]).text === '### Q\\[1\\]\n- [A](https://a.example/)\n\n### Group\n- [B](https://b.example/)\n', format([{ tabs: [tab('A', 'https://a.example/', { group: 1, groupName: 'Q[1]' }), tab('B', 'https://b.example/', { group: 2, groupName: '' })] }]).text);

const two = [{ tabs: [tab('A', 'https://a.example/')] }, { tabs: [tab('B', 'https://b.example/', { group: 1, groupName: 'G' })] }];
check('windows: ## Window N for each window with tabs, only when asked', format(two, { windows: true }).text === '## Window 1\n\n- [A](https://a.example/)\n\n## Window 2\n\n### G\n- [B](https://b.example/)\n' && !/## Window/.test(format(two).text), format(two, { windows: true }).text);
check('windows: an empty window is skipped and the numbers stay in a row', format([{ tabs: [] }, two[1]], { windows: true }).text.startsWith('## Window 1\n'), format([{ tabs: [] }, two[1]], { windows: true }).text);

const url = 'https://real.example/page';
check('sleeping: the real address is used (what main.js reads for a sleeping tab)', format([{ tabs: [tab('Asleep', url, { sleeping: true })] }]).text === `- [Asleep](${url})\n`, '');
check('skip: lumen:// pages, file and empty addresses', format([{ tabs: [tab('New', 'lumen://newtab'), tab('F', 'file:///c:/x.txt'), tab('E', ''), tab('Ok', 'https://ok.example/')] }]).count === 1, '');
check('skip: AI-hidden, account and research tabs', format([{ tabs: [tab('H', 'https://h.example/', { hidden: true }), tab('Acct', 'https://a.example/', { account: true }), tab('R', 'https://r.example/', { isolated: true }), tab('Ok', 'https://ok.example/')] }]).text === '- [Ok](https://ok.example/)\n', '');
check('skip: a private window, unless the action runs from one', format([{ private: true, tabs: [tab('P', 'https://p.example/')] }, two[0]]).text === '- [A](https://a.example/)\n' && format([{ private: true, tabs: [tab('P', 'https://p.example/')] }], { fromPrivate: true }).count === 1, '');
check('nothing: no tabs gives empty text and a count of 0', JSON.stringify(format([])) === '{"text":"","count":0}' && format(null).count === 0 && format([{ tabs: [tab('x', 'lumen://x')] }]).text === '', '');

process.exit(failures ? 1 : 0);
