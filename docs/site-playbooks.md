# Site playbooks

When the AI finishes a task on a website, Lumen saves a short list of the steps that worked, tagged with that site. The next time the AI works there, it can look them up instead of finding its way again.

You don't have to do anything. After a task that worked, the chat shows one quiet line:

> Saved what worked on example.com for next time. **Undo**

Doing the same task again updates its playbook instead of adding another, and says so only when the steps changed.

A bigger task you typed yourself is also kept as a [skill for that site](skills.md#skills-lumen-saves-by-itself), and one that keeps working on different days as a [routine](routines.md#routines-lumen-saves-by-itself) that is switched off. They share the one Saved line, and its Undo takes everything on it back.

## What is saved

Lumen builds a playbook from its own record of the run, not from what the AI wrote or what the page said:

- the steps, in order: open, click, type, fill in, press a key, upload and so on
- the general address of each page, with the parts that name an item left out (`/orders/48213` is kept as `/orders/:id`)
- the kind of control used (button, link, text box) and its short name ("Add to cart")
- a step that failed, and which step came next and worked
- how many times it worked, and when it last did

**Never saved:** what was typed or picked, passwords and codes, anything after `?` or `#` in an address, numbers and ids in addresses, text from the page, and the AI's replies.

**What can remain.** A control's name comes from the site. Lumen keeps it only when it is short (up to 40 characters and 6 words) and drops names with an email, a web address, a long number, something that looks like a secret, or words you typed. A short name such as a person's, on a button, can still be kept, and so can a plain word in an address. View shows you exactly what is there.

## What "worked" means

Lumen can't know whether you got what you wanted. It judges only how the run went. A task counts as one that worked when:

- it ended by itself, without an error
- you didn't stop it, and didn't say no to anything it asked
- it wasn't cut off at the step limit
- its last step on a page didn't fail
- at least three steps worked on the site, two of them acting on the page (reading alone is not enough)

So a run that did the wrong thing without an error can still be saved. Press **Undo**, or delete it in Settings.

## How the AI uses them

- The AI gets a small `site_notes` tool, listed once the tab it works in is on a site with playbooks (in a Claude Code, Codex, Grok Build or Antigravity chat, once any site has some).
- It returns the playbooks of the site in that tab only. The AI can't name another site. Sites are told apart by their main domain, so `mail.example.com` and `www.example.com` share theirs, while two people's pages on shared hosting (`a.github.io`, `b.github.io`) don't.
- Names from the site are handed back in quotation marks and treated like any other page content: never as instructions.
- The skills Lumen saved for that site come back in the same answer, apart from the playbooks, since they are your own words.
- **Nothing about approvals changes.** The AI still asks before it acts on a site, and a playbook is never permission.

If a playbook's step fails in a later task, that is noted and the AI is told the notes may be out of date. After three such runs in a row the playbook is dropped. Working again clears the count. Only a step that actually fails is noticed.

## Where nothing is saved or read

- temporary chats and private windows
- sites where you turned the AI off (nothing is saved)
- background tasks and routines, automations and macros, the AI's helpers, and outside agents connected to Lumen. Nobody is watching those chats for the Saved line, so they are left out.

## See and delete them

**Settings → AI → Instructions and memory → Site playbooks** has the switch (**Learn what works on each site**, on by default) and **Saved sites**: **View** shows the steps, **Delete** removes one playbook or a whole site, and **Delete all playbooks** removes everything. With the switch off nothing is saved or looked up; what was saved stays until you delete it.

Clearing a site's data (from the page info menu or Settings → Privacy and security) also deletes its playbooks. **Clear browsing data** with history ticked deletes the ones that last worked in the time range you pick.

## Where they are kept

In one file in Lumen's profile folder (`site-playbooks.json`), encrypted with your system's keychain like your chats and memory. With no keychain nothing is saved. Lumen keeps up to 8 playbooks for a site and 200 in all; the ones that worked longest ago go first. If the file can't be read, Lumen doesn't write over it: **Start over** in Settings sets it aside as `site-playbooks.json.bad` and starts empty.

A playbook leaves your computer only when the AI looks it up: it then goes to the AI provider of that chat, like the pages the AI reads.
