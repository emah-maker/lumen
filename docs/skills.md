# Skills

A skill is a saved set of instructions for a task you do often. Type `/` in the sidebar or the full-page chat to run one (`/summarize`, `/translate French`), or right-click selected text on a page → **Run skill**. Manage them in Settings → AI → **Skills**.

A skill is only text. Running it sends an ordinary chat message, so the usual approval cards apply. A skill can never turn approvals off or give the AI new permissions.

## SKILL.md: skills you can share with other agents

Lumen reads and writes the [Agent Skills](https://agentskills.io) format that Claude Code, Cowork and other agents use. A skill is a folder holding a `SKILL.md` file:

```markdown
---
name: export-csv
description: Export the table on the page as CSV.
---

Find the table with read_page, then give it as CSV with a header row.
```

- **Import SKILL.md…** (Settings → Skills) takes a skill folder or its `SKILL.md`. As with a JSON skills file, you see a review first: the full text, what it may do, and the files it leaves out. Nothing is saved until you click **Import selected**.
- **Export SKILL.md…** on a skill writes `<the folder you pick>/<name>/SKILL.md`. An existing `SKILL.md` there is never overwritten. Lumen's own options (title, what it may do, page contexts, model) go under `metadata` as `lumen-*` keys. Other agents ignore these keys, and Lumen reads them back when you import the file again.
- Lumen's command names are at most 32 characters. A longer name is shortened on import, and the review tells you.
- Instructions longer than 8,000 characters are refused on import.

**Instructions only.** A Lumen skill is text for the AI. Lumen reads only `SKILL.md`. Scripts (`scripts/*.py`, `.sh`, `.js` and so on), references and assets in the folder are never read and never run. The import review lists them as left out.

### Use my Claude Code skills

Settings → Skills → **Use my Claude Code skills** (off by default) lists the skills in `~/.claude/skills/<name>/SKILL.md` as read-only `/` commands. Their instructions may be up to 40,000 characters (a Lumen skill holds 8,000). A skill named `humanizer` is also what [Humanize](humanize.md) runs. Claude Code's `$ARGUMENTS` becomes what you type after the command. Lumen reads each `SKILL.md` and nothing else in the folder. A skill folder (or its `SKILL.md`) that is a symlink, into a repository for example, is followed and read the same way. A link that points nowhere is listed with the reason. To change these skills, edit them in Claude Code. A skill whose name a Lumen skill or chat command already uses is left out, and Settings says so. Settings also lists any `SKILL.md` that could not be read, with the reason.

## The AI using skills on its own

You don't have to type a command. Tick **AI can use this on its own** in a skill's editor. When a new chat starts, its system prompt lists those skills with their name and one-line description. The list holds at most 20 skills and 2,000 characters. When your request matches one, the AI calls `use_skill` to load that skill's instructions and follows them. You see this as a step: "Using your skill …". Like custom instructions, the list is fixed for the whole chat, so a change applies from the next new chat.

- **Let the AI use skills on its own** (`skillsAutoUse`, on) is the master switch. Turn it off and skills run only from `/`.
- Built-in skills start with **AI can use this on its own** off. The AI already summarizes, explains and translates without them, and listing them would add to every chat's prompt for nothing. You can turn it on for any of them.
- Imported skills (JSON or SKILL.md) always start with it off.
- Claude Code skills are listed for the AI too, while **Use my Claude Code skills** is on.
- `use_skill` is offered to the sidebar's API chats (Claude by key, OpenAI, Gemini, Grok, OpenRouter). Claude Code, Codex, Grok Build, Antigravity and outside MCP clients have skills of their own and don't get it.
- A loaded skill only adds instructions. The AI still asks before acting on a new site, and sites with AI off stay off.

## Skills Lumen saves by itself

When a task you typed works on a website, Lumen keeps your request as a skill for that site. You don't have to do anything. The chat shows one quiet line for everything the task left behind, its [site playbook](site-playbooks.md) included:

> Saved what worked on example.com for next time, and this as a skill there: /export-the-monthly-report. **Undo**

**Undo** takes back everything on that line.

**What is in one.** Your own words from the message that started the chat, the site's name and address, and Lumen's own sentence telling the AI to look up the steps that worked there. Nothing the page said, nothing the AI wrote and nothing you attached goes in. The steps themselves stay in the site's playbook. The skill's command name comes from your words too.

**When one is saved.** All of these have to be true:

- the task worked, judged the way [site playbooks](site-playbooks.md#what-worked-means) judge it
- at least four different steps worked, three of them acting on the page
- it was the first message of a chat, and you typed it. Text that was pasted, dictated or filled in by Lumen, and a message with a file, a picture, a picked tab or a quote, saves no skill
- the message is 8 to 500 characters long and holds nothing that looks like a password, a key or a code

**Doing it again** updates the count instead of adding another. Lumen compares the site and the steps, not the wording. Once the same task has worked on two separate days, Lumen also saves it as a [routine](routines.md#routines-lumen-saves-by-itself), switched off.

**Where it shows up.** On its own site only: in the `/` menu while a tab of that site is in front, and to the AI, which finds it with the same `site_notes` tool as the site's playbooks. It adds nothing to the prompt of your chats. Settings → Skills lists all of them, marked **saved by Lumen** with their site.

**Yours once you touch it.** Edit one and it is yours: Lumen no longer changes it or removes it. What you undo or delete is not saved again for that task. Lumen keeps up to 40 it saved by itself and drops the least used first; the ones you edited don't count.

**Where nothing is saved:** temporary chats, private windows, sites with AI off, background tasks and routines, the AI's helpers, and outside agents.

Clearing a site's data, or Clear browsing data with history ticked, deletes them the way it deletes playbooks, along with the list of tasks you refused. The ones you edited stay.

Settings → Skills → **Save skills and routines by itself** (`autoSaveSkills`, on) is the switch. With it off nothing new is saved and the AI doesn't look the saved ones up; they stay in the list and the `/` menu until you delete them. **Delete all saved by Lumen** removes the ones you haven't edited.

A skill can't do more than any other: it is a message, and the AI still asks before it acts on a site.

## Learning from what you do (opt-in)

Settings → Skills → **Offer to save and improve skills** (`skillsSuggest`, off) adds two small cards under a reply. Neither saves or changes anything until you click.

- **Review until it's good** (`/review`, built in, used on its own when you ask for work "until 9/10" or "with a reviewer"): the AI makes or finds the work, then a NEW reviewer agent rates it each round against a bar (9/10 unless you name one) and a rubric, and the AI fixes what it raised, until a round meets the bar, after 5 rounds, or when two rounds in a row gain less than 0.5. The whole run is one card in the chat, however many turns it takes (Claude Code goes on by itself when a background reviewer ends). Its Review row shows the bar, the newest score and its change since the round before, and a chip per round: pending while that round's reviewer works, its score as soon as the reviewer answers. Each reviewer's row in the card's agent list has its score beside Done. The card says Done only when the loop is over.
- **Save how I did this as a skill?** appears after a run that ended well and took 8 or more tool steps, if it didn't already use a skill and Lumen didn't save the task by itself (above). **Draft a skill** follows the same path as `/create-skill`, with the steps the run took. The model writes a draft, and the skill editor opens in Settings for you to review, edit and save.
- **Update the skill with what changed?** appears when you used a skill (by `/` or the AI's `use_skill`) and then corrected the result with a follow-up such as "no, shorter" or "use semicolons instead". **Show the change** asks the model for a revised prompt. Settings then shows the old and new text as a line diff with **Accept the change** and **Keep it as it is**. Accepting changes only the prompt, and nothing happens if the skill was edited in the meantime. Claude Code skills are read-only, so they are never offered an update. A reply shows one card at most: when the AI offers to [remember a correction](memory.md#how-it-works), that card comes first and the skill's waits for your next correction or reply.

Writing a draft or a revision is one model call to the AI you chat with (the same one as `/create-skill`). It receives the last exchange, the tool names and, for an update, the skill's prompt and your corrections.

## Where skills are kept

`skills.json` in the profile folder. Claude Code skills stay in `~/.claude/skills` and are only read.

The ones Lumen saved by itself are in `learned-skills.json`, encrypted with your system's keychain, because they hold your words from a chat. They stay there after you edit them. With no keychain none are saved. If the file can't be read, Lumen doesn't write over it: **Start over** in Settings → Skills sets it aside as `learned-skills.json.bad` and starts empty. **Export all** leaves out the ones you haven't edited.
