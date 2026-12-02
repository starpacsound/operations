# How Guides work (and how to rebuild them)

**Where everything lives**

| What | Where |
| --- | --- |
| The guides (PDF files, or live Google Docs) | One Google Drive folder, owned by the Google account that owns the Firebase project. Folders (any depth up to 5) = menu sections. |
| Who can see what, review dates | Saved inside the Guides script (Apps Script "script properties"). Nothing in Firestore. |
| The list and PDFs on each phone | The phone's own browser storage. Deleted on Sign out. |
| The script address | Saved once by an Admin in the app (Manage guides). It is stored in `settings/app` as `guidesUrl`. |

**What people need:** only their Showbase login. They never open Drive.

**What the script checks on every call:** the person's sign-in, that their account is approved, their role and ticks. Members never receive a PDF they are not allowed to see, even if they guess its id.

**Costs and speed**
- Guides add no Firestore reads or writes from the app. The script reads each person's profile once per 5 minutes (cached).
- The list is kept on the phone and re-checked at most every 10 minutes while the app stays open. A re-check that finds nothing new sends back a tiny answer.
- Each PDF downloads once per version. Opening it again is instant and works offline.
- PDFs over 15 MB are listed but not opened. Shrink them first (Drive or any PDF tool).

**Offline lock:** a device that has not been online for 30 days will not open saved guides until it connects once.

**Honest limits:** the 30-day lock discourages sharing; it cannot stop someone photographing a screen.

## If something is lost

1. **Script lost or account changed:** create a new project at script.google.com, paste `apps-script/guides/Code.gs` and `appsscript.json`, Deploy > New deployment > Web app (Execute as Me, Anyone), run `setupTriggers` once, then in the app open Manage guides, paste the new address and the Drive folder link. All PDFs are still in Drive. Only "who can see what" and review dates must be set again (new guides start hidden from Members).
2. **Drive folder lost:** restore it from Drive's bin (Drive keeps deleted files 30 days), or make a new folder, put the PDFs back and press "Use this folder".
3. **Keep a copy of the settings (recommended once a year):** open Manage guides and take a screenshot of the page. It shows each guide's audience and review period.
4. **Moving to another owner:** make the new owner the owner of the Drive folder, deploy the script from their account, then paste the new address in Manage guides.

## Handing over to a new Admin
Give them: the Drive folder, edit access to the script project (Share in Apps Script), and an Admin login to the app.

## Live Google Docs
A Google Doc placed in the folder is turned into a PDF when someone opens it, so editing the Doc updates the guide (after the 15-minute refresh, or press Refresh PDFs now). Docs are not size-checked until opened.

## Folders
Every Drive folder becomes a menu item under Guides, up to 5 levels deep (for example Theatre > Front of House > Rigging). Up to 150 folders and 300 guides per folder are read. Folders with nothing in them are left out. Files sitting directly in the main Guides folder go into a section called General. Nothing needs creating in the app: add, rename or move a folder in Drive and it appears after the next 15-minute refresh (or Refresh PDFs now).

## Who can see what
Set per folder or per guide in Manage guides (found under Admin in the side menu): Everyone, By crew role (SE, ST, CRS, NEW, from Availability > Team), Chosen people, Everyone except chosen people, or Hidden. In the same window, "Show who can see this now" lists the names that can and cannot see it. A guide or folder with no setting of its own follows the folder above it; every setting on the way up must allow the person. Anything nobody has set yet shows "Not shared yet" and is seen only by editors (Admins, and Co-Admins ticked Manage guides). Members never receive the PDF or even the title of something they may not see.

## Order
Folders and guides show A to Z by default. In Manage guides the up and down arrows move a folder or guide among those beside it. The order is saved in the script (no Firestore), and Members see it too. New folders and guides go to the bottom until moved.

## v6 notes
- A guide opens as a card in the page; **Download** saves the PDF (the copy already on the device) for anyone who can open it.
- Manage guides is the first item in the Admin group.
- The Guides script is unchanged from v5.27: do not paste it again.
