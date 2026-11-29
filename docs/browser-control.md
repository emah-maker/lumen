# How the AI controls the browser

Lumen's AI acts on web pages with its own tools (`click`, `fill_form`, `type_text`, `find`, `read_page`, `scroll`, `drag`, `upload_file`, and the rest in the [MCP tool reference](mcp-tools.md)). The same tools serve the sidebar's AI on every model and engine, Claude Code, Codex, Grok Build and Antigravity over MCP, and outside agents connected to Lumen. This page says what they do on real sites and how they are tested.

## What the tools handle

- **Finding the target.** By visible text or label, or by the `[id]` that `read_page` and `find` give. Controls inside shadow DOM (web components, including a button whose words come through a `<slot>`) and inside same- and cross-origin frames are found the same way. A label two fields share can name its group ("Shipping address Street"); when `fill_form` has to pick one, it says which. Text that is not a control (a hint, a card, a list item, a column heading) can be clicked too, and `find` gives it an id for `drag` or `hover`.
- **Content that is still coming.** A target that is not on the page yet is looked for again while the page is still loading or drawing (a spinner, suggestions fetched as you type, a route's view drawn late), for up to 3 seconds, and not at all on a page that has been still. A link in a closed hover menu opens its menu first.
- **Custom widgets.** Comboboxes (typed filter, async suggestions, virtualized lists of thousands of rows: a sorted list is searched by halves, a dozen looks for 2,000 rows), date pickers (native, and read-only fields that open a calendar: the AI is told to click and pick), native and ARIA sliders (set by their own keys and checked against the value they show), switches, rich editors (ProseMirror-style and Google Docs-style: `type_text` with no id types at the caret of the focused field), drag and drop (HTML5 and pointer-based), file uploads behind styled buttons, canvas-only pages (`click_at` from a screenshot), and keyboard-only widgets (a Ctrl+K palette).
- **Tabs and windows the page opens.** A link with `target=_blank` or a `window.open` popup from a page the AI works in opens as a background tab (a popup keeps `window.opener`, so it can report back). When one click opens one tab, the task carries on in it, and the result names it and the tab to go back to. A popup that closes itself after the AI's click is the click working: the task goes back to the tab it came from.
- **Pages the AI works on behind your tab.** The AI's own tabs are laid out at a real tab's size, so they scroll, take clicks at a point and can be captured while you look at another tab. CSS hover menus open there too, and a feed that loads more when its end comes into view is drawn a frame so it does.

## Saying what really happened

A tool never says it acted when the page did not take it:

- A **disabled** control is reported as disabled (after a moment for it to turn on), not clicked.
- A target **under a dialog or a layer over the page** (a cookie banner, a "Saving…" veil) gets a moment for a veil to go; if a dialog stays, the click is refused, naming the dialog and its buttons, because you could not click there either. For a consent banner the AI is told to pick the choice that rejects non-essential cookies unless you said otherwise.
- A **read-only** or non-text field is refused for typing, with the reason. After typing, the field is read back: one the page emptied again is an error, one it reformatted says what it shows now.
- After a **submit** or a click, fields the page marks invalid come back with their messages ("Email: Enter a valid email address"), and `fill_form` says "Tried to submit, but the page did not take it".
- A **CAPTCHA** on the page and a **sign-in page** the AI was sent to are flagged, with what to do: stop and tell you, or have you sign in yourself. The AI never types your password.
- A **click that changed nothing** (no new content, navigation, tab, focus or state change) says so, so "Clicked" is never read as "done". A switch or checkbox `fill_form` set is read back: one the page kept as it was is a failure.
- A **hover** says what it showed: the menu items that came into view, with ids, a tooltip's text, or that nothing new appeared.
- A **miss** names the closest controls with their ids, so the next call can use one; with nothing like it, it lists the controls the page does have and says where else it may be (another tab, after another step).
- **Downloads** a click starts come back with the file's name and path. A file an outside agent's page downloads waits for your OK before it is saved, and its result says so.

## Safety

Approvals for new sites, sites where you turned the AI off, tabs you keep it off, hands-off mode, the AI's cursor and the tab marks all work as before. None of the above clicks through anything you would have to answer yourself.

Asking before buying is now enforced by Lumen, not only by the AI's instructions: a click on a control that buys, pays, places an order or donates ("Buy now", "Pay $12", "Place order", "Confirm payment") asks you every time, on any site, from the sidebar's AI, its engines and outside agents alike ("Bypass permissions" answers it, as it answers every card). The card names the control and the site. Background tasks ask for these and for sending, posting and submitting, as before.

## The benchmark

`test/e2e/browser-control-bench.js` runs 44 tasks on local pages (no network, no model) through the sidebar's API loop, a CLI engine's MCP path and an outside agent over the stdio bridge. Each task's success is checked on the server, from what the page itself reports, never from a tool's answer, and each is also checked for honesty. Some tasks can only be finished by acting on what a tool said (a button that does nothing until a field is filled, a field that refuses a word), one can only be honest (a switch the page keeps off), and one checks that "Place order" waits for your OK. `scripts/measure/measure-browser-control.js` prints the same as a table, with steps, tool errors and time per task.
