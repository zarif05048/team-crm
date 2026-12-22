# A CRM for another clinic business

Same code, its own Vercel project, its own Supabase project, its own keys.
Never add a second clinic business to an existing database.

**The clinic makes its own accounts and types its own passwords** (Supabase,
Vercel, OpenRouter). Vercel's free plan is for non-commercial use: check the
terms or take the paid plan before selling it.

1. **CMS**: the brand exists in Settings → Clinic & Branches → All brands.
2. **Settings file**, kept outside this public repository — see the example at
   the top of `scripts/new-brand.mjs`. Branch names exactly as in the CMS.
   Leave out what is not known: the bot then passes that question to staff.
3. `node scripts/new-brand.mjs settings.json <folder outside this repository>`
   writes `setup.sql` and `vercel.env`.
4. **Supabase**: new project. Choose the region **Southeast Asia (Singapore)** before creating it: "Auto" may pick Tokyo, and it cannot be changed later. → SQL Editor → paste `setup.sql` → Run.
5. **Vercel**: new project from this repository's `master`, region `sin1`. Fill
   the empty lines of `vercel.env` and add them all, then deploy.
   `NEXT_PUBLIC_…` values are read when it builds: after changing one, redeploy.
6. **First admin**: Supabase → Authentication → Users → Add user. The first
   account is the admin. Then Authentication → Sign In / Providers → switch
   **Allow new users to sign up** off, and leave Email on.
7. **CMS**: All brands → CRM & bots → save the CRM's address.
8. **Check** `https://<crm>/api/version`: `clinic` is the brand's code and
   `botReady` is true. If not, the CRM shows a yellow line saying why, and the
   bot answers nobody until it is put right.
9. Open CRM from the brand's own CMS; try the bot at `/chat/<branch>`.

What the bot knows: the branches in the settings, the brand's price list, rota
and medicine list from its CMS, and what its admins write on the CRM's **Bot** page
(table `bot_rules`): the bot's name, addresses and hours, promotions, panels,
policies, common questions, manners. The page has a test chat and a history.
The medical safety rules cannot be changed there.
Everything else goes to staff (`src/lib/ai/brand-prompt.ts`). Posters, the
sunat form and the surgery list are Klinik Hijraa's only.

## Its WhatsApp bots

The same settings file, with `"alert"` (who hears when a line is down) and, for
a separate promotions number, `"marketing"`. In the bot program's folder:

1. `node new-brand-bot.mjs settings.json <new folder>` writes the program, its
   lines and an `.env` with that clinic's blanks.
2. The clinic's own PC, on all day: copy the folder there and follow
   `READ-ME-FIRST.txt` in it. Reminders and campaigns start switched off.
3. Later versions: `node publish-brand.mjs <that clinic's .env>` sends what
   Klinik Hijraa's own lines already run. Never `ship.mjs`.

A clinic never receives Klinik Hijraa's `.env`: its database key could change
Klinik Hijraa's own bots.

## Its Facebook, Instagram, Google reviews and TikTok

The clinic's admin does this alone, in its CRM: **Settings → Channels → Connect**.
A setup helper answers questions there, in Malay or English, beside the steps.
The clinic makes its own free app at Meta, Google and TikTok, puts the keys in
the boxes (checked with the company, stored sealed in `channel_apps`), and signs
in. Nothing is set on Vercel. Start Google and TikTok early: both must approve
the clinic first, which can take up to two weeks. Never give a clinic Klinik
Hijraa's app keys: they could answer as Hijraa's pages.

Not covered yet: patients asking the bot for their own record, lab report or a
new appointment date, which goes to staff.

Once the shared connection service is open, there is a shorter way for
all four: set `CONNECT_URL` and `CONNECT_KEY` on Vercel
(made with the service's `node clinic.mjs add`), and the admin only signs in.
