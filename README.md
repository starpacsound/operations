# Showbase / STAR Inventory - Gear, Shows & Crew (v7.3.7)

A live inventory app for a production / AV team. **Firebase Auth + Firestore** hold the data and logins,
every change is also pushed **one-way to Google Sheets** as a backup, and the site is a static page hosted on **GitHub Pages**.

```
Browser (GitHub Pages)  ──read/write──▶  Firestore  (source of truth, enforced by firestore.rules)
        │
        └──every change──▶  Apps Script web app  ──▶  Google Sheet backup
                                                       (Inventory · Deleted Inventory · Maintenance · Loans · Shows · Discrepancies · Audits · Log)
```

Try it with no setup: open `public/index.html?demo` (offline sample data, quick sign-in buttons, nothing is saved).

---

## What's new in v7.3.7 - the audit fixes, and a maintenance button
- **Maintenance in progress** (Settings, Admins only): press it before an upload. Everybody else sees a message, booking is paused, and open pages load the new version when it is finished. Ends by itself after 12 hours if it is forgotten. Kept in `settings/app.maint`; the database itself keeps to the booking pause only.
- **A lent item stays lent.** Reported faulty and repaired while it is out, it goes back to On Loan, never to Available. An item lent meanwhile can't be deleted, one item can't be on two open loans, and an item returned from the catalogue is marked back on its loan.
- **Weak signal:** pages no longer stay on "Loading…", and a month's bookings that could not be checked are asked for again by themselves.
- **Stock saves** refused only because somebody else saved in the same second are tried again. A run of other people's saves is fetched together.
- **Typed text** is kept a while longer at the idle sign-out, and Reload asks first. **CSV imports** with unknown column names ask first. **PDFs** keep the plain letter of Vietnamese names.
- **Database rules:** ticks, new requests and reports are small and in the writer's own name; free-day records stay small; only bookers write the shared month copies; without "Confirm bookings" a show's Confirmed mark stays as it is.
- **Restore** (backup script): a show that comes back leaves off crew who are on another show and names who to check; booking is paused first when the settings are gone; a restore cut off after changing the Primary Admin goes on; no nightly copy of stock groups that still have to be rebuilt; daily copies stay as long as a later one needs them.
- **Set-up:** publish `firestore.rules`, upload the app, paste `apps-script/Code.gs` and `apps-script/guides/Code.gs` (keep your own settings at the top) as a **new version**. The Shows and Sheet import scripts and the indexes stay as they are. The app of 7.3.6 goes on working with these rules, and this app with the rules of 7.3.6 (it says booking is paused until the new ones are in).
- **To undo:** tick Pause booking and repair forward.

## What's new in v7.3.6 - easier to use, fewer reads
- **The phone's Back button** closes what is on top (a pop-up, a question, the pack-down list, the menu) instead of leaving the app. A form with something typed in it asks first.
- **Tab** stays inside an open pop-up. **Tablets:** the buttons at the end of the wide tables stay in view. **Faint text** is stronger in light and dark mode.
- **Same hours as last month** names a fifth weekday it could not copy. **Asset History** shows the e-mail address beside the name.
- **Fewer reads:** a person's own bookings of several published months are one question; check rounds load with Inventory Check and the asset conditions with the first page that shows stock; the sign-in screen's name and logo are kept on the device for a day; the shared copy of a month's bookings is used for up to a week while the database's own count agrees with it; older loans, faults and sign-outs are kept on the device too; a Publish or Hide no longer reloads the open lists of people who see hidden months anyway.
- **Checking latest bookings…** A month's roster can be on the screen before the database has confirmed it. Until it has, nobody can be booked, confirmed or removed from it.
- **Set-up:** publish `firestore.rules`, then upload the app. No script and no index changes. Release check says whether these rules (7.3.6) are in.
- **To undo:** tick Pause booking and repair forward.

## What's new in v7.3.5 - a real backup, and stock that stays right
- **A backup of everything, every night** (backup script, 2 to 3 AM Singapore time): people, settings, shows, free days, bookings, gear lists, loans, faults, rounds, stock, the log and the list of sign-in accounts go to a private folder in the owner's Google Drive, as one moment of the database. (A copy too large for one night goes on the next nights, and says that it is not one moment.) Daily copies stay 5 weeks, weekly ones 9 weeks, one a month for a year; the log is kept for good. Not in a copy: passwords, phone addresses for notifications, alerts, the guide files in Drive and the tabs of the Google Sheets. Release check shows when the last one was made. A copy is only called complete when every stock group on the app's list is in it and together they hold as many assets as the database; otherwise the last good copy stays and Release check turns red.
- **Restore** from the backup Sheet's menu **Showbase admin**: choose a copy, choose what, read what it costs in reads and writes, type COMPARE, read what would happen (shows, loans and gear lists that would come back are named), type RESTORE. By default only missing records come back; anything replaced is kept in Drive first. A large one goes on day by day within the free plan ("Continue a restore"). Today's Primary Admin and published months stay unless you type otherwise. After shows or bookings: the Primary Admin presses Prepare months while booking is still paused, looks, and only then unticks Pause booking. After stock: Rebuild bundles, on another day than a large restore. The checks wipe a test database and put it back record by record.
- **A save whose answer got lost** (weak signal) is recognised on every form: pressing again finds the first one instead of saving twice.
- **Rebuild bundles:** one person at a time, stock may change meanwhile, and the list in use is never deleted.
- **Returning a loan:** an asset that is not in the stock stops the return until an Admin gives a reason; a check-in that stopped half-way goes on from what is really still out.
- **Gear lines** of more than 999 pieces become a second line instead of losing pieces (a typed number stops at 999 and says so). **Fault quantities** must be whole numbers. **Show dates** that can't be right are refused, unlikely ones are asked about.
- **Inventory Check:** the last ticks on their way when a round is finished are taken, and ticks along a shelf cost far fewer saves. **Imports:** the daily allowance counts for the whole team, and Replace all leaves assets alone that changed since the check.
- **Import from Google Sheet:** each imported row gets a receipt number (a last column the script adds), so sorting the Sheet at that moment can't remove the wrong row.
- **Publishing:** the emergency box can skip a failed walk-through, never a failed small check or rules check.
- **Set-up:** publish `firestore.rules`; upload the app; backup script: replace `Code.gs` (keep your own settings at the top) **and** `appsscript.json`, save, run `setUpFullBackup` once in the editor and allow it, and only then deploy a **new version**; sheet-import script: replace `Code.gs`, new version.
- **To undo:** tick Pause booking and repair forward. The nightly copy can be switched off by deleting its trigger (Apps Script, clock icon).

## What's new in v7.3.4 - bookings, database rules and emails made safe
- **Bookings go by what is saved now, not by an old screen.** Confirm all, Remove, Edit, Clear and adding someone look at the day again inside the save: a confirmed show stays confirmed, and a withdrawal that arrived while a window was open is never undone.
- **Pause booking stops everyone, Admins too**, enforced by the database. Withdrawals and free days keep working; an Admin can untick it.
- **Gear lists of hidden months are locked in the database.** Every list now carries its month; an Admin presses **Prepare gear lists** once (Settings › Release check). A month is never guessed: a list whose show is gone or has no date is named there, and an Admin decides it.
- **Nobody can blank or damage the shared stock list**, and a damaged line in a list is shown and can be put right instead of breaking the page.
- **Only an Admin newly gives** Book people, Delete assets and the Activity Log. People who have them keep them.
- **Booking emails:** each is claimed before it is sent and the booking is checked once more just before, so nobody is told twice or told something old. If Google stops half-way, the booker is told who to ask.
- **A wrong phone clock no longer hides a booking or a withdrawal** from other screens and the Shows Sheet.
- **Set-up, in this order:** make the 3 new indexes in `firestore.indexes.json` and wait until they are Enabled; tick Pause booking; upload the app files; publish `firestore.rules` right after; paste `apps-script/shows/Code.gs` and `apps-script/Code.gs` (keep your own settings at the top) as a **new version**; press **Prepare gear lists**; check that Release check is green; untick Pause booking. Everyone closes and reopens the app.
- **To undo:** never go back to an older version once months are prepared. Tick Pause booking and repair forward.

## What's new in v7.3 - hidden months are locked in the database, no double-booking
- **Hidden months are really hidden.** Until now the app hid an unpublished month, but the shows and bookings still reached the member's browser. Now the database refuses: a member's shows in a month that is not published can't be read by them, and bookings of a hidden month are kept in a separate place (`availDraft`) only bookers can read. Publish moves the month's bookings to where members, the Shows Sheet and the emails read them; Hide again moves them back. Members still mark their own free days in a hidden month. **Works once `firestore.rules` is published**; until then the app behaves as in v7.1.1.
- **Bookings already made in a hidden month** are moved by an Admin: Availability › Team, open the month, **Lock them away** (once per month; safe to press again).
- In a hidden month a **?** in the team grid marks someone booked on a day they have not marked free.
- **Two bookers at once** can no longer put the same person on two shows that day, also when the person was already soft booked without a show. The second one is told to check the grid. A member's **first save of a month** no longer replaces a booking made a moment before.
- **Two loans for one unit:** approving a loan or lending from the catalogue checks the unit in the database inside the save. If someone else was faster nothing is saved and the unit is named.
- **A gear tick no longer bounces back** (with a "not allowed" message) when someone else adds gear to the same list in the same instant: a save that clashes that way is tried again on the newer list.
- **Gear warnings at Show Sign-Out:** a line asking for more than is Available, less what is on other lists still out, says so ("8 of 10 available, 4 already out on ..."). You can still save. People see only the lists they are allowed to see.
- **Backup script writes only the rows that changed**, not the whole tab, for every small change.
- **Not included:** gear reservations, phone alerts, the four older rules gaps, and one leftover: a gear list started for a show in a hidden month can still be read by its crew, title included.
- **Set-up, in this order:** Full backup; upload the app files; everyone reloads; Firebase console: publish `firestore.rules` (index `availDraft`: month Ascending + updatedAt Ascending, optional, saves reads); paste `apps-script/Code.gs` keeping your settings block (New version). A member with an old page still open sees "Couldn't load your shows" after the rules are published until they reload.
- **To undo:** the **old app can't see bookings that are locked away**, so first open each hidden month as the primary Admin and press **Put them back the old way**, then publish the old rules, then put back the old files (the old app can't list a member's shows under the new rules).

## What's new in v7.2 - faster and cheaper to open
- **Only recent shows and months load at opening** (last month onwards). Going further back in the Show Calendar loads that month then.
- **Inventory Check:** only the round on screen is followed, a tick redraws its own row, and ticks made within a moment of each other are saved together (needs the v7.3 rules; one by one before that). Another round's progress bar shows once it has been opened.
- **Pages without stock stop following stock changes** after a minute; opening a stock page catches up first.
- **Loading %** is the number of lists that have really arrived. After an update the app's files are asked for again; otherwise each file is asked about once a day instead of at every opening.
- **Singapore time everywhere**, whatever the device is set to: today, "late", months, times in PDFs.
- **Today › "short of crew"** no longer counts people who withdrew.

