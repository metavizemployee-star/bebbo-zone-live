# Bebbo Zone

Play. Talk. Laugh. Repeat. A party room with Truth & Dare, Ludo, chat, voice and synchronized music.

It is a plain static website (HTML, CSS, JavaScript). Supabase handles accounts, data and live updates. Vercel hosts the files. There is nothing to install or build.

## Setup

### 1. Create a Supabase project
Go to supabase.com, press **New project**, and wait until it is ready.

### 2. Create the database
Open **SQL Editor > New query**, paste everything from `supabase_schema.sql`, and press **Run**. If Supabase warns about "destructive operations", that is the script replacing its own old rules, so continue. You can run the file again later without losing data.

### 3. Turn off email confirmation
Open **Authentication > Sign In / Providers > Email** and switch off **Confirm email**.
Supabase's built-in email sender is only for testing, so your friends would not receive the confirmation link. To verify emails later, connect your own SMTP sender and switch it back on.

### 4. Paste your keys
Open `js/supabase.js` and fill in the two lines at the top:

```javascript
const SUPABASE_URL = "https://xxxxxxxx.supabase.co";
const SUPABASE_ANON_KEY = "your publishable or anon key";
```

Both are in Supabase under **Project Settings** (API Keys / Data API), or behind the **Connect** button.
These two values are safe in a public website. **Never** paste the `secret` or `service_role` key.

### 5. Test on your computer
Open the folder in VS Code, install the **Live Server** extension, right-click `index.html`, and choose **Open with Live Server**.
To test with two players, use a normal window and a private window with two different accounts.

### 6. Push to GitHub
Create an empty repository on GitHub, then run this in the VS Code terminal:

```bash
git init
git add .
git commit -m "Bebbo Zone"
git branch -M main
git remote add origin https://github.com/YOUR_NAME/bebbo-zone.git
git push -u origin main
```

### 7. Deploy on Vercel
1. On vercel.com choose **Add New > Project** and import the repository.
2. Framework Preset: **Other**. Leave the build command and output directory empty.
3. Environment variables: **none needed**. A static site cannot read them, so the keys live in `js/supabase.js`.
4. Press **Deploy**.

### 8. Tell Supabase your live address
Open **Authentication > URL Configuration**. Set **Site URL** to your Vercel address and add `https://YOUR-SITE.vercel.app/**` under **Redirect URLs**.

## Change things

| What | Where |
| --- | --- |
| Truth and Dare questions | the two lists at the top of `js/truth-dare.js` |
| Songs | put the file in `assets/music/`, add a line at the top of `js/music.js` |
| Colours | the top of `css/style.css` |
| Players per room (10) | `join_room` in `supabase_schema.sql` |

The three included songs were generated for this project, so there is no other owner to ask.

## Ludo rules used here
- A 6 brings a token out. A 6, a capture, or getting a token home gives another roll.
- Three sixes in a row lose the turn.
- Star squares and coloured start squares are safe.
- A token needs the exact number to get home. The first player with all four home wins.
- With two players, they sit in opposite corners.

## How live updates work

| Event | Carried by |
| --- | --- |
| Player joined or left, mic status, host change | `rooms` updates |
| Chat | `messages` inserts |
| Truth & Dare, Ludo, music | `game_state` updates |
| Voice offers, answers, ICE candidates | private channel `room:{roomId}` |

Browsers can read only their own rooms. The database makes every dice roll and checks every move.

## Known limits
- **Voice on some mobile networks:** calls go directly between browsers. Some mobile and office networks block that. The player list then shows "Voice can't connect", and everything else keeps working. Fixing it needs a TURN relay server, which is an extra service.
- **Voice group size:** best with about 6 people or fewer talking.
- **Closed tabs:** someone who closes the tab without pressing Leave disappears after about 90 seconds.
- **iPhone volume:** the volume slider has no effect on iPhones. Use the phone's volume buttons.

## Problems?

| You see | Do this |
| --- | --- |
| Yellow "Setup needed" bar | Paste your URL and key in `js/supabase.js` |
| "Database is not set up" | Run `supabase_schema.sql` (step 2) |
| "Confirm your email first" | Switch off Confirm email (step 3), then register again with a new email, or delete the old user under Authentication > Users |
| Status stays on "Reconnecting" | Run `supabase_schema.sql` again, then check that Realtime is enabled in the Supabase project |
| Microphone button gives an error | Voice needs `https://` or `localhost`. Opening the file directly does not work |
