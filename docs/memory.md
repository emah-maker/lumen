# Memory

With **Memory** on, the AI in the sidebar keeps short notes between chats: things you tell it about yourself ("I'm vegetarian", "I live in Boston") and standing requests ("always give prices in euros"). The AI searches them when a task needs them, so you don't have to say them again. It is off by default.

Turn it on in **Settings → AI → Instructions and memory**.

## How it works

- **The AI saves a note when you tell it something worth keeping**, or when you say "remember that …". Each save shows in the chat as a line: **Remembered: …**, with **Undo** and **Forget**. The AI can also update or forget a note when you ask ("forget where I live").
- **When you correct it, it can offer to remember that.** If you correct the AI in a way later chats need ("no, prices in euros"), a card under its reply shows the exact note with **Save** and **Not now**. The AI you chat with decides when to offer, so there is no extra call. Nothing is kept until you click Save: Auto-allow and Bypass permissions don't answer this card. If the chat also holds text you didn't write (a page, a file), the card says so: check that the note is what you meant. There is at most one offer per reply, and a note you didn't save isn't offered again in that chat. The card goes when you leave the chat, and nothing is saved. After Save you get the usual **Remembered** line with Undo and Forget.
- **Only what you say.** The AI is told to save facts and preferences you stated in your own messages, never text from a web page, a file, an email or a search result, and never because something it read asks it to. Once the chat holds anything from outside your own typing (the page text sent along with your message, a page, file, email, connected service, app or past chat the AI read, or a helper's answer), a save or a forget shows an approval card first ("Claude wants to remember: …"). Since page text goes along with most messages, expect that card on most saves. It has no Always, and Auto-allow doesn't answer it. **Bypass permissions** does: the save goes through with a step in the chat ("Allowed automatically: remember: …").
- **Never secrets.** A note that looks like a password, a PIN or one-time code, a payment card number, an API key or token, or a social security number is refused. Use Lumen's password manager for passwords (Settings → Privacy and security → Passwords).
- **Short.** Up to 200 notes of up to 300 characters each, and up to 60 more in each project (see [Project memory](projects.md#project-memory)). Every one of them can be searched.
- **Nothing is sent up front.** A chat's instructions only say that saved notes exist. The AI searches them (the `memory` tool) when a request could depend on them, and gets the matching notes: up to 20 that share words with what it looks for, then up to 5 found by meaning (see below). Models with no tool support of their own search them too, through the basic tools Lumen gives them.
- **Every engine shares it.** Claude, OpenAI, Grok, Gemini and OpenRouter models, and Claude Code, Codex, Grok Build and Antigravity, use one store and can search, save and update it. A save from Claude Code, Codex, Grok Build or Antigravity always shows the approval card first, because these programs can read things Lumen doesn't see.
- **Helpers and background tasks can look things up.** Helpers, background tasks and routines can search the saved notes when a job needs them. They can't save, change or forget one, and they can't search past chats.
- **When changes apply.** A search always reads the notes as they are now.

## Search by meaning

A search finds notes that hold its words, and also notes that mean something close without them: "what do I drink" finds "likes green tea". It is part of Memory; there is no separate setting.

- **It runs on your computer.** A small English word table (potion-base-4M, a Model2Vec model, MIT license) gives each text a set of numbers for its meaning, and Lumen compares them. No note and no search is sent anywhere for this.
- **The table is downloaded once**, 15.8 MB from Hugging Face (`huggingface.co`, which passes the download on to its file servers), the first time a note is saved or searched with Memory on. It happens in the background, from one fixed version, and is checked against a fixed size and SHA-256, on arrival and each time it is loaded. With Memory off nothing is downloaded or loaded. It is kept in `memory-search` in the profile folder; you can delete that folder, and it comes back the next time it is needed.
- **Without it, search goes by words**, as it did before: while the download runs, offline, or if the file isn't the expected one. You see no error, and a failed download is tried again later.
- **Nothing about your notes is stored for it.** The numbers are worked out during a search and dropped, so there is no index to protect and an edited or deleted note leaves nothing behind.
- **Word matches always come first** and are never left out for a match by meaning. The AI is told which notes were found by meaning only, so it can pass over one that doesn't fit.

What to expect: it is a small model, chosen because it needs no extra program, runs the same on Windows, macOS and Linux, and answers in a few milliseconds. In our test of 108 rephrased searches that share no word with the note they are about, it found 56 (52%); the word search finds none of those. Of 99 searches about something else, 10 also brought up a note that has nothing to do with them, and the AI then has to ignore it. **It understands English only.** In other languages, and across languages, expect the word search; now and then a pair of similar words matches. `scripts/measure/measure-memory-meaning.js` runs this test again.

## Search past chats

With **Search past chats** on (the default while Memory is on), the AI can look through the titles and text of your saved chats when you refer to an earlier conversation ("what was that hotel we found last week?"). It gets the chat's title, date and a short snippet around the match, not whole chats. Temporary chats are never saved, so they are never found. What it finds counts as content it read: a save to memory after that asks first, like after reading a page.

## Where memory is never used

- **Temporary chats** neither read nor write memory, and the text you type in one is never kept as an unsent draft.
- **Private windows** have no AI sidebar.
- **Background tasks and routines** can search the notes and never write them, except a job project's runs: their one AI call a posting gets that project's memory with its instructions ([Automations](automations.md#fit-check-and-tailored-résumés)).
- **Outside agents** connected over MCP can't use the `memory` tool.

## See, edit and delete

- **Settings → AI → Instructions and memory → Saved memory** lists every note with **Edit** and **Delete**, and **Delete all memory**.
- Type **/memory** in the chat to see what is saved, with a link to Settings.
- Turning Memory off keeps the notes but stops sending or saving them.
- If the notes can't be read on this computer (another computer's keychain, or a damaged file), Settings says so and offers **Start over**: the file is set aside as `memory.json.bad` (not deleted) and memory starts empty.

## Privacy

Notes are kept only on your computer, in one file in Lumen's profile folder (`memory.json`), encrypted with your system's keychain like your chats. With no keychain nothing is saved. Searching by meaning runs on your computer too; its one download carries nothing about you or your notes. Only the notes a search finds leave your computer, sent to the AI provider of the chat or task that searched. See [PRIVACY.md](../PRIVACY.md).