## What's new in v7.1.1 - seven fixes, no rules change
- **Withdrawn crew stay withdrawn.** Editing a show, or "Confirm all" / "Show status" in the Edit window, no longer books again someone who withdrew or was taken off. This is checked in the database at the moment of saving, so a withdrawal made while the window is open counts too.
- **Hidden months send nothing.** No booking email, phone alert or Shows Sheet update while a month is hidden (the app holds them back and the Shows script refuses them). Publish sends the whole month once and emails nobody; Hide again cancels anything still waiting for that month and hides its tab.
- **Two people editing one show.** Only the boxes you changed are saved. If someone else changed the same box, both versions are shown and you choose.
- **Shared gear lists.** Ticks, Add gear and Sign In work on the list as it is in the database at that moment, in one transaction, so nobody's tick or line is lost. These saves need a connection.
- **Big imports** (over 500 assets, by an Admin) ask for one Full backup instead of a backup row per asset. A Co-Admin's import still goes row by row and asks for an Admin.
- **Shows Sheet not answering:** the waits between tries grow (30 s to 8 min); after six tries the app stops and shows "Try again". Nothing waiting is lost.
- **GitHub runs the second walk-through** (`tests/e2e_v70.py`, since v7.3 also `tests/e2e_v73.py`) before publishing.
- **Set-up:** upload the files, then paste `apps-script/shows/Code.gs` keeping your own settings block (New version). **To undo:** put the v7.1 files back and pick the earlier version of the Shows script. No data changes.

## What's new in v6.8 - fixes from the unreleased v5.26, with fewer reads and writes
Brought over from the v5.26 build that never went live, rebuilt for v6 (Software, IPs, Guides and Sheet imports behave exactly as before). Each item notes what staff see.
- **Big saves no longer end half done (B6, H15, H1, Y2).** A fault report, loan approval or import by a Member or Co-Admin over 8 assets is saved in parts that each carry their own paperwork. Before, a Member's fault report on 12 assets was refused outright. If a save stops part-way the screen says how far it got and pressing the same button finishes it; a stopped loan approval can be finished or rejected after a reload.
- **Check rounds of any size can be finished (B5, P5, P6).** A round near 4,000 assets used to fail at Finish. A big round now keeps its lines in part records beside it. A round that fits is saved exactly as before. Finishing a round someone else just finished names who did, and a round cannot be started or finished while stock is still loading. **Needs the rules and the backup script** (see set-up).
- **Fewer reads when opening and using the app (R2, R3, R4, R5, F1, F2, F3, F7).** Each page starts only the lists it needs; finished check rounds load when History is opened; a person's own shows, loans, tickets, reminders and reports load for a limited time with "Load older"; stock catch-up pauses while a page that shows no stock is open; a list change redraws only the pages that show it, never under someone typing or in a pop-up. In the test set-up opening the app dropped from 21 to 19 documents and 15 to 12 live lists for a Member, 28 to 26 and 22 to 19 for an Admin; real savings are larger with more data.
- **Fewer writes (R6).** Moving one item in a rack saves that item only (was every item below it). Old racks need no conversion.
- **Faster screens (F4, F6, Y3, Y5).** Pick lists are rebuilt only when what they use changes. Rack moves and shared gear ticks show at once and go back with a red message if the save fails.
- **Stock stays in step (B11, Y1, W2).** A browser closed during a big save no longer misses part of it, an asset no longer shows twice, no signal does not switch stock to the slow way, and a bundle with a bad version is downloaded once.
- **Open the app after an upload (H11c, H11d, Y4).** A start-up that fails on an old or missing file says "The app is updating" with a Reload button, and an open app offers Reload when a new version has been uploaded (one small request every 30 minutes, no database reads; it never reloads by itself).
- **Right people see the right buttons (B1, B2, B3, H14).** Older Co-Admins can arrange racks as the rules already allow; Move to drawer follows the Drawer tick; rack errors show in red; a shared gear list's ticks and Add gear are for its crew and Admins only.
- **Paperwork guards (B9 delete, B10, H3, H5, H7).** Deleting an asset on a loan, ticket or check report is stopped and says where to close it; a hand-changed condition with open paperwork warns; renaming or removing a condition waits for the whole stock list; closing a confirmed bulk fault counts once.
- **Small things:** Log History "Load older" no longer skips entries (H10); a saved people copy stamped in the future is not trusted (K3); Today's "short of crew" follows the date (K7); Admins see pending sign-ups live even from a phone with a slow clock (H12); the logo is shrunk on upload with a "Make it smaller" button (R8); the Settings reads table includes script and rules look-ups (R9); hints no longer mention the removed roster Sheet and the host account gets the Designation and Drawer columns (M6).
- **Left out on purpose:** time zones on every page (B13), the check-tick redraw (F5), the backup script's changed-rows-only rewrite (R7, P2), links with ?v= (H11a, v6 has one version number), and the four database-rules gaps held back since v5.26 (they need a separate, carefully tried rules update).
- **Set-up, in this order:** (1) Firebase console, Firestore, Indexes: create 3 composite indexes (shows: createdByUid + showDate; reminders: uids array + month; discrepancies: byUid + at). Until they exist the app falls back to the old unbounded lists (nothing breaks, you just save fewer reads). (2) Publish `firestore.rules` (adds one block, `auditLines`; nothing else changes). (3) Upload the app files. (4) Paste `apps-script/Code.gs` into the backup Sheet's script keeping your CFG block, Deploy > Manage deployments > pencil > New version. (5) Paste `apps-script/shows/Code.gs` (from v6.6) into the Shows script the same way. (6) Everyone reloads once.
- **Undo:** put back the previous app files and both scripts. The extra rule block and indexes can stay. Rounds saved in parts open with an empty line list in an older app (totals stay right); racks with gaps in their numbers show in the right order and an older app renumbers them 1, 2, 3 on the first move.

## What's new in v6.7 - a full backup is one moment, or it does not run
- **Full backup shows the stock as it was at one moment.** While the backup read the stock, someone else's save could land in the middle: an asset could then show twice or not at all, and one that did not show was moved to **Deleted Inventory** although it still existed. The backup script now waits its turn first, reads, and checks that nothing moved. If stock kept changing it writes **nothing** and says so. The nightly backup works the same way.
- **The Admin sees what Full backup did**: "Full backup done: 4,041 assets at 15:02 SGT", or why it did not run. The same line stays on the button's tooltip. The time and count of the last full backup are also kept as a note on cell A1 of the Inventory tab.
- **A full backup that cannot run does not use up the day's free reads.** The app asks again at most 6 times (about 3 minutes), then stops and tells the Admin, and the ordinary changes waiting behind it carry on. The script also holds off for a short while by itself. If the stock bundles are being rebuilt, or a rebuild was stopped half way, the message says to wait or to run **Rebuild bundles**.
- **An asset stored twice in the stock bundles** (an old bookkeeping slip) no longer shows twice: the newer copy is backed up, and the Admin is told how many there are and to run Rebuild bundles.
- **Requests are written in the order they were read**, so an older copy of a record can no longer land on top of a newer one.
- **Log lines are not written twice** when the app had to send the same changes again (checked against the last 2,000 lines).
- **A deleted asset keeps its details in Deleted Inventory** when the delete is sent a second time, and an asset is never in neither tab if a request stops part way.
- **Each person has their own waiting list on a shared device**, so nothing waiting from one person goes under the next person's sign-in. One change the Sheet keeps refusing is set aside after 3 tries so the rest gets through ("Backup: 1 set aside"); it is tried again each time the app opens.
- Set-up: upload the app files, and paste `apps-script/Code.gs` into the backup Sheet's script **keeping your own CFG block at the top**, then Deploy > Manage deployments > pencil > New version > Deploy. Either order is safe: the new app with the old script says "Full backup sent" without a count, and the old app with the new script works as before.
- Undo: put back the previous `backup.js` and `shell.js` (`public/js/`), and paste the previous backup script and deploy it as a new version. Changes still waiting on a device under the new per-person list are not picked up by the old app: let "Backup: OK" show before undoing, or press Full backup afterwards.
- No Firestore rules change, no new index, no new column in the backup Sheet. The Shows script does not change.

## What's new in v6.6 - the Shows Sheet and booking emails always arrive
- **Nothing waiting is lost.** A booking's Shows Sheet update and its email used to wait in memory only, so closing the app, reloading or losing signal right after saving could lose them. They are now also kept on the device and sent the next time that person opens the app there. **Sign out** sends what is waiting first.
- **Marking your own free days no longer redraws the Shows Sheet.** The Sheet shows only soft and confirmed crew, so those saves changed nothing on it. This was most of the traffic to the Shows script, and each redraw also cost about 5 reads plus one per show of that month.
- **Saves made close together update the Sheet together**, about 5 seconds after the last one (15 seconds at most).
- **The booker is told when booking emails could not be sent**, for example when Google's daily email limit is used up: how many, and to whom. The message stays on screen until it is closed. Those emails are not re-sent automatically.
- **A booking email is not sent twice** when the app had to send the same change again.
- **Booking changes that waited on a device for more than 6 hours are not emailed late.** The Sheet is still updated, and the booker is asked to tell the crew.
- Names, show titles and venues in booking emails always show as plain text.
- On a shared device, nothing waiting from one person goes under the next person's sign-in.
- Set-up: upload the app files, and paste `apps-script/shows/Code.gs` into the Shows Sheet's script **keeping your own CFG block at the top**, then Deploy > Manage deployments > pencil > New version > Deploy. Either order is safe: the new app with the old script works as before (no email warning), and the old app with the new script works too.
- Undo: put back the previous `availability.js`, `core.js`, `shell.js` (`public/js/`) and `public/css/base.css`, and paste the previous Shows script and deploy it as a new version. Nothing is stored in the database by this change.
- No Firestore rules change, no new index. The backup script does not change.

## What's new in v6.5 - two people booking at the same moment
- **Nothing is lost when two people save together.** Two bookers can book the same person, or add people to the same show, at the same moment and both changes stay. A member marking free days no longer undoes a booking made a moment before. Before v6.5 each save wrote its own whole list, and the later one won.
- **Booking onto a show that was just deleted** says so and saves nothing. **Deleting a show whose crew just changed** asks you to open it again first.
- **One show per person per day** is checked against what is stored when the save lands, so two bookers cannot put the same person on two shows that day. It also waits until that month's shows have loaded.
- **Taking someone off a show always frees their day**, including when their month was not on screen.
- **Searching on "Shows & manpower"** no longer empties the "+ Add someone free that day" list.
- **Booking emails are queued only for saves that went through.**
- Right after opening the app, My Availability waits until your days have loaded before it saves (it says "Still loading your availability").
- Booking or removing someone on a show now needs a connection at that moment (it reads the stored show first). With no signal it says "No connection to the database right now" instead of saving later. Marking your own free days still works as before.
- Costs: one or two extra reads for each booking, removal or show deletion. No extra reads for members' own saves, none at opening.
- The protection is complete once everyone has reloaded: a copy of the older app still open on a phone keeps saving whole lists until it reloads.
- Undo: put back the previous `bundles.js`, `store.js`, `core.js`, `jobs.js`, `availability.js` and `shell.js` (all in `public/js/`), together. What is stored are ordinary lists that every version reads.
- App files only, uploaded together. No Firestore rules change, no Apps Script change, no new index.

