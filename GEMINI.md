# Rules for Gemini (Antigravity) in the Hijraa team CRM

Read `AGENTS.md` and `CLAUDE.md` in this folder first. This is a Next.js version
with breaking changes — read the guide in `node_modules/next/dist/docs/` before
writing Next.js code.

## Deploying
- The branch is `master`, not main.
- Ship with `node scripts/ship.mjs` — it runs every check, then pushes, and the push
  deploys. `node scripts/ship.mjs --check` runs the checks only; `--status` shows what is live.
  The owner wants every finished change shipped — no need to ask.
- Before shipping: `git pull --rebase origin master`. Claude and Hermes push here too;
  never force-push.
- A bad deploy: `git revert <commit>` and ship again.

## Patient data and secrets — never
- Never open, print or copy `.env*` or any key file. Secrets on Vercel/Render are
  added by the owner, never by you.
- Never print patient names, phone numbers or message contents.
- The CRM's Supabase is on the FREE plan and already near its limits: never poll
  Supabase faster than once a minute; prefer realtime. Count requests per day before
  adding any schedule, webhook or polling.

## The owner's standing rules
- Keep everything free; say the price before anything paid.
- Write "cyst", never "sista". The bots never name the director, owner or boss.
- No bulk WhatsApp sending except through the marketing line or by staff by hand.

## Other systems (not this folder)
- The clinic CMS is `C:\Users\Asus\Desktop\klinik-hijraa-cms` (a push to `main` deploys).
- The WhatsApp bots ship ONLY with `node ship.mjs` in
  `C:\Users\Asus\Desktop\HIJRAA-BOT-for-marketing-PC`.
