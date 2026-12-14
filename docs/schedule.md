# Schedule and the Assistant

Tell the AI in the sidebar about your classes, deadlines, appointments and routines, and it keeps them in a small schedule on this computer. Every chat knows what is coming up, it can answer "what's on today?" or "am I free Thursday afternoon?", and it reminds you with a notification when you ask it to. It is on by default; turn it off in **Settings → AI → Instructions and memory → Schedule → Keep my schedule**.

## Telling it your schedule

Say it the way you would to a person:

- "My thermo exam is next Tuesday 2 to 4pm in Richards 300, remind me an hour before."
- "I have ECE 2412 Monday, Wednesday and Thursday 10:30 to 11:35 in Snell 108 until April 20."
- "The lab report is due Friday."
- "Move the dentist to 3pm." / "Cancel the study group."

Each change shows in the chat as a line ("Added to your schedule: …", "Updated in your schedule: …", "Removed from your schedule: …").

An item has a title, a kind (class, deadline, event, routine or reminder), a date, an optional start and end time, where, a short note, how it repeats (every day, weekdays, or weekly on the days you name, until a date) and an optional reminder (at the time, or minutes to days before). Up to 300 items.

**Only what you say.** The AI is told to save what you tell it, never text from a page, an email or a file. Once a chat holds anything from outside your own typing (page text, a connected app, a file), adding, changing or removing an item shows an approval card first ("Claude wants to add to your schedule: …"); it has no Always. **Bypass permissions** answers it for you, with a step in the chat saying so. Passwords and other secrets are refused, as in [Memory](memory.md).

## What the AI knows

- **Every chat** gets your upcoming items in its instructions (the repeating ones first, then the next dated ones, about 2,500 characters at most). This works with every engine: API models and Claude Code, Codex, Grok Build and Antigravity.
- **When you ask about time** ("today", "tomorrow", "this week", a weekday, "when is…", "am I free", "deadline"…), your message also carries the current date and time on this computer and the next seven days, laid out day by day, so the answer is right about "today".
- **Adding, changing and removing** (the `schedule` tool) is for the API models in the sidebar (Claude, OpenAI, Grok, Gemini, OpenRouter). The command-line engines read the schedule but don't change it.
- **Connected calendars are separate.** Google Calendar, Outlook Calendar, Canvas and task apps you connected in Settings → Apps and connections are not copied into the schedule; the AI reads them with the connector when you ask, and says so.

## The Assistant

Type **/assistant** in the chat box. The first time, the chat you are in (a new, empty one) becomes your **Assistant**: one ongoing chat, named "Assistant" and pinned, for your schedule and day-to-day questions. After that, `/assistant` opens it from anywhere. In the Assistant every message carries today's agenda, and the AI is told to keep your schedule, read your connected calendars and tasks when that helps, and (with [Memory](memory.md) on) save other lasting facts.

Clicking a reminder notification opens the Assistant (or the chat where the item was added, if you have no Assistant).

## Reminders

An item with a reminder shows a notification on this computer at that time ("Thermo exam: tomorrow at 14:00–16:00 · Richards 300"). An all-day item's reminder counts back from 9:00 that day. Lumen must be running: a reminder missed by more than 30 minutes while Lumen was closed is skipped, not shown late. Each reminder shows once.

## See, edit and delete

**Settings → AI → Instructions and memory → Schedule → Saved schedule** lists every item with when it is. **Edit** changes its title, date, time and reminder; **Delete** removes it; **Delete the whole schedule** removes everything. You can also just ask the AI ("what's on my schedule?", "delete the lab report").

## Where it is never used

- **Temporary chats** neither read nor change the schedule.
- **Private windows** have no AI sidebar.
- **Background tasks and routines** neither read nor change it.
- **Outside agents** connected over MCP can't use the `schedule` tool.
- With **Keep my schedule** off, nothing is sent or saved and no reminders show; what you saved stays until you delete it.

## Privacy

The schedule is kept only on your computer, in one file in Lumen's profile folder (`schedule.json`), encrypted with your system's keychain like your chats and memory. With no keychain nothing is saved. Upcoming items leave your computer only as part of the instructions and messages sent to the AI provider you use for a chat. Reminders are local notifications. See [PRIVACY.md](../PRIVACY.md).