## What's new in v6.4 - importing an old file again is safe
- **Importing a file that is already in changes only what the file changes.** Each row that matches an asset already here updates only the columns the file has, and only where the value is different. Everything else stays: rack position, fault flags and counts, and the **Software** and **IP** lines with their dates when the file has no such columns (any export or template from before v6). Before v6.4 the whole asset was replaced by the row.
- **You see what will happen first.** The import shows New, Changed, Unchanged (and Removed for Replace all) before anything already here is touched. A row that is already in and unchanged is not saved again.
- **Imports wait for the stock list.** Import from device, both "from Sheet" imports and Export say "Stock is still loading" instead of running against an empty list.
- **Replace all is refused while paperwork is open.** If an asset it would remove is on a loan, a repair ticket or a check report waiting for review, nothing is imported and the assets are named.
- **Look-alikes are named.** A new row with the same serial no, asset no or internal no as an asset already here is listed before the import goes ahead, because it would be added next to the old one.
- **Exported files are safer to open.** A cell that Excel or Sheets would run as a formula (starting with = + - @) is exported with a leading ' and read back without it. Older exports import as before.
- A condition is left alone while the asset has an open loan or repair ticket. Someone who sees only some categories cannot import rows for a category they cannot see (an Admin can).
- Undo: put back the previous `public/js/inventory.js` and `public/js/sheetimport.js`. Nothing is stored in a new form.
- App files only. No Firestore rules change, no Apps Script change, no new index.

## What's new in v6.3 - release safeguards (nothing changes for staff)
- **One version number.** It is written once, in `public/js/version.js`. **Settings** shows it at the bottom ("Showbase version 6.3.0"), and the phone app's saved copy is named after it, so a new number clears old saved copies. Before v6.3 the number was typed by hand in three places and two of them were out of date (this file said v5.11 and `package.json` said 5.3.0).
- **GitHub tests before it publishes.** Every upload to `main` now runs all the automatic checks first: the small checks (including **Guides** and **Import from Google Sheet**), the database-rules checks, and the long walk-through that clicks through the whole app in demo mode. The site is published only when all of them pass. If one fails, the Actions tab shows a red cross and **the version that was live stays live**.
- Upload a release's files in one go. Uploading in several steps can show a red cross for the steps in between (for example the new version number without its matching README); the last step turns it green.
- **A pull request is tested too, and never published.** Opening a pull request to `main` runs the same three groups of checks, so a change shows a green tick or a red cross before it is merged. Only `main` (after the checks) or a manual run can publish.
- Publishing anyway (only when you are sure the app works): Actions tab > **Deploy site to GitHub Pages** > **Run workflow**, tick the box, **Run workflow**.
- The gate only covers the website. Firestore rules and the Apps Scripts are still published by hand and are not held back by it.
- To release: change the number in `public/js/version.js`, `package.json` and the first line of this file (the version check fails if they differ).
- No Firestore rules change, no Apps Script change, no new index.

## What's new in v6 - Software like IP, Guides as a page, Import from Google Sheet
- **Software Version** works like IP addresses: add as many lines as you need, each a version plus what it is for (Add button, recent-10 lists, V added for you). Both the IP and Software pages show each device once, with its entries stacked underneath.
- **Guides**: opening a guide shows it as a card in the page (Back button named after its folder, title, who-can-see and Updated pills, zoom, Full screen, **Download** for anyone who can open it). **Manage guides** is now the first item in the Admin group, above Activity Log.
- **Import from Google Sheet** (Asset Catalogue, Admin or Co-Admins ticked): Detailed and General each have their own Sheet. Rows you fill in are checked, added, then moved to an Imported tab. Needs a small script (`apps-script/sheet-import/Code.gs`); see `docs/how-sheet-import-works.md`. New v6 import templates have Software 1 to 3. No Firestore rules change.
- Upgrading from v5.25/v5.27: upload the files in the v6 zip. The Guides script does not change.

## What's new in v5.23 / v5.24 - Software Version and IP addresses
- v5.27: **Guides** (PDF manuals). Keep the PDFs, or live Google Docs (turned into a PDF automatically), in one Google Drive folder (every folder becomes a menu item, up to 5 levels, created automatically). A small Apps Script (`apps-script/guides/Code.gs`) lists them and hands them to signed-in people, so nobody needs Drive access. The app shows them in its own reader (pages draw as you scroll, zoom, full screen). The list and every opened PDF are kept on the device, so the second open is instant and works with no signal; a device that has not been online for 30 days locks them. New menu group **Guides** (Manage guides, then your Drive folders with their guides). Admins, or Co-Admins ticked **Manage guides**, choose who sees each folder or guide (Everyone, By crew role, Chosen people, Everyone except chosen people, Hidden; new things start as Not shared yet), move folders and guides up or down, see who can and cannot see each one, see a red number on Manage guides (now in the Admin menu group) for guides needing attention, set a review-every-N-months reminder, and can press Refresh PDFs now. No Firestore reads or writes for guides; no rules change. See `docs/how-guides-work.md`.
- v5.24/v5.25: rows on the two pages never open an editor by themselves; each row has a ✎ pencil (like the Catalogue), no Edit switch needed. The box is now called **Software Version** and adds the V for you; Software Version and "what it's for" offer the 10 most recent entries as a list.
- Asset Edit window: optional **Software Version** box and an **IP addresses** list (address + what it is for, **+ Add IP** for more). A bad address stops the save; an address already used elsewhere only warns.
- New side-menu pages under Operations: **IP Allocation** (every IP sorted by number, clashes in red, next free addresses per network, Networks button for the IP ranges) and **Software** (current version and the date it last changed).
- No extra reads: both pages use the assets already loaded; the Networks list is one small record read only when IP Allocation is opened.
- New columns are ticked per person in People & Access like the others; a new "IP Allocation & Software" row controls the two pages. Rules and Code.gs both need the update.

## What's new in v5.22 - bulk move to a drawer
- Rack Layout (Edit on): every list table has a **select all** box in its header, and the rack picture's **Unplaced** list has tick boxes and a **Select all**. Tick what you want, press **Move to drawer…**, type the drawer name: all of them move at once (one save per asset, no extra reads).

## What's new in v5.21 - no more zooming in on phone / iPad
- iPhone and iPad Safari zoom the page in when a text box with text under 16px is tapped, and often stay zoomed. On touch screens every text box and dropdown is now 16px, and text-size auto-adjust / double-tap zoom are off. Pinch-zoom still works. Laptops are unchanged.

## What's new in v5.20 - last edit shown in the Edit window
- Opening an asset's Edit window shows a small grey line at the bottom: "Last updated 28 Nov 2026, 15:59 SGT · by <name>". It is not shown in any list, only inside Edit. It moves whenever the asset is saved, including a rack position or drawer change.

## What's new in v5.19 - Designation and Drawer
- **Designation** (optional text on every asset, e.g. "BD 19", "Room A2"): in the add / edit form, the catalogue, Rack Layout list, search, CSV import / export (new last columns) and the Sheet backup.
- **Drawer** (optional text, e.g. "Drawer 1"): assets in the same rack with the same Drawer name show as ONE block in the Rack picture. The block has one position (all its items share it), moves with the arrows / drag / Place, and opens to list its items. Racks without drawer names look exactly as before.
- In Rack Layout with Edit on, tick rows and press **Move to drawer…** (or Take out of drawer). Needs the right to edit the Drawer column.
- v5.19.1: the **Place in rack** window can also put a loose asset straight into a drawer that already exists, and the **Drawer** box in the asset form is a dropdown of drawers already used (this rack first, then other racks); new names can still be typed.
- New columns are in the Access settings. Admins see them at once; for existing Co-Admins / Members tick Designation and Drawer under their column access (View all / Edit all do it in one click).
- New Sheet columns: after `'rackPos'` add `'designation', 'drawer'` in the two column lists in Code.gs, then Full backup. No rules change.
- No new reads: both fields live on the asset record, and nothing new is listened to. Writes happen only for assets that actually change.

## What's new in v5.18 - rack positions, faster pickers, new app icon
- **Rack Layout positions.** Each asset can have a position in its location (1 = top). The list has a **Pos** column; with Edit on, type a number to move it there (blank or 0 takes it out). A **List | Rack picture** button above each location switches to a front view of the rack (list is the default): ordered rows with the full details, first row tagged Top and last Bottom, plus an **Unplaced** list below.
- With Edit on: ▲ ▼ arrows, **+ Below**, **Place…** (a small window: asset and position) and **Number in order** work everywhere (iPad, phone, laptop); on a laptop you can also drag a row onto another row (top half = before, bottom half = after) or onto Unplaced to take it out.
- Who: Admins, and Co-Admins unless the new right *Rack Layout > Arrange assets in racks* is unticked. This writes only the asset's `rackPos` and is not logged. **Publish firestore.rules.**
- New Sheet column: add `'rackPos'` after `'faultyQty'` in the two column lists in Code.gs, then press Full backup.
- Pickers (asset search in faults, loans, etc.) no longer lag with thousands of assets.
- App icons redrawn from THE STAR white lockup on the app's dark grey.

## What's new in v5.11 - far fewer database reads, lighter log
- Loan managers keep only OPEN loans live; finished loans load when asked (search, "Finished" filter, or the button) and are kept in the browser for 3 hours. A loan that closes while the app is open is added at once.
- Full-timers keep the last 60 days of show sign-outs plus anything still signed out live; older ones load on request (3-hour copy). Discrepancy reviewers keep only pending reports live; finishing a check round reads just that round's reports.
- Edits this browser saved itself are applied from memory instead of being read back (bundles.js ownTx).
- v5.11.1: Today's two extra lists (next 7 days, next month's availability) stay on after the first visit instead of restarting every time you return to Today.
- v5.11.2: Log History opens empty and costs no reads until "Load newest 50 entries" is pressed.
- Settings > "Database reads on this device": estimated reads by list since the app was opened.
- Log History keeps: asset create/import/delete, condition and location changes (not detail edits), loans, maintenance, discrepancy review, account actions. Dropped: show sign-out/in/gear lines, crew role ticks, role template edits, auto sign-out changes, finished rounds, detail edits.

## What's new in v5.10 - fault reports mark the asset Faulty at once
- A member's fault report sets the asset to Faulty straight away, tagged "Awaiting confirmation" in the Asset Catalogue. A Co-Admin's Verify & Confirm changes the tag to "Confirmed faulty"; Reject puts the previous condition back. Any later condition change (repair, loan, check) clears the tag.
- New asset fields faultStatus and condBefore (rules: members may only set Faulty / pending together with their own report). The backup Sheet gets a "Fault status" column at the end of Inventory and Deleted Inventory (apps-script/Code.gs).

## What's new in v5.9 - sort by space / location
- Asset Catalogue sort menu: Item space A → Z / Z → A and Item location A → Z / Z → A (blanks last).

## What's new in v5.8 - people list fix
- The Admin People & Access list could save a partial copy (only the profiles the browser already held) and then never show the rest. The app now saves the people copy only from a server-confirmed answer, and copies saved before 2026-10-27 06:00 UTC are rebuilt once.

## What's new in v5.7 - frozen condition bar, Equipment Loans as a list

