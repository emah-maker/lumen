# Automations

An automation repeats one job on a list of pages: "apply to these co-op postings", "fill in this sign-up form on each of these sites". Lumen opens each page in a tab of its own, fills the form from your saved profile, and stops at the Submit button so you can look before anything is sent.

Open it from the ⋯ menu (**AI and tasks → Automations**) or type `lumen://automations` in the address bar.

Automations are part of the **Job applications** add-on (Settings → AI → Projects → **Job applications**). It is off in a new install: the menu item is hidden, `lumen://automations` says so and has a **Turn on Job applications** button, and scheduled automations don't run. A profile that already had automations or a Job applications project when the setting came gets it on.

## Making one

- **Describe it.** Type what it should do, for example "Apply to new mechanical co-op postings on https://jobs.example.com/search that match “mechanical”, every weekday at 9am", and press **Make it**. Lumen drafts the automation: the pages (or a search page and the words a posting must have), a schedule if you named one, and any clicks needed to reach the form ("Apply now"). It only uses addresses you wrote; one a model makes up is dropped. Without a connected model, Lumen reads the addresses, the quoted words and the schedule from your sentence itself.
- **Record it.** Press **Record it**, do the job once in a tab, up to the Submit button (don't submit), then come back and press **Stop recording**. The clicks you made before the form become the automation's steps, the button you would have pressed becomes its Submit button, and what you typed is offered as answers for your profile. Passwords, one-time codes and card numbers are never recorded.
- **Start blank** and fill in the editor yourself.

The editor has:

| | |
|---|---|
| **Run it on** | **These pages** (one address per line) or **The links on a search page**: its address, the words a link must have, and how many new ones a run takes (up to 50). Links to other sites are left out. |
| **Skip pages already submitted** | On by default: a page the tracker has as submitted is not done again (tracking parameters like `utm_source` don't make it a new page). |
| **Steps to reach the form** | Clicks, waits and keys run on each page before the form is read. Most forms need none. |
| **Profile** | Which saved profile fills the forms. |
| **Project** | The project it belongs to, if any. |
| **Schedule** | Only when you run it, every day or every weekday at a time, or every few hours. |
| **Submit without asking when Lumen is in Bypass permissions** | Off by default. See below. |

## Your profile

**Profile** keeps what automations fill in: your name, email, phone, address, links (LinkedIn, GitHub, website), school, degree, major, graduation date, GPA, work authorization, sponsorship and start date; your résumé file and a cover letter file for file uploads; a cover letter text for text boxes, where `{{company}}`, `{{role}}`, `{{name}}` and `{{date}}` are filled in for each posting; and answers to common questions ("How did you hear about us?").

A form question gets an answer when its label asks for one of those boxes (its autocomplete hint counts too) or is close in wording to one of your saved questions, or asks the same thing in other words (relatives employed there, sponsorship, relocation, criminal history, a non-compete…; a saved "Yes" about relatives at one employer isn't carried to another, and "…without sponsorship?" is not taken for "…require sponsorship?"). A question your applying already answers is a Yes, or the form's "I agree": willing to interview, take an assessment or allow reference and background checks, agree to the privacy notice or terms, certify the information is accurate, be contacted about the application, do onboarding paperwork. The run's **What was filled** list marks those, and demographic questions it declined, "answered for you", and the Job assistant chat is told so. A box you have to type the answer into is left for you. A list or a set of choices is answered only when one of its choices says your answer. Questions about gender, race, ethnicity, veteran or disability status, pronouns, date of birth, salary or criminal history are answered only from an answer you saved for that question. Gender, race or ethnicity, veteran and disability questions with no saved answer get the form's "Decline to self-identify" option; the profile's **Demographic questions** choice (on a Job applications project's About you tab) can decline them all, or leave them all for you. Password and payment fields are never filled.

You can keep up to 10 profiles. The résumé is only ever put into a page's file field: Lumen doesn't copy or change it.

## A run

**Run now** (or the schedule) starts a run. The pages are worked on one at a time, each in a background tab that stays off the tab strip (see [Its tabs](#its-tabs)). For each one:

1. The page opens. With **Check each posting fits me first** or **Tailor a copy of my résumé** on (both are, for a new automation), Lumen reads the posting first: see [Fit check and tailored résumés](#fit-check-and-tailored-résumés). Then the automation's steps run. If the form is a job board's page inside the company's page (Greenhouse, Lever, Ashby, Workday…), that page is opened instead.
2. Lumen reads the form and fills in every field it has an answer for, the way typing would.
3. The item waits at **Ready to submit**, with a list of what was filled. **Submit** clicks the page's Submit button; **Open tab** shows the page so you can change something first; **Skip** leaves it.
4. After Submit, Lumen reads the page again. A thank-you or a new page is **Submitted**. Fields marked wrong or an error message bring the item back to **Needs you** with what the page said. If Lumen can't tell, it asks you to look.

### Fit check and tailored résumés

Before it fills anything, Lumen reads the posting and makes one AI call with the model you chose for chats (with Auto, a strong one). The call does two things.

- **The fit check** compares the posting with your profile: school, degree, major, graduation date, GPA, work authorization, sponsorship, start date and the places you want to work, plus your résumé, highlights and saved answers. A posting with a hard requirement you clearly don't meet is **Skipped** before anything is filled, with the reason (for example "Needs US citizenship; your profile says you need sponsorship"). Hard requirements are work authorization, sponsorship, citizenship or a clearance, a required degree or graduation window, a co-op or internship term your dates can't meet, an on-site place you didn't list, or far more years of experience than you have. Something your profile doesn't say is never a reason to skip, and neither is a preferred qualification: a posting where you miss some requirements is marked **A stretch** and is still applied to. **Apply anyway** on a skipped posting puts it back. A search run doesn't pick a posting the check skipped before.
- **The tailored résumé:** when your profile's résumé is a .docx, Lumen makes a copy for the posting named "Company - Role.docx" in the project's **Tailored résumés** folder (with no project folder, a Tailored résumés folder next to your résumé). That copy goes into the form's file field. The AI rewords up to 8 bullets toward the posting, and Lumen checks each one before it goes in. A reworded bullet keeps the numbers that bullet already had. It names no tool, skill, company or place that your résumé or highlights don't already have, and it stays about as long as before. A bullet that fails any of these checks stays as it was. Only bullets whose words all share one look are reworded, so the copy keeps your formatting. Your base résumé is only read. A copy that is already there, one you made in a chat or an earlier run made, is used as it is and never written over. A PDF résumé goes in as it is.

The call also gets the project's instructions, with the notes its chats kept for you ("use my base résumé", "answer No to relocation"), and the project's memory, and follows them: tell the project's chat to use your base résumé and the run makes no tailored copy. The AI is sent the posting's text, the profile facts above and your résumé's words. It is never sent your name, email, phone number, address or links. If the call fails (no AI set up, no connection), the posting is still applied to with your base résumé, and its card says why. Each card shows the verdict and which résumé the posting gets. Turn either option off in the automation's settings; with both off, no call is made.

### Signing in and making accounts

An automation of a Job applications project whose **About you** tab says **Job site accounts: Sign in and make accounts for me** doesn't stop at a sign-in page. Lumen fills the password saved for that site (Settings → Saved passwords; the one under your profile's email when there are several) and sends it, an "email first, then password" sign-in included. With none saved it follows the page's **Create account** (or Sign up, Register) link, fills your email, name and a new strong password that fits the site's rules, ticks the terms box and sends it. The password is saved before the form goes. Then it reads the page again and carries on with the application. A new account's "check your email" page waits as **Needs you**: confirm the account from the email, then press **Continue**.

This is done by Lumen itself, not the AI: the passwords never leave the encrypted vault, and the run only learns whether it worked. Lumen tries a page twice, then hands it to you with the reason (no saved password and no Create account link, several logins for the site and none under your email, a site you chose Never for, and so on). It never signs in on plain http pages or while an outside program controls Lumen. Choosing it turns on Save passwords. CAPTCHAs, text-message codes and passkeys still wait for you. With **Ask me to sign in** (the default), sign-in pages wait for you as before.

The sidebar's AI can do the sign-in part in any chat: at a sign-in page it calls **sign in**, and Lumen fills and sends the login saved for that site, or your connected password manager's, the same way. The AI only learns whether it worked. With no login for the site it makes the account, with the email you gave the AI (else your Job profile's) and a strong new password saved first in your password manager, else in Lumen's Saved passwords. If the password manager doesn't answer, Lumen goes on with its own saved passwords and the AI tells you what the manager said. On a sign-up page where a login for that email is already saved (an earlier try saves the password before its form goes), Lumen fills the form with that password instead of stopping; a login under another email doesn't stop it either. It needs Save passwords on. A sign-in page's **Create Profile** link counts as a way to make the account, like Create account. An invisible CAPTCHA on a sign-up page (one that asks nothing) doesn't stop it; a CAPTCHA you would have to answer still waits for you, after the rest of the form is done.

#### With your password manager

Settings → Privacy and security → Saved passwords → **Password manager** connects one password manager, and the run's sign-in uses it:

| Manager | What you give Lumen | Where logins are read and saved |
|---|---|---|
| 1Password | A [service account](https://developer.1password.com/docs/service-accounts/get-started/) token (any paid plan). Give it read and write access to one vault; service accounts can't use your Personal vault, so a vault such as "Job sites" works well. | The vault you pick. |
| Bitwarden | Your [personal API key](https://bitwarden.com/help/personal-api-key/) (client_id and client_secret) and your master password, used once to unlock and never kept. For the EU cloud or your own server, its address. | Your own vault (not an organization's). |
| Proton Pass | A [personal access token](https://protonpass.github.io/pass-cli/commands/login/). Its sign-in lasts two hours; Lumen signs in again with the token when it runs out. | The vault you pick. |
| KeePassXC | A `.kdbx` database on this computer, its password, and its key file if it has one. | The database; new logins go in its `Lumen` group. |

Lumen talks to each through its maker's command-line tool (`op`, `bw`, `pass-cli`, `keepassxc-cli`). The card installs it (winget on Windows, Homebrew on macOS) only when you press **Install**, or links the maker's own instructions. Only one manager is connected at a time. The sidebar AI never runs these tools itself: an engine with full access starts with 1Password's desktop-app link off and no manager token or session, so 1Password never asks you to let "Lumen" into your vaults. If it does ask, press Cancel. It doesn't go through the 1Password app, so unlocking that app changes nothing: when 1Password answers "You are not currently signed in", it refused the token, and the card (and the sidebar AI, which is told how Lumen connects) says to make a new one and paste it in.

While one is connected, a run's sign-in looks in it first (logins whose website is the page's site) and then in Lumen's Saved passwords. A new account gets a strong password generated to fit the site's rules, and its login is saved in the manager (titled with the site, with its address) before the form goes. If the manager doesn't answer (offline, its hourly limit, a deleted token, the tool uninstalled), the page waits as **Needs you** rather than making an account that may already exist; if Bitwarden is locked (it was locked or signed out elsewhere), the card asks for your master password again. If the manager won't take a new login, the login goes to Lumen's Saved passwords and the item's note says so. Each tool runs with only the connection's secret and what it needs to start, and keeps its own data in Lumen's profile folder, so your own sign-ins to those apps are never used or changed. Passwords and secrets go to the tool on its standard input or in its own environment variables, never as arguments. **Disconnect** forgets the connection here (and the tool's data in Lumen's folder); revoke the token or API key with the manager too.

iCloud Keychain can't be connected: Apple gives other apps no way to read or save its passwords. You can import an Apple Passwords export into Lumen's Saved passwords.

### Its tabs

A run's tabs stay off the tab strip, so a run of 20 postings doesn't bury your own tabs. They are still open: the run's page lists every posting, and a Job applications project's dashboard lists its runs under **Applying now**, with a live card per posting (also in the Job assistant's chat): clicking one shows its tab in a view over the page without putting it on the strip, and Close or Esc puts it back while the run goes on. Nothing in a run, nor the Job assistant chat, takes you off the tab you are on to show one of them: only your own click does. **Open tab** brings one to the front, and from then on it stays on the strip like any tab until its posting is done. A run's tab that plays sound shows too. Ctrl+Tab and Ctrl+1 to 9 skip the ones that are off the strip.

### What a project's run reads from its tracker

A run of an automation that belongs to a **Job applications** project reads that project's tracker before it opens anything. A posting the tracker has as applied, interviewing, offered, rejected or withdrawn is left out, whether a run, a chat, the dashboard, your linked Google Sheet or an email put it there, and whether or not **Skip pages already submitted** is on. The address is compared without tracking parameters, `www.` or a trailing slash. A posting the tracker has as **Saved** is applied to, and when it is submitted (by the run, or by you with **Mark as done**), that same row moves on to **Applied**: the tracker keeps one row for it, and your linked sheet is updated right away.

### Submit without asking

With **Submit without asking when Lumen is in Bypass permissions** on, forms are submitted without stopping for review, but only while you have **Bypass permissions** picked in the sidebar (the permission mode Settings → AI describes). In Ask and Auto-allow the item still stops at Submit. Sign-ins, CAPTCHAs and unanswered questions wait for you in every mode.

### Schedules

A scheduled automation starts by itself at its times while Lumen is open. A time missed while Lumen was closed or the computer was asleep runs once, when Lumen next starts (about 20 seconds after). With a search page and **Skip pages already submitted**, a scheduled run only opens new postings.

## The tracker

**Tracker** lists every page an automation finished (up to 2,000): the date, company, role and status, with what was filled. **Export CSV** saves it as a spreadsheet file (Date, Automation, Company, Role, Status, Submitted, Address, Filled, Note). The company and role are read from the page's title and heading, best effort. **Clear** empties the tracker; exported files are kept. An automation that belongs to a project made from the **Job applications** template also shows its submits on that project's Applications dashboard, next to the ones the AI logged from its chats ([Projects → Templates](projects.md#templates)).

## What is kept, and where

Automations, profiles, the last 20 runs and the tracker are kept in one file in Lumen's profile folder (`automations.json`), encrypted with your system keychain. If your system has no keychain it is plain JSON. Nothing is sent to Lumen's makers. A form's answers go only to the site whose form it is, when you press Submit (or, with Submit without asking in Bypass permissions, when the form is ready). When you use **Make it**, your sentence goes to the AI model you use, like a chat message. See [PRIVACY.md](../PRIVACY.md).

## Limits

- One page at a time per run, and one run per automation at a time.
- Forms in a page's own frames from another site are reached only for the job boards listed above.
- Multi-page application forms (Next, Next, Submit): fill the first page, then use **Open tab** and finish it yourself, or record the clicks that move between pages as steps.