1. **Condition colour bar frozen** in Asset Catalogue: the Condition / Year bar and its coloured chips now stay with the search and filter row under the title row while you scroll. The four tiles (Fault reports, Repair vendor, Loan requests, Check discrepancies) sit in a row above and scroll away.
2. **Equipment Loans is a list**, like the Asset Catalogue: one line per loan (equipment, borrower, collect / return dates, status and its buttons). Click a line to open the details (who requested, reason, note, exact units, progress). 
3. **Search and filter on the Loans page**, frozen at the top: search equipment, borrower, requester, reason or unit; status filter (Requested, Return pending, Ready to collect, On loan, Overdue, Finished). Empty sections hide while you search.

4. **Identical loans share one line** in Equipment Loans (same equipment, borrower, status and dates), e.g. "1 × Digico … · 7 loans · For NCC". Click it to see each loan with its own buttons. The group line also has **Return all (n)** (for the borrower) and **Receive all (n)…** (loan managers: one check-in pop-up listing every unit, close them all at once).
5. **Phone fixes.** The top menu bar and the frozen bars now stay for the whole page on a phone (the page area was only one screen tall, so they let go after one screen of scrolling). Long Internal Asset No / Asset No / Serial No values are no longer cut off: the column widens and the table swipes sideways.

Files changed: `index.html`, `css/base.css`, `css/components.css`, `js/inventory.js`, `js/loans.js`, `tests/e2e_demo.py`. No rules change. Tests: e2e 376.

## What's new in v5.6 - pages remember their place, frozen top bars

1. **Each page keeps its place.** Leave a page (e.g. Asset Catalogue) for another and come back: it returns to the same scroll position, with the same search, filters, open categories and "Show more" state. Refreshing the browser, or being away from that page for **more than 10 minutes** (fixed), starts it at the top again. Signing out forgets everything.
2. **Frozen top bars on every page.** The title row with Import / Export / Edit / Add buttons, the search box and the filters stay at the top while you scroll: Asset Catalogue, Rack Layout, Inventory Check (tabs + search), Faults & Repairs (+ the repairs search), Equipment Loans, Show Sign-Out, Activity Log, My Availability (tabs + month), Show Calendar (month + tabs). On a phone the bar sits under the top menu bar, filters become one sideways-scrolling row and the sub-titles are hidden to keep it short.

Files changed: `index.html`, `css/components.css`, `js/shell.js`, `js/availability.js`, `js/events.js` (no rules change). Tests: e2e 356.

(v5.5 = the Co-Admin optional availability + roster order changes listed under v5.4 below.)

## What's new in v5.4 - Co-Admin tools, 20 colours, repeat shows, several venues, auto sign-out

1. **Admin tools for chosen Co-Admins.** People & Access now has an **Admin tools (Co-Admins only)** box with two ticks: *Edit asset conditions* and *Reset other people's passwords*. Both start **off** for every Co-Admin; the Admin ticks them per person (or on the Co-Admin template). A Co-Admin with *conditions* sees Settings with only the conditions part; with *reset* sees People & Access as a simple search-and-reset list (active people only, never Admins). Members can never get these.
2. **20 condition colours** (9 theme colours + 11 more), with a swatch beside the picker.
3. **Password reset by Co-Admins needs the new backup script**: paste the new `apps-script/Code.gs` into the backup Sheet's Apps Script editor (keep your own `CFG` block) and **Deploy > Manage deployments > edit > New version**.
4. **Repeat a show / maintenance call** (Availability > Shows & manpower): *Repeat...* on a show, or inside Edit details. Every week / 2 weeks / month / day (up to 26 copies) or dates you pick. Copies have no crew booked; dates that already have the same name are skipped. **Recall:** when adding a new show or call, picking a name used before fills in its times, venue, manpower and notes - change the date or anything else.
5. **Several venues on one show.** In the show / call editor and the booking pop-up, pick or type a venue and leave the box to add it as a chip; add as many as needed (e.g. Studio 1, Studio 2, Studio 5). Pages, the Calendar and the Shows Sheet show them combined: `Studio 1, 2, 5`, or `Studio 1-3` for three or more in a row (`Studio 1-3, 5`; other names stay separate: `Studio 1, 2, Gallery 3`). Stored as `jobs.venues` (list) plus `jobs.venue` (the combined text, so older records and Sheets keep working). Colour follows the first studio. Everything filled in by recall is editable.
6. **Availability is optional for Co-Admins.** They stay on the roster and can be booked, and can fill in their own days if they like, but they are never listed as "not filled", never counted or reminded (Reminders panel, Today tile, their own banner/badge).
7. **Team roster order.** Sorted by Casual ID number, lowest first (C9 before C20788); Co-Admins (full-time) right below the casuals, A-Z. Same order in the Reminders panel and Today tile.
8. **Auto sign-out when idle.** Default 15 minutes with no taps, clicks or typing (shared across open tabs); a warning with *Stay signed in* shows for the last minute. Admin changes it (Never / 10 / 15 / 30 / 60) in **Settings > Auto sign-out** (`settings/app.idleMinutes`). Not applied while an import is running.

**Upgrade:** (1) publish `firestore.rules` (no new index); (2) upload the changed files: `index.html`, `css/components.css`, `js/perms.js`, `core.js`, `shell.js`, `admin.js`, `jobs.js`, `shows.js`, `events.js`, `availability.js`, `today.js`; (3) paste the new `Code.gs` and deploy a new version; (4) tick *Admin tools* for the Co-Admins you choose.

Tests: rules 243, e2e 334, bundles 22, people 15, backup 9, shows 23.

## What's new in v5.3.1 - full-time staff sign up without a Casual ID

| Area | Change |
|---|---|
| Sign-up | New tick under Casual ID: **I'm full-time staff (no Casual ID)**. It clears and disables the Casual ID box; the profile is saved with `casualId: ""`. Casual staff still must enter one. |
| Approvals · People & Access | A blank Casual ID shows as **Full-time** (it used to say "missing"). The Admin's **Edit** Casual ID box now accepts empty = full-time, so an Admin can also switch someone either way. |
| Availability | Unchanged: Co-Admins (and anyone with "Mark own available days") still appear in the roster; full-timers just have no Casual ID next to their name. |

**Upgrading from v5.3:** upload `public/index.html`, `public/js/shell.js` and `public/js/admin.js`. No rules, index or Apps Script changes (the rules already allow a blank Casual ID).

---

## What was new in v5.3 - Today page, shared show gear, phone app, loan return date TBC

| Area | Change |
|---|---|
| **Today** (new first page) | The app now opens on **Today**. At the top, **My next show**: the next show or maintenance call you're booked on (today's first), with call time, venue + Google Maps link, your role, the team with their roles, and a **Sign out gear** button. Below, **Needs you** tiles, each only if you have the permission for it: fault reports to verify, loans to approve / receive, overdue loans, loans with return date TBC out over 30 days, shows this week short of crew, gear still signed out (⚠ when past the show date), and "N people haven't filled <next month>" with a **Remind them** button (same reminder as My Availability › Team). It uses data already loaded; bookers add 2 small reads while Today is open (this week's jobs, next month's availability copy). |
| **Shared show gear** | **Sign out gear** on the Today card (or on a job in the Show Calendar) starts that job's sign-out with the title, date and venue filled in, saved as `shows/job_<jobId>` with `jobId` and `crewUids`. The first press creates it; later presses open the same list. Everyone booked on the job can see it, **+ Add gear**, tick items back in (each tick is saved for the whole crew, 1 write) and **Sign In**. When a booker adds or removes someone on the job, the list's crew follows in the same save. Nobody else can see it (members still only see their own plain sign-outs). Full-timers see the list on the job in the **Show Calendar**: missing items or gear still out after the show get a ⚠ on the calendar chip. Sign-outs not linked to a job work as before. |
| **Phone app** | The site can be installed: Android Chrome shows **Install app** (also a button on Today); on iPhone use Safari › Share › **Add to Home Screen** (short how-to on Today). `manifest.webmanifest`, icons in `public/icons/`, and `sw.js`, a service worker that keeps a copy of the app's own files for quick loads. It always asks the server first, so an upload reaches everyone straight away; the saved copy is only used with no connection. Firebase / Google requests are never cached: live data still needs internet. On iPhone the home-screen icon uses your branding logo. |
| **Loan return date TBC** | A **Return date TBC** tick in **+ Request Loan** and in the catalogue's **On Loan** pop-up clears the date (`returnDate: ""`, `returnTbc: true`). "TBC" shows on loan cards, approvals, the catalogue loan tag, the collect message, logs and the backup Sheet. A TBC loan is never overdue. Loan managers and the borrower can **Set return date** later (logged). TBC loans out over 30 days are listed on Today. |
| **Menu names** | Maintenance → **Faults & Repairs** · Events → **Crew** · Availability → **My Availability** · Calendar → **Show Calendar** · Log History → **Activity Log** · Users & Permissions → **People & Access** · Branding → **Settings** · tagline "Inventory & Asset Control" / "Asset System" → **Gear, Shows & Crew**. The calendar's "maintenance call" job type keeps its name. Unchanged: Inventory, Asset Catalogue, Rack Layout, Inventory Check, Operations, Show Sign-Out, Equipment Loans, Admin. |

**Upgrading from v5.2.3:**
1. Publish the new `firestore.rules` (Firebase console › Firestore › Rules, paste, Publish).
2. Add one composite index (Firestore › Indexes › Composite › Create): collection `shows`, fields `crewUids` **Arrays** + `showDate` **Ascending**, query scope Collection. Wait until it says Enabled.
3. Upload to GitHub: `public/index.html`, `public/manifest.webmanifest`, `public/sw.js`, the `public/icons/` folder, `public/css/components.css`, and in `public/js/`: `today.js` (new), `shows.js`, `shell.js`, `events.js`, `jobs.js`, `availability.js`, `loans.js`, `inventory.js`, `core.js`, `perms.js`, `admin.js`, `logs.js`, `store.js`.
4. Optional: paste the new `apps-script/Code.gs` into the backup Sheet's Apps Script editor (keep your `CFG` values, including the second API key) and deploy a new version, so TBC loans show "TBC" in the Loans tab instead of a blank.

---

## What was new in v5.2.3 - Faulty opens the fault report, "No code" filter

| Area | Change |
|---|---|
| Picking Faulty | Changing an asset's condition to **Faulty** (in the table, Rack Layout or the ✎ edit form) opens the same **Log Maintenance** pop-up as the ⚠ button, with the asset filled in, so a maintenance ticket is made too. Admins / Co-Admins start on **"I've verified it - Confirmed Faulty"**, which sets the condition straight away. Members send a fault request, as with ⚠, and the condition changes once it's verified. Cancel leaves the condition as it was. In the edit form, your other changes are saved first. If the asset already has an open ticket, or you can't report faults, Faulty is simply set as before. |
| "No code" | The Catalogue's **Year of purchase** summary has a new **No code** chip next to **Needs finance code**: every asset still in use (not retired) with an empty Code / AEV, whatever its year. Click it to filter. It's also in the purchase-year filter list. "Needs finance code" is unchanged (year set, no code). |

**Upgrading from v5.2.2:** upload `public/js/core.js`, `inventory.js`, `maintenance.js` and `public/css/components.css`. No rules, indexes or Apps Script changes.

---

## What was new in v5.2.2 - Rack Layout stays quick with thousands of assets

| Area | Change |
|---|---|
| Rack Layout / Inventory Check search | Searching used to open every matching location and category on every keystroke. With 4,000 assets, typing one letter drew about 4,500 rows and froze the page for over 10 seconds. Now the search waits for a short pause in typing, and it only opens everything when there are **150 matches or fewer**. With more, a note says how many matched, and you open the location or category you want. |
| Big categories | An open category draws its first **100** rows, with a **Show all** button for the rest. **Expand all** opens only the locations when more than 1,000 assets are showing. |
| Opening a location / category | Only that location is redrawn, not the whole tree (about 15 ms instead of 150+ with 4,000 assets). With more than 40 locations, they start **closed**, so the page lists them and you open the one you want. |
| Catalogue | Draws **100 models at a time**, with **Show more** / **Show all** at the bottom (search and filters still cover every asset). Several updates arriving together are drawn once. |
| Leaving the page | Rack Layout and Inventory Check clear their rows when you switch to another page (they're redrawn when you come back), so thousands of hidden rows don't slow the rest of the site. |

**Upgrading from v5.2.1:** upload `public/index.html`, `public/js/rack.js`, `public/js/inventory.js`, `public/js/shell.js` and `public/css/components.css`. No rules, indexes or Apps Script changes.

---

## What was new in v5.2.1 - safer big imports

| Area | Change |
|---|---|
| One import at a time | While an import runs, the **Import** button says *Importing…* and can't be pressed again, the dialog can't be closed, and the browser asks before you leave or reload the page. Before this, a second click started a second import alongside the first, which caused duplicates. |
| Progress | The dialog shows **"Saving 1,200 of 4,041… Keep this page open."** It closes with a summary when everything is saved. |
| Safe to run again | Each imported row gets an id made from its contents, so **importing the same file again overwrites those rows instead of adding duplicates**. If an import stops part-way (lost connection, page closed, daily limit), it says how far it got, and you just import the same file again to finish. The app tells you first when some rows are already in. Rows imported before v5.2.1 have random ids, so they aren't matched. Use **Replace all** once to clean them up. |
| Replace all | Removes every asset that **isn't in the file** and saves the file's rows. If it stops part-way, run the same Replace again and it finishes the job. |
| Big categories | A bundle now holds up to **800** assets (was 2,000), and `firestore.indexes.json` turns off indexing for the bundle and saved-copy maps. Firestore allows 40,000 index entries per record, and every field of every asset counts about 2, so a category of about 1,000+ assets would have failed to save. Deploy indexes: `npx firebase deploy --only firestore:indexes`. |

**Upgrading from v5.2:** deploy the indexes (`npx firebase deploy --only firestore:indexes`; this adds single-field exemptions and builds nothing heavy), then upload `public/index.html`, `public/js/bundles.js`, `core.js`, `inventory.js`, `store.js` and `public/css/components.css`. No rules or Apps Script changes.

---

## What was new in v5.2 - asset conditions you can edit

| Area | Change |
|---|---|
| Asset conditions | Admins edit the condition list in **Branding › Asset conditions**, the same way as show venues. The 9 built-in conditions (Available, Deployed, Faulty, On Repair, On Loan, Missing, Decommissioned, To Check, Sold) drive loans, repairs and checks, so their names are fixed, but their **short label** and **colour** can change. Admins can **add** their own (e.g. **Upgraded**: in use, due for replacement), each with a short label, a colour and a **Counts as retired** tick (retired assets are left out of Inventory Check rounds and the location tree, like Sold and Decommissioned). An added condition can be **renamed** (assets with it move to the new name) and **removed** once no asset has it. The list is one record, `settings/conditions` (1 read per app open). Changes show up for everyone straight away. |
| Import | A CSV's Condition column matches any condition on the list (built-in or added), by **name or short label**, ignoring upper/lower case. Anything else still becomes **To Check**, and a blank cell becomes **Available**. Add a new condition in the app **before** importing rows that use it. |
| Rules | New rule for `settings/conditions`: every active user can read it, and only Admins can change it. **203 rule checks pass.** |

**Upgrading from v5.1:** publish **firestore.rules** again (`npx firebase deploy --only firestore:rules`) and upload the changed site files (`public/js/core.js`, `admin.js`, `inventory.js`, `shell.js`, `public/css/components.css`). There's nothing to build, and the Apps Scripts don't change.

---

## What was new in v5.1 - Log History and people list read less

| Area | Change |
|---|---|
| Log History | Loads only when its page is first opened (opening the app costs 0 log reads), then shows the **newest 50 entries** (50 reads instead of up to 1,000). **Load 50 older entries** under the table reads the next 50 each press. New entries still appear live. Search and filters look through the entries loaded so far; load older ones to go further back. |
| Log: useful entries only | The log (and the backup Sheet's Log tab) now records only who did what to equipment or accounts: asset adds / deletes / imports / edits, maintenance steps, loans approved / collected / returned / rejected, show sign-out and sign-in, check results, and user / access / password-reset changes. Not logged any more: crew bookings and reminders (they live in the roster and Shows Sheets), show / maintenance-call edits, loan requests / cancellations, discrepancy reports, round starts, own password changes, branding, venues, bundle builds. The list is `LOG_SKIP` in `public/js/core.js`. |
| Log PDF | Still reads what it prints (1 read per entry). With a **From / To date** filter it now reads only those days (plus a day each side), not the whole history. The dialog shows how many entries "Full history" has, where the browser can count them. |
| People list | Admins (Users & Permissions) read **one saved copy of everyone** (`peopleCopy/all`) plus only profiles changed since. Bookers who aren't Admin read `peopleCopy/active` the same way. A new sign-up, approval or role change shows straight away. The viewer's app saves a fresh copy when 30+ people have changed, or after a day. |
| `updatedAt` on profiles | Every profile save now stamps `updatedAt` (that's how "changed since" works). The "last seen" touch on app open does **not**, so "last seen" in the list can be up to a day old. Deleting someone, or moving them out of active, also removes them from the copies. |
| Daily limit message | If the free plan's daily allowance runs out, a red banner says **"Daily limit reached"** with the time it comes back (midnight US Pacific, shown in Singapore time, e.g. "Thu 3:00 pm SGT"), the sync badge says **Not live**, and a failed save says it was **not saved** (dialogs stay open with what you typed). The app checks every 5 minutes and clears the banner and restarts live updates once the database answers again. |
| Backup Sheet | All times are written in **Singapore time** (e.g. `2026-10-21 17:42:10`), and time column headers say `(SGT)`. Plain dates (show date, return date) are unchanged. Deleted assets now **move to a separate "Deleted Inventory" tab** (same columns, with `deletedAt`), so the Inventory tab only lists assets that still exist. Backup now / the nightly snapshot also move any asset no longer in the database there. Rows written before v5.1 keep their old times until they're next updated (Backup now rewrites the whole Inventory tab). **Re-deploy the backup Apps Script.** |
| No more roster Sheet | **The availability roster Google Sheet is gone**: availability, bookings and crew role ticks live only in the app. Admins / Co-Admins with **Book people** tick **SE / ST / CRS / NEW** straight in **Availability › Team** (click a role cell). All ticks are one record, `crewRoles/all`, so loading them is 1 read instead of one per person. This also removes the old roster script, whose 5-minute timer could cost up to ~1 million reads a day. The **Shows Sheet and booking emails stay**, now run by a small one-way script (`apps-script/shows/`) that the app calls after a booking or availability save. It has no timers, reads the app's saved copies plus what changed (about 5 reads + that month's shows per update), and never writes to the app. Booking emails only go out for changes a booker made, and the script checks each one against what's saved first. |
| Inventory Check ticks | Ticks load **only while Inventory Check is open** and stop when you leave it (opening the app costs 0 tick reads). A round's ticks are saved in a few shared records, `checkTicks/{roundId}_{n}`, about 200 assets each (the number is set when the round starts), so opening a 2,000-asset round mid-check is **about 10 reads instead of up to 2,000**. Each tick is a field-level save that touches only that asset, so several people ticking at once don't overwrite each other. A tick costs 1 write, plus 1 read for each person who has Inventory Check open. Finishing a round still saves the same summary to History and clears the records. |
| Rules + index | Rules for `peopleCopy` (all = Admins only; active = Admins and bookers) and `updatedAt` allowed on self-updates and sign-up. Rules for `crewRoles` (bookers tick, members can't read). Rules for `checkTicks` (a save may change only its own tick, as yourself, while the round is open). New index: `users (status, updatedAt)`. **197 rule checks pass.** |

**Upgrading from v5.0:** deploy rules **and** indexes again (`npx firebase deploy --only firestore`), re-deploy the backup Apps Script (SGT times, Deleted Inventory tab, host setup stamps `updatedAt`), **delete the old roster Sheet's script triggers** (open its Apps Script › Triggers and remove them, or just delete that Sheet), put `apps-script/shows/` into the Shows Sheet as its own bound script and deploy it as a web app (setup step 5), set `showsWebAppUrl` in config.js, and publish the site. Nothing to build: the people copy is made the first time an Admin opens the app.

**Rough reads per open, before → after:** Log History up to 1,000 → 50 (+50 per "Load older"); Admin people list ~300 → about 2 plus anyone changed since the copy; bookers' active list ~300 → about 2 plus changes.

## What was new in v5.0 - stays inside Firebase's free plan

Built for about **500 people and 20,000 assets** on the free (Spark) plan: 50,000 reads and 20,000 writes a day, about 10 GB of downloads a month.

| Area | Change |
|---|---|
| Inventory bundles | Besides one record per asset, assets are also stored in **bundles**: a few large records grouped by category (up to 2,000 assets, under 1 MB each, e.g. `wired-mics-1`, `cables-2`). The app reads bundles, so opening it costs **about 15 reads instead of one per asset**. |
| Browser copy + recent changes | Each browser keeps a **saved copy** of the bundles (IndexedDB). Everyone's app listens to one small record, `invMeta/changes`, which lists each bundle's version and the last 300 asset edits. On open, unchanged bundles come from the saved copy (0 reads), a bundle with a few listed edits is patched by reading just those assets (1 read each), and anything else is downloaded (1 read per bundle). A live edit costs everyone with the app open 1 read for the record plus 1 for the changed asset, a few KB, instead of re-sending a whole bundle. |
| Saving | Every save that touches inventory (edits, adds, deletes, imports, loans, maintenance, discrepancy approvals) also updates the asset's bundle entry and `invMeta/changes` **in the same transaction**, so they can't get out of step. A one-asset edit is 3 writes instead of 1. Non-Admin saves are capped at 10 assets each (bigger ones are split automatically) because the rules check every entry. |
| Build bundles (once) | **Branding › Inventory bundles › Build bundles**. Run it once after deploying v5.0 (it reads every asset once). Until then the app works as before and Admins get a reminder. **Rebuild** fixes anything out of step; everyone then downloads fresh bundles once. |
| Team grid (availability) | Admins / Co-Admins opening a month read **one saved copy of the month** (`availMonths/{YYYY-MM}`) plus only the people who changed since, instead of one read per person. The viewer's app refreshes the copy when 30+ people have changed, or after a day. |
| Sheets snapshot | The nightly / full inventory snapshot reads the bundles (about 15 reads) instead of every asset. **Re-deploy the backup Apps Script.** |
| Rules tested | `firestore.rules` now has rules for `invBundles`, `invMeta` and `availMonths`. A bundle entry must equal the asset as saved in the same commit, so nobody can put anything into a bundle the inventory itself doesn't say. **171 rule checks now run and pass on the Firestore emulator.** |

**Upgrading from v4.x:** deploy `firestore.rules` **and** `firestore.indexes.json` (`npx firebase deploy --only firestore`), re-deploy the backup Apps Script, publish the site, then sign in as the host and press **Build bundles**.

**Rough daily budget** (300 people opening the app once, 300 inventory edits with ~30 apps open, 1,500 availability changes, admins opening the grid 10 times): about 10,000-20,000 reads and 2,500 writes a day. In v5.0 the biggest remaining read costs were **Log History**, the **people list** and **crew roles** for bookers; v5.1 fixes the first two.

## What was new in v4.4

| Area | Change |
|---|---|
| Email verification | After signing up, Firebase emails a **verification link**. Until it's clicked the person sees *Verify your email* (with **Resend** and **I've clicked the link**), and the database refuses their requests. Admins see **✓ email verified / not verified yet** in Pending sign-ups, and **Approve** stays disabled until verified. Sent by Firebase itself (not the Sheets script's Gmail). The host's username login is exempt. |
| Sign-up | **Full name, Casual ID, email, password and confirm password are all compulsory** (marked *), checked top to bottom; passwords at least 8 characters. |
| Rack Layout | Assets with no Item Space / Item Location are grouped under **TBC** (to be confirmed), listed last. |
| Calendar | The **Calendar** tab is now live: a **month calendar** (or **list**) of every show and maintenance call - time, name, venue; click one for details and crew with roles. Admin / Co-Admin see everything (with manpower filled vs needed); members see only the shows they're on, with their role (soft bookings have a dashed outline). The placeholder **Plan** tab was removed. |
| Calendar access | **People & access** now has an **Calendar** row: *See the tab* and *See every show & maintenance call* (otherwise people only see shows they're booked on). Co-Admins get both, Members get the tab only. Existing people keep the tab automatically. Re-deploy **firestore.rules**. |
| Venue colours | Each show venue has **one colour used on every page** (Calendar, Shows & manpower, My bookings, Show Sign-Out). New venues get a free colour automatically; Admin can change it in **Branding › Show venues** (tap the dot). Maintenance calls stay yellow. Colours are saved in `settings/venues` - re-deploy **firestore.rules**. |
| Availability reminders | **Automatic:** from the **15th of every month**, members who haven't filled in **next month** see a reminder banner, a tab badge and a notice when they open the app. **Remind now:** Team roster › *Reminders* shows who hasn't filled the month (with how often they've been reminded); Admin / Co-Admin can **remind everyone not filled** or **ticked people**, again as often as needed. A reminder clears once the member marks a day, or presses **I'm not available in <month>**. In-app only (no email). |
| Availability hours | Members **tap a date** and a pop-up asks: **Available all day**, **Available at certain times** (from–to in 24-hour time, e.g. 1800 to 2300; 0000 = midnight) or, for a day already marked, **Not available**. **Mark all remaining days** asks the same once. Hours show on the calendar, in the Team roster (corner mark + hover), in the booking form and "add someone free" list, and as **hover notes** on the roster Sheet cells. Booking someone outside their hours asks first. |
| 3rd Google Sheet: Shows | One-way **compiled shows Sheet** in the team's monthly layout: a tab per month ("Oct 26"), Sunday-Saturday week blocks, names + IDs on the left, each show as a **venue-coloured block** (name · time · manpower) with the **booked crew underneath** as "Name ROLE" (**cyan = confirmed, yellow = soft**); each week's Name / ID No. list = everyone **confirmed** that week (shows + maintenance), once each, maintenance calls at the bottom. Rebuilt from the app on every change, so edits and **removals show up live**. Don't edit it by hand. |

The app now feeds **3 Google Sheets**: inventory backup (one-way), availability roster (two-way, colours), shows (one-way). *(Since v5.1 the roster Sheet is gone: 2 Sheets, inventory backup and shows, both one-way.)*

## What was new in v4.3 - Shows & manpower

| Area | Change |
|---|---|
| Booking form | Clicking a person's day in the Team roster opens a form: **Show name, Start, End, Venue, Manpower needed** (e.g. 2 ST, 1 CRS - optional), **their role**, and **Soft / Confirmed**. Every field is type-and-select and remembers past entries; times are 24-hour (`1400`; `0000` = midnight) - typing `2pm` also works. Shows already on that date are offered first - picking one joins it. |
| One record per show | All people booked on a show share one record, so **editing the time / venue once updates everyone** (it asks first and lists who is affected). |
| One show per day | A person can be on **one show per day**, plus any number of **maintenance calls** (same form, "Maintenance call" tab). |
| Shows & manpower list | New sub-tab for Admin / Co-Admin: every show and call in the month, grouped and expandable like the catalogue - name · date · time · venue · **manpower filled vs needed per role** (red = short, orange = includes soft) · who is booked, role and status (Soft / Confirmed / Withdrew / Released). Add someone free that day, remove people, edit or delete the show, or create a show before booking anyone. |
| Needs details | Days booked without a show (e.g. before v4.3) are listed with **Add details**. |
| Members | Their calendar and **Your bookings** show the show name, time, venue, their role and **their teammates**. |
| Sheet | Unchanged - colours only. Booking emails (if switched on) now include the show, time, venue and role. |

## What was new in v4.2 - Availability & bookings

| Area | Change |
|---|---|
| Availability tab | Members tap days on a month calendar to mark themselves **available** (green). Bookings show on the same calendar and in **Your bookings**: **soft booked** (orange) or **confirmed** (red), with a 🔔 notice and a tab badge for new ones. |
| Members' rules | Soft-booked days can be withdrawn (Admins see it flagged **!**); confirmed days are locked - ask an Admin / Co-Admin. Past days can't be changed. |
| Team roster | Admin / Co-Admin (with **Book people**) see everyone × days, filter by name, Casual ID or role, click a date to see who's free, and click a cell to **Soft book / Confirm / Clear**. Since v5.1 bookers also tick crew roles here. |
| Roster Google Sheet | *Removed in v5.1: everything is in the app now.* |
| Booking emails | Email on soft book / confirm / cancel, sent by the Shows Sheet's script (v5.1). **Off by default**; an Admin switches it on in the Availability tab. Username logins (the host) are never emailed. |
| Permissions | New **Availability** module: see the tab · mark own days · see everyone · book people. Members get the first two by default. |

## What was new in v4.1

| Area | Change |
|---|---|
| Host login | The host signs in with a **username** (`Starpacsound Admin`), not an email. Created and recovered from the backup Sheet's **Showbase admin** menu (Setup › 2). The username domain `@showbase.local` can't be used to sign up. |
| Passwords | Admin › People & access › **Reset password…** issues a **temporary password** (auto-generated or typed, shown once with Copy). The person signs in with it and must set their own before anything else works - enforced by the rules, not just the screen. Everyone also has **🔑 Change password** in the sidebar. Needs the Apps Script web app (Setup › 3). |
| Sign-up | **Casual ID is required** (letters, numbers, `-`, `/`; saved upper-case). Shown to Admins in Pending sign-ups (flagged if two accounts share one), searchable in People & access, and editable by Admins. |
| Add Asset › General | **Description is required** (prefilled when you pick an existing model). |
| Show Sign-Out | **Venue is required** and is a **search-and-select** list (shared `settings/venues`). Typing a new venue adds it; Admins tidy the list under **Branding › Show venues**. **Members only ever see their own sign-outs** - locked for the Member role in the app *and* in `firestore.rules`, even if the box is ticked. |
| Users & Permissions | The big matrix is replaced by a **People & access** editor: search and pick a person (or a role template) → tick features by module, rows & columns, role → **Save changes**. Nothing is written until Save; unsaved changes are counted and you're asked before switching person. One log entry per save lists what changed. |

## What was new in v4

| Area | Change |
|---|---|
| Theme | Full **light and dark** palettes with a switch in the sidebar (and on the sign-in screen / phone top bar). Follows the device until someone picks one; the choice is kept per browser. Solid, higher-contrast colours throughout. |
| Catalogue | **Year of Purchase** column beside Condition (follows the Edit lock, unlike Condition). Year filter beside the Condition filter, a **Year of purchase** tab in the mix panel, and a **Needs finance code** view (year set, Code empty). Template button removed. |
| Add Asset ▾ | **Detailed** (full form) or **General** - bulk items stored as one record with a quantity (space, location, condition, quantity; name + category so it can be found). |
| Loans ↔ catalogue | Setting an asset to **On Loan** in the catalogue opens a loan pop-up (borrower name, dates, reason) and creates a linked loan in Equipment Loans. Setting it back offers to close the loan. Loan requests now capture a **Borrower name**. |
| Inventory Check | Rounds are per **venue** (Item Space), several at once. **Finish round** freezes a summary into **History** (kept until deleted), viewable and downloadable as **PDF**. |
| Maintenance | Repairing list has **vendor**, **sent-date range**, **overdue** and **search** filters. |
| Permissions | **Feature-level** matrix: 30 features in 7 modules × templates and people, with module-wide toggles and a filter. E.g. Maintenance separates *submit*, *see everyone's requests*, *see Confirmed & Repairing*, *verify*, *repair*. |

## What was new in v3

| Area | Change |
|---|---|
| Branding | Admins set the app name and logo in **Admin › Branding**. They show in the sidebar, sign-in screen, browser tab and PDF exports. |
| Theme | Lighter slate / charcoal palette, IBM Plex type, monospace IDs; works down to phone width. |
| Navigation | Grouped sidebar: **Inventory** (Catalogue, Rack Layout, Inventory Check) · **Operations** (Maintenance, Loans, Show Sign-Out) · **Events** · **Admin** (Log History, Users & Permissions, Branding). Live badges show what's waiting. |
| Combo-boxes | Category, Brand, Model, Space, Location (and Vendor) are type-or-select everywhere: click for the list, type to filter, or type something new. |
| Catalogue | Condition stays editable with the edit lock off; **Clear all** resets every filter. |
| Maintenance | Verify and Mark Repaired use space/location combo-boxes; resolution notes are optional. |
| Rack Layout | Space › Location › Equipment type tree with in-place editing. |
| Inventory Check | Same tree with a tick box per asset, progress per location, check rounds, and **Report discrepancy** → review → approve / reject. |
| Equipment Loans | Request by equipment name (no IDs shown), 2-day notice, approver assigns exact units (auto-filled, set to **On Loan**), Collected → Return → check-in. |
| Show Sign-Out | Name the show, add gear by name + qty, tick it back in; missing items are recorded. Searchable by title, kept permanently. |
| Log History | PDF export (A4 landscape, branded header, filters, page numbers). |
| Permissions | Matrix of users × 7 tabs + 9 actions, editable role templates, per-user rows & columns. |
| Pop-ups | Browser `confirm`/`prompt` replaced by in-app dialogs. |

---

## Repo layout

| Path | What it is |
|---|---|
| `public/` | The website (GitHub Pages serves this folder) |
| `public/js/config.js` | **The only file you normally edit**: Firebase config, Sheets URL, loan notice days |
| `public/js/perms.js` | Tabs, actions, column lists, role templates |
| `public/js/bundles.js` | Inventory bundles, browser copy, recent-changes record and month copies (keeps reads low) |
| `public/js/people.js` | People list from one saved copy + only profiles changed since; stamps `updatedAt` on profile saves |
| `public/js/store.js` | Data/auth layer (Firebase, or in-memory demo with `?demo`) |
| `public/js/backup.js` | Queue that pushes every change to Google Sheets, with retry |
| `public/js/combo.js` | The type-or-select combo-box |
| `public/js/core.js` | Shared state, helpers, dialogs, write + log pipeline |
| `public/js/inventory.js` · `rack.js` · `maintenance.js` · `loans.js` · `shows.js` · `availability.js` · `jobs.js` · `events.js` · `today.js` · `logs.js` · `admin.js` | One file per module (`today.js` = the Today page) |
| `public/manifest.webmanifest` · `public/sw.js` · `public/icons/` | Install as a phone app: name, icons, theme colour; service worker (network first, never caches Firebase) |
| `public/js/pdf.js` | Shared PDF report layout (Activity Log, Inventory Check history) |
| `public/js/shell.js` | Sign-in, routing, live subscriptions, branding, badges (loads last) |
| `public/css/base.css` · `components.css` | Theme tokens + layout · module styles |
| `public/vendor/` | jsPDF 2.5.2 + AutoTable 3.8.4 (MIT), bundled so PDF export works offline |
| `firestore.rules` | **Server-side security** |
| `apps-script/` | Google Apps Script for the inventory Sheets backup (+ password resets, host account) |
| `apps-script/shows/` | Google Apps Script bound to the **Shows** Sheet: rebuilds the monthly shows tabs and sends booking emails (one-way, called by the app) |
| `tests/` | Rules tests (Firestore emulator) + browser end-to-end test (demo mode) |
| `.github/workflows/` | Auto-deploy to Pages; test (and optionally deploy) the rules |

---

## Firestore data model

| Collection / doc | Holds | Who can write |
|---|---|---|
| `settings/app` | `appName`, `logo` (resized image, ≤ ~300 KB) | Admin (anyone can read, for the sign-in screen) |
| `settings/roles` | Co-Admin and Member templates (features, rows, columns) | Admin |
| `settings/conditions` | `list[]` of `{name, short, color, retired}`: built-ins + Admins' own conditions | Everyone active reads · Admin writes |
| `settings/venues` | `list[]` of show venues | Admin · people who can sign out may only **add** |
| `users/{uid}` | `casualId`, `mustChangePassword` (+ `tempPasswordSetAt/By`, `passwordChangedAt`), `role`, `status`, `isPrimary`, `perm{module:{feature}}`, `viewCols`, `editCols`, `viewCats`, `editCats`, `updatedAt` (stamped on every save except last seen) | Admin (self: name / last seen; Casual ID set at sign-up, Admin-only after) |
| `inventory/{id}` | Asset fields, `kind` (detailed / general), `qty` (general), `yearOfPurchase`, + `wfCol/wfRef/wfStep` tag on workflow moves | Edit rights · workflows · Admin |
| `maintenance/{id}` | Ticket: `stage` request → confirmed → repairing → closed / rejected | Anyone raises; Manage maintenance runs it |
| `loans/{id}` | `borrowerName`, `source` (request / catalogue), `items[]`, `collectDate`, `returnDate` (`""` with `returnTbc: true` = TBC), `reason`, `status`, `assigned[]`, `history[]` | Requester: create / cancel / Collected / Return / set a TBC return date · loan managers: the rest · catalogue lenders: create catalogue loans |
| `shows/{id}` | `title`, `showDate`, `venue` (required), `items[{name, qty, accounted}]`, `status` out/in, `missingCount`; job sign-outs (`shows/job_<jobId>`) also `jobId`, `crewUids[]` (copied from the job) | Owner while out · job sign-outs: everyone on the job's crew (add gear, tick, sign in; lines can't be removed) and bookers (crew list only, must match the job) · never deleted (primary Admin only) |
| `audits/{roundId}` | Check round: `venue`, `name`, `status` open/closed, started/closed by + at, frozen `summary` (total, checked, discrepancies, items) | Start/finish: rounds permission · delete: history-delete permission |
| `checkTicks/{roundId}_{n}` | A round's ticks, ~200 assets per record: `ticks{assetId: {checked, at, by, byName, byUid}}`, `last` (cleared when the round finishes; the round's `shards` says how many) | Anyone with the Check tab, while the round is open |
| `discrepancies/{id}` | `current{}`, `proposed{}`, `missing`, `note`, `status` | Reporter creates · Manage checks reviews |
| `avail/{uid}_{YYYY-MM}` | One person, one month: `avail[]` free days (incl. booked), `soft[]`, `conf[]`, `withdrawn[]`, `name`, `casualId`, `times{day: "HH:MM-HH:MM"}` (no entry = all day) (days are `"01"`…`"31"`) | Member: own free days, withdraw soft · bookers: bookings · the roster Sheet script (as project owner) |
| `crewRoles/all` | `roles{uid: [..]}`, `updatedAt`, `updatedBy` - every crew role tick (SE / ST / CRS / NEW) in one record | Bookers tick them in My Availability › Team · readable by Admins / Co-Admins (see-everyone or booking rights), never members |
| `jobs/{id}` | One show or maintenance call on one date: `kind` show/maint, `date`, `month`, `title`, `start`, `end` (HH:MM), `venue`, `manpower[{role, qty}]`, `notes`, `crew[{uid, name, casualId, role}]`, `crewUids[]` | Bookers (Admin / Co-Admin) · readable by bookers and by the people on it |
| `settings/rosterLists` | Remembered `titles`, `maintTitles`, `roles`, `times` for type-and-select | Bookers |
| `reminders/{id}` | `month`, `uids[]`, `byUid`, `byName`, `at` - an availability reminder | Bookers create · members read the ones naming them · can't be edited |
| `settings/availability` | `emailOnBooking` | Admin |
| `logs/{id}` | Append-only audit trail | Everyone appends their own; primary Admin resets |
| `invBundles/{bid}` | `cat`, `v`, `items{assetId: asset}`, `last[]` - copies of up to 800 assets of one category | Saved automatically with every inventory save (each entry must match the asset) · Admin builds |
| `invMeta/changes` | `seq`, `bundles{bid: {cat, v, n, sz}}`, `recent[{s, b, id}]` (last 300 edits) | Moves on by one with every inventory save · Admin builds |
| `availMonths/{YYYY-MM}` | `rows{availDocId: doc}`, `mark`, `builtAt`, `n` - one copy of a whole month for the team grid | Admins / Co-Admins who can see everyone's availability |
| `peopleCopy/all`, `peopleCopy/active` | `rows{uid: profile}`, `mark`, `builtAt`, `n` - one copy of every profile (all) or of active people (active) | all: Admins · active: Admins and bookers |

**Upgrading from v3:** profiles stored `tabs{}` + `can{}`. The app translates them on the fly, but the v4 rules only read `perm{}`. After deploying, open **People & Access** and pick each template and click **Apply to N …** (or save any person, which writes their full `perm` map). `settings/audit` is no longer used.

---

## Setup (about 20 minutes, once)

### 1. Firebase
1. Firebase console → project **starpac-audio** → **Authentication → Sign-in method** → enable **Email/Password**.
2. Optional: **Authentication → Templates → Email address verification** - set the sender name (e.g. "STAR Inventory") and wording of the verification email. Tell people to check spam / junk the first time.
3. **Authentication → Settings → Authorized domains** → add `<your-github-username>.github.io`.
4. Test and deploy the security rules (needs Node 18+ and Java 11+):
   ```bash
   npm install
   npm run test:rules      # rule checks on the local emulator
   npx firebase login
   npm run deploy:rules
   ```
   > ⚠️ Deploying these rules **locks out the old STAR Inventory page** (it has no login). Move your team to this app first.

### 2. Create the host (primary Admin) - do this right after step 3
The host signs in with a **username** (`Starpacsound Admin`) instead of an email. Everyone else uses their real email.
1. Finish **step 3** (backup Sheet + Apps Script), then **reload the Google Sheet**. A **Showbase admin** menu appears.
2. **Showbase admin → Set up / recover host account…** → type the host password → OK. (First run: Google asks you to authorise.)
   This creates the login and its primary-Admin profile. The password is never stored in any file.
3. Open the app and sign in with **Username:** `Starpacsound Admin` + that password. Set the name and logo in **Admin › Branding**, then approve everyone else in **People & Access**.

**Forgot the host password?** Run the same menu item again and type a new one. Only someone who can edit the Sheet *and* owns the Firebase project can do this.
To change the host username, edit `HOST_USERNAME` in `apps-script/Code.gs` (the sign-in address is derived from it, e.g. `starpacsound.admin@showbase.local`).

### 3. Google Sheets backup
1. Create a Google Sheet (e.g. "STAR Inventory - Backup"), then **Extensions → Apps Script**.
2. Replace `Code.gs` with `apps-script/Code.gs`. In Project Settings tick *Show "appsscript.json"* and replace it with `apps-script/appsscript.json`.
3. **Deploy → New deployment → Web app**: *Execute as* **Me**, *Who has access* **Anyone**. Authorise, copy the `/exec` URL.
   (If you deployed v2 before: **Deploy → Manage deployments → Edit → New version** so the new tabs are used.)
4. Paste the URL into `public/js/config.js` → `sheetsWebAppUrl`, commit and push.
5. Optional safety net: run `installNightlySnapshot` once in the Apps Script editor (rewrites the Inventory tab every night at 3 am SGT).

**Password resets also run through this web app**, so:
- Deploy it with the **same Google account that owns the Firebase project** (it sets passwords with that account's access).
- The extra scopes in `appsscript.json` (`identitytoolkit`, `cloud-platform`) will show up on the authorise screen - that's expected.
- If a reset says *Firebase refused the change (403)*, the deploying account isn't an Owner/Editor of the Firebase project.

"Anyone" only makes the URL reachable. Every request must carry a valid Firebase sign-in token for an **active** user or Apps Script rejects it. Keep yourself the only Editor of the Sheet; share it with other Admins as Viewer only (an Editor can change the script, which runs with your Google rights).

### 4. GitHub
```bash
git remote add origin https://github.com/<you>/star-showbase.git
git push -u origin main
```
Repo **Settings → Pages → Source: GitHub Actions**. Every push to `main` runs the automatic checks and, only if they all pass, redeploys the site (see `.github/workflows/deploy-pages.yml`). Allow about 15 minutes.


### 5. Shows Sheet + booking emails (optional, any time later)
1. Create a **new** Google Sheet (e.g. "STAR Shows") - not the backup one. **Extensions → Apps Script**.
2. Replace `Code.gs` with `apps-script/shows/Code.gs` and `appsscript.json` with `apps-script/shows/appsscript.json`. Optionally set `APP_URL` (link in emails). Venue groups and colours are `VENUES` at the top: any venue with "theatre"/"theater" → THT (red), "terrace" → TERRACE (orange), "loft" → LOFT (green), "studio"/"gallery" → GAL/STU (blue), anything else → Other (purple). Maintenance calls have no colour.
3. **Deploy → New deployment → Web app**: *Execute as* **Me** (the Firebase project owner), *Who has access* **Anyone**. Copy the `/exec` URL into `public/js/config.js` → `showsWebAppUrl`, push.
4. That's it: there are no timers or menus. Each booking / availability / show save in the app rebuilds that month's tab (e.g. "Oct 26"). Crew rows read **Name ROLE** - **cyan = confirmed, yellow = soft**; the Name / ID No. list for each week shows everyone **confirmed** that week, once each, in ID order. Share the Sheet **view-only**; edits there are overwritten.
5. Booking emails: an Admin switches them on in **Availability** (off by default). They come from the Google account that deployed the script.

---

## Permissions

Admin always has full access. Everything below is per person, starting from the role template (People & Access: pick → tick → Save). **Today** is open to everyone and only shows what each person has permission for.

| Module | Feature | Co-Admin | Member | Server-enforced |
|---|---|---|---|---|
| Catalogue | See the tab · Export CSV | ✅ · ✅ | ✅ · ❌ | UI |
| | Add detailed · Add general · Delete | ✅ · ✅ · ❌ | ❌ | ✅ |
| | Import CSV (also needs Add detailed) | ✅ | ❌ | UI |
| Rack Layout | See the tab | ✅ | ✅ | UI |
| Inventory Check | See & tick · Report discrepancies | ✅ | ✅ | ✅ |
| | Start/finish rounds · Review discrepancies · History & PDF · Delete history | ✅ | ❌ | ✅ |
| Faults & Repairs | See the tab | ✅ | ✅ | UI |
| | Submit requests | ✅ | ✅ | ✅ |
| | See everyone's requests · See Confirmed & Repairing | ✅ | ❌ (own only) | ✅ |
| | Verify / reject · Send to repair / mark repaired | ✅ | ❌ | ✅ |
| Loans | See the tab · Request | ✅ | ✅ | ✅ (request) |
| | See everyone's · Approve/assign/receive · Set On Loan from catalogue | ✅ | ❌ | ✅ |
| Show Sign-Out | See the tab · Sign gear out | ✅ | ✅ | ✅ (sign out) |
| | See everyone's shows | ✅ | 🔒 never (own + the shared lists of jobs they're booked on) | ✅ |
| Activity Log | See the tab | ✅ | ❌ | ✅ |
| | Download PDF | ✅ | ❌ | UI |
| Data scope | Columns see / edit, categories see / edit | all | all / none | Edit ✅ · column visibility UI only* |

\* Firestore sends whole documents, so a hidden column can still be read in the browser's developer tools. If a column is truly confidential it must move to a separate collection.

**Condition vs Year of Purchase:** Condition ignores the Edit lock (still needs the Condition edit right); Year of Purchase and every other column need the lock switched on.

## Workflows

**Maintenance**  Report fault → ① Requests → *Verify & Confirm* (condition, move-to space/location) → ② Confirmed Faulty → *Send to Repair* (vendor, date) → ③ Repairing → *Mark Repaired* (condition, space, location, serial, cost, notes optional) → back in the catalogue.

**Loans**  Request (names + qty, collect ≥ 2 days ahead, return ≥ collect or **Return date TBC**, reason optional) → approver assigns exact units (details auto-fill, units → On Loan) → borrower **Collected** → borrower **Return** → approver checks each unit in (condition, space, location). Approvers can also reject, or cancel an approved loan (units go back to their previous condition).

**Show Sign-Out**  Title + date + venue (required, pick from the list) → add gear by name and quantity → after the show, tick what's back → **Sign In**. Unticked lines are recorded as missing and logged. Show lists don't change catalogue status, because they're names, not specific units. **For a calendar show** use **Sign out gear** on Today or the job in the Show Calendar: the list is shared with everyone booked on the job, any of them can add gear, tick items (saved for all) and sign it in.

**Inventory Check**  A manager starts a round for one venue (Item Space). Everyone ticks what they can see; several venues can run at once. **Finish round** saves a frozen summary (verified / not found per item) to **History**, downloadable as PDF and kept until someone with permission deletes it. **Report discrepancy** proposes changes (counted quantity for bulk items) or marks an item missing; nothing changes until a manager approves it.

**Lending from the catalogue**  Pick **On Loan** in an asset's Condition. A pop-up asks for the borrower name, dates and reason, and creates a loan that's already out in Equipment Loans. Pick another condition later and the app offers to close that loan.

---

## Testing
```bash
npm run test:small      # every small check in tests/*.test.cjs, one after another (no install, no browser):
                        #   version in step, release gate, bundles, people, backup Sheet, Shows Sheet, Guides, Sheet import
npm run test:rules      # security-rule checks on the Firestore emulator (needs Java and `npm install`)
npm run serve           # http://localhost:8765/?demo
pip install playwright && python3 -m playwright install chromium
npm run test:e2e        # the walk-through: browser checks in demo mode (needs `npm run serve` running)
```
Each small check can also be run on its own (`npm run test:guides`, `npm run test:sheetimport`, `npm run test:version` …).
GitHub runs all three groups on every upload and publishes the site only when they pass.

## Security checklist (before go-live)
1. `npm run test:rules` passes, then `npm run deploy:rules`.
2. Strong host password (set via the backup Sheet's **Showbase admin** menu).
3. Sheet sharing: **backup** = you are the only Editor, other Admins Viewer · **shows** = view-only.
4. Firebase › Authentication › Settings › **Authorized domains**: only your GitHub Pages address (plus localhost for testing).
5. Google Cloud › APIs & Services › Credentials: restrict the **browser API key** to your site (HTTP referrers) and to the Identity Toolkit + Cloud Firestore APIs. The two Apps Scripts can't use that key (Apps Script sends no referrer, so backups, password resets and the Shows sync would stop): create a **second API key** restricted to the **Identity Toolkit API** only, with no application restriction, and paste it into `CFG.FIREBASE_API_KEY` in both `Code.gs` files **in the Apps Script editor only**. Don't commit that key to the GitHub Pages repo.
6. Optional: Firebase **App Check** (reCAPTCHA) to stop scripted sign-up spam.
7. Keep Admins few; Co-Admins get exactly the features they need.

What is enforced where: the **database rules** enforce every permission (approval, verified email, temporary-password lock, features, rows, bookings, crew-role privacy). The **Apps Scripts** accept only signed-in, verified, approved users, re-read data from Firestore themselves (nothing the browser sends is written to a Sheet as-is), and write all text so Sheets can't treat it as a formula.

## Known limits
- Hidden **columns** are hidden in the app only - Firestore sends whole asset records to anyone allowed to see that row.
- Someone given a temporary password could clear the "must change" flag with a crafted request and keep the temporary password (which the Admin knows). Low risk; reset again if in doubt.
- Log entries are written by the signed-in user's browser: they can't be edited or deleted, but a rogue approved user could add a misleading one.
- Booking emails come from the Gmail account that deployed the shows script: about 100 / day on a free account.
- Photo / video attachments need Firebase Storage (Blaze plan) - not included.
- A restricted user could see at most 30 categories before the bundles are built (a Firestore query limit); with bundles there's no limit.
- Bundles: the browser copy can be cleared by the browser (e.g. Safari after 7 days without a visit, private windows). That just means one full download (about 15 reads). Everyone's inventory saves also update one shared record (`invMeta/changes`), which Firestore handles at about one save per second sustained - far above normal team use; clashing saves retry automatically.
- The month copy for the team grid and the people copy rely on each device's clock (with 10 minutes' leeway); they are rebuilt from scratch at least once a day.
- Activity Log search and filters only look through the entries loaded so far (newest 50 + any you load). The PDF reads straight from the database, so it always covers the full range you pick.
- Removing someone's login entirely is done in Firebase console → Authentication; the app can disable them instantly.
- The Sheets backup is pushed from the browser. If a tab closes mid-send the change is retried on that browser's next visit; the optional nightly snapshot covers the rest.
- General (bulk) items are one record: a loan or condition change applies to the whole batch. Split the batch (edit the quantity and add a second record) if part of it goes out. Faulty units are the exception (v5.13): a fault report on a bulk item names how many units are faulty, the line stays Available and shows "N available · M faulty".
- PDF export uses standard PDF fonts, so non-Latin characters (e.g. Chinese names) are dropped from the PDF. They still show in the app and the CSV.
- Members see shared job gear lists from the last 60 days (plus any they open from Today or the calendar). Older ones stay in the database and full-timers still see them all.
- The installed phone app still needs internet for data; with no connection it opens but can't load or save anything. iPhone only installs from Safari.

## v5.13 - faulty units of a general (bulk) asset
- A fault report on a general asset asks "Faulty units" (1 to the units still available). The asset keeps its condition; `faultyQty` counts the faulty units and `faultPendingQty` those awaiting a Co-Admin. The catalogue shows "N available · M faulty" and "M awaiting confirmation" under the Qty.
- Several reports can be open on one general asset at once. Confirm can take fewer units than reported (the rest go back to available); Reject takes the whole report off; Send to repair leaves the count; Fixed / Repaired puts the units back (a retired condition removes them from the quantity instead).
- Rules: `isUnitFaultReport` lets a member raise the counts by exactly the units in their own report; the other steps are normal workflow writes (`faultyQty`, `faultPendingQty` added to `wfKeys`). Backup Sheet: `faultyQty` appended to the Inventory and Deleted Inventory columns.

## v5.14 - model sub-groups in Rack Layout and Inventory Check
- A rack category with more than 8 assets and at least 2 models splits into one sub-group per brand + model (e.g. Wireless > Shure ADX 2, Sennheiser EW-DX SKM-S). Each shows its count, the model's description and condition pills (or check progress), and opens on its own. Short categories stay a plain table. Expand all opens the sub-groups too.

## v5.15 - edit a repair job at the vendor
- Faults & Repairs > At the repair shop: each job has an **Edit** button (people with the Repair permission) to change the vendor name, date sent, expected return and notes. The change is written to the ticket history and the Activity Log ("Repair details edited"). No rules change: repairers could already update tickets in the repairing stage.

## v5.16 - iPad fixes
- The page area no longer has top padding of its own; each page has the gap inside it (`.main > .view`), so frozen bars stick flush to the top in every browser (iPad Safari left a gap above them that content scrolled through).
- While the on-screen keyboard is up on a wide screen (iPad), `syncViewport` in shell.js sizes the app to the visible area (`--app-h`), keeps the page at the top and scrolls the focused box into view inside the page area. Safari used to pan the page instead, which put taps out of step (top or bottom row selected).
- Not testable without a real iPad: tested here with a 1180px-wide window and a mocked visual viewport.

## v5.17 - Inventory Check by item
- Start new round: **Check by** a venue (as before) or an item. An item round covers one category, or one model inside it (brand + model), in every venue where it is stored; retired assets are left out. The round's `venue` field holds the label (`Item · Wireless › Shure ADX 2`) and the audit also records `scopeType: "item"`, `category` and `model`. A venue round and item rounds can be open at the same time, one open round per label. Finishing, History and the PDF work as before. No rules change (the audits rules don't limit these fields).
