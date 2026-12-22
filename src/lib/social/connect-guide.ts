// How a clinic connects its own Facebook, Instagram, Google reviews and TikTok
// (Settings → Channels). The same words are the steps on the screen and what
// the setup helper answers from (connect-helper.ts), so the two never differ.
// Pure: no database, no network.
//
// Checked against each company's own pages on 22 Dec 2026, and against Klinik
// Hijraa's own setup (Facebook and Google, Nov 2026). TikTok has not been
// connected here yet. Companies rename their menus: keep the names loose.
import { BRAND } from "../brand";
import type { AppKind } from "./apps";

export type ConnectKey = "facebook" | "instagram" | "google" | "tiktok";
export const CONNECT_KEYS: ConnectKey[] = ["facebook", "instagram", "google", "tiktok"];
export const isConnectKey = (k: unknown): k is ConnectKey => CONNECT_KEYS.includes(k as ConnectKey);

export interface Step { title: string; text: string; link?: { label: string; url: string }; copy?: { label: string; value: string }[] }
export interface Guide {
  label: string;
  /** whose sign-in page "Continue to …" opens */
  company: string;
  app: AppKind;
  /** what comes into the inbox */
  brings: string;
  /** what the clinic must have before it starts */
  before: string[];
  /** once per clinic business: make the app */
  setup: Step[];
  /** the boxes on the screen */
  fields: { id: string; secret: string; config?: string };
  /** every time an account is connected */
  signIn: string[];
  /** for the helper: what goes wrong, and the way out */
  trouble: string[];
}

/** What the Facebook sign-in asks for. business_management comes with pages_messaging. */
export const META_PERMISSIONS = [
  "pages_show_list", "pages_messaging", "pages_manage_metadata",
  // the comments under the page's posts (owner, 12 Nov 2026): read them, answer under them
  "pages_read_engagement", "pages_read_user_content", "pages_manage_engagement",
  // linked Instagram Professional accounts: read & answer comments and DMs
  "instagram_basic", "instagram_manage_comments", "instagram_manage_messages",
];

const legal = (base: string) => [
  { label: "Privacy policy", value: `${base}/legal/privacy` },
  { label: "Terms of service", value: `${base}/legal/terms` },
];

function metaSetup(base: string): Step[] {
  return [
    { title: "Create the clinic's app", link: { label: "Meta for Developers", url: "https://developers.facebook.com/apps" },
      text: `Choose Create app and name it, for example "${BRAND.name} Inbox". When it asks what the app is for, choose "Engage with customers on Messenger from Meta", and the Instagram messages and content choice too if you want Instagram. Pick the clinic's own business portfolio, the one that owns the page.` },
    { title: "Add the permissions", text: "Open the use case, choose Customize, and press Add beside each of these.",
      copy: [{ label: "Permissions", value: [...META_PERMISSIONS, "business_management"].join(", ") }] },
    { title: "Allow this CRM's address", text: "In the left menu open Facebook Login for Business → Settings. Add this under Valid OAuth Redirect URIs and save.",
      copy: [{ label: "Return address", value: `${base}/api/connect/facebook/callback` }] },
    { title: "Make a configuration", text: "Facebook Login for Business → Configurations → Create configuration. Choose User access token, then the Pages and Instagram accounts assets if it asks, and the same permissions as above. It then shows a Configuration ID." },
    { title: "Fill in the app's details", text: "App settings → Basic: add these addresses, a category and an icon. The App ID and App secret are on this same page.",
      copy: [...legal(base), { label: "Data deletion", value: `${base}/legal/privacy#delete` }] },
    { title: "Publish the app", text: "Left menu → Publish. Until it is published, Facebook sends this CRM no real messages." },
  ];
}
const META_FIELDS = { id: "App ID", secret: "App secret", config: "Configuration ID" };
const META_TROUBLE = [
  "No pages were returned: they did not tick the page in Facebook's window, or that Facebook account does not have full control of the page.",
  "\"URL blocked\" or a redirect error: the return address is missing under Facebook Login for Business → Settings, or is not exactly the same.",
  "Facebook asked only for a name and picture: the Configuration ID is missing or belongs to another app.",
  "Connected, but no messages come: the app is not published, or the page was connected before a permission was added. Publish, then connect again.",
  "Only people who manage the app get answers: the page belongs to another business portfolio than the app, so Meta wants App Review. Easiest is an app in the same portfolio that owns the page.",
];

/** `shared`: this clinic connects through the shared connection service
 *  (./service), so there is no app to make: only the sign-in is left. */
export function guideFor(key: ConnectKey, base: string, shared = false): Guide {
  const g = ownAppGuide(key, base);
  if (!shared) return g;
  return {
    ...g, setup: [],
    before: key === "facebook" ? [g.before[0]] : key === "google" || key === "tiktok" ? [g.before[0]] : g.before.map((b) => b.replace(", with the same app", "")),
    signIn: key === "google" ? [g.signIn[0], "If Google says the app is not verified yet, choose Advanced and continue.", g.signIn[2]] : g.signIn,
    trouble: [
      ...(key === "google" ? ["That account manages no Business Profile: they signed in with another Google account.", "A branch is managed by another Google account: connect once with each account.", "Reviews from the last 25 days come in after connecting, then new ones within about 30 minutes."]
        : key === "tiktok" ? g.trouble.slice(2)
        : [...(key === "instagram" ? g.trouble.slice(0, 2) : []), META_TROUBLE[0], "Connected, but no messages come: disconnect it here, then connect again and leave every permission on."]),
      "\"Already connected to another clinic\": that account must be disconnected in the other clinic's CRM first.",
      "\"Not open yet\", or an error about the app itself: it is not something the admin can fix. Ask whoever set up this CRM.",
    ],
  };
}

function ownAppGuide(key: ConnectKey, base: string): Guide {
  switch (key) {
    case "facebook": return {
      label: "Facebook", company: "Facebook", app: "meta",
      brings: "Messenger messages and comments under the page's posts",
      before: ["A Facebook account with full control of the clinic's page.", "The page is in the clinic's own Meta business portfolio (business.facebook.com)."],
      setup: metaSetup(base), fields: META_FIELDS,
      signIn: ["Sign in with the Facebook account that manages the page.", "Tick the clinic's page, and its Instagram account if you want both.", "Leave every permission on, then finish. You come back here by yourself."],
      trouble: META_TROUBLE,
    };
    case "instagram": return {
      label: "Instagram", company: "Facebook", app: "meta",
      brings: "Instagram direct messages and comments under posts and reels",
      before: ["The Instagram account is a Professional account (Business or Creator).", "It is linked to the clinic's Facebook page. Instagram connects through that page, with the same app.",
        "In the Instagram app: Settings → Messages and story replies → Message controls → Connected tools → Allow access to messages is on."],
      setup: metaSetup(base), fields: META_FIELDS,
      signIn: ["Sign in with the Facebook account that manages the linked page.", "Tick both the page and the Instagram account.", "Leave every permission on, then finish. You come back here by yourself."],
      trouble: ["The page connected but not Instagram: the account is still a Personal one, is not linked to that page, or was not ticked. Fix it, then connect again.",
        "Comments come but no direct messages: Allow access to messages is off in the Instagram app.", ...META_TROUBLE],
    };
    case "google": return {
      label: "Google reviews", company: "Google", app: "google",
      brings: "Google reviews of the clinic, with replies posted under them",
      before: ["A Google account that is owner or manager of the clinic's Business Profile.", "The profile has been verified and active for at least 60 days, and has the clinic's website on it.", "Google must approve the clinic first. It can take up to two weeks, so start early."],
      setup: [
        { title: "Create a Google Cloud project", link: { label: "Google Cloud", url: "https://console.cloud.google.com/projectcreate" },
          text: `Sign in with the account that manages the Business Profile. Name the project, for example "${BRAND.name} reviews", and note its Project number (on the project's dashboard).` },
        { title: "Ask Google for access", link: { label: "Google's request form", url: "https://support.google.com/business/workflow/16726127" },
          text: "Choose Application for Basic API Access and give the Project number. Send it once only, then wait for Google's email." },
        { title: "After approval, switch on three APIs", link: { label: "API library", url: "https://console.cloud.google.com/apis/library" },
          text: "In the same project, search for each and press Enable. The first one can only be found after Google approves.",
          copy: [{ label: "APIs", value: "Google My Business API, My Business Account Management API, My Business Business Information API" }] },
        { title: "Set up the sign-in screen", link: { label: "Google Auth Platform", url: "https://console.cloud.google.com/auth/overview" },
          text: "Fill in the clinic's name, email and these addresses. Choose External, then Publish app so it says In production. If it stays on Testing, Google ends the connection after 7 days.",
          copy: [{ label: "Home page", value: base }, ...legal(base)] },
        { title: "Create the client", link: { label: "Clients", url: "https://console.cloud.google.com/auth/clients" },
          text: "Create client → Web application. Add this under Authorised redirect URIs, then Create. Google shows the Client ID and Client secret.",
          copy: [{ label: "Return address", value: `${base}/api/connect/google/callback` }] },
      ],
      fields: { id: "Client ID", secret: "Client secret" },
      signIn: ["Choose the Google account that manages the clinic's Business Profile.", "If Google says the app is not verified, choose Advanced and continue: it is the clinic's own app.", "Tick the box for managing your Business Profile, then continue."],
      trouble: ["Quota 0, \"quota exceeded\" or \"has not been used in project\": Google has not approved the project yet, or one of the three APIs is not switched on.",
        "redirect_uri_mismatch: the return address is missing from the client, or is not exactly the same.",
        "That account manages no Business Profile: they signed in with another Google account.",
        "It stops working after about 7 days: the app is still on Testing. Publish it, then connect again.",
        "No renewal token: remove the app at myaccount.google.com/connections, then connect again.",
        "A branch is managed by another Google account: connect once with each account."],
    };
    case "tiktok": return {
      label: "TikTok", company: "TikTok", app: "tiktok",
      brings: "TikTok direct messages",
      before: ["The TikTok account is a Business Account, and accepts direct messages from everyone.", "An email address at the clinic's own website, such as admin@clinic.com. TikTok's developer registration refused Gmail when we tried it.", "TikTok must approve the clinic first. It usually takes a few days, and can be longer."],
      setup: [
        { title: "Register as a developer", link: { label: "TikTok API for Business", url: "https://business-api.tiktok.com/portal" }, text: "Sign up with the clinic's own email address and finish the email and phone checks." },
        { title: "Create the app", link: { label: "My apps", url: "https://business-api.tiktok.com/portal/apps" }, text: "Fill in the name, description, icon and these addresses.",
          copy: [...legal(base), { label: "Return address", value: `${base}/api/connect/tiktok/callback` }] },
        { title: "Apply for messages", text: "In the app, apply for the Business Messaging API. Say that the clinic answers patients' questions in one inbox and does not sell or share their data. Then wait for TikTok's answer." },
        { title: "After approval", text: "Under Scope of permission, switch on TikTok Accounts. The App ID and Secret are on the app's page." },
      ],
      fields: { id: "App ID", secret: "App secret" },
      signIn: ["Choose the branch the TikTok account belongs to.", "Sign in with the clinic's TikTok Business Account, not a personal one.", "Leave every permission on, then finish."],
      trouble: ["Approval is still waiting: nothing can be connected until TikTok answers.",
        "A scope or permission error: TikTok Accounts is not switched on, or the Business Messaging API is not approved yet.",
        "Connected, but no messages come: direct messages are not open to everyone in the TikTok app's privacy settings.",
        "Accounts registered in the UK, Switzerland or the European Economic Area cannot use TikTok's messages for business.",
        "This CRM has not had a TikTok account connected yet, so something unexpected may come up. Say so honestly if they ask."],
    };
  }
}

/** Is it set up, connected, and healthy? What the screen and the helper go by. */
export interface ConnectState {
  /** the app's keys are saved (or on the server) */
  ready: boolean;
  /** through the shared connection service: no app of the clinic's own */
  shared?: boolean;
  /** this platform's connected accounts, as "name (branch)" */
  connected: string[];
  /** those that stopped working, with the reason */
  broken: string[];
  /** what the last Connect said, when it failed */
  error: string;
}
/** The helper's first words: free, and right for where they are. */
export function opening(g: Guide, s: ConnectState): string {
  if (s.broken.length) return `${g.label} needs to be connected again: ${s.broken.join("; ")}. Press Continue to ${g.company}. Ask me if anything is unclear.`;
  if (s.connected.length) return `${g.label} is connected: ${s.connected.join(", ")}. Press Continue to ${g.company} to add another account, or ask me if messages are not coming in.`;
  if (s.ready && s.shared) return `Connecting ${g.label} takes about a minute. Press Continue to ${g.company}, sign in, and press Allow. I will do the rest. ${g.signIn[0]}`;
  if (s.ready) return `Your ${g.company} app is ready, so only the sign-in is left. Press Continue to ${g.company}. Before you do: ${g.signIn[0]}`;
  return `I will help you connect ${g.label}. It brings in ${g.brings}. The clinic needs its own free app at ${g.company} first, made once. Start with step 1, and ask me at any point, in Malay or English.`;
}

/** Keys and sign-in codes people paste into the chat by mistake are taken out
 *  before anything is sent to the AI. */
const SECRET = /\b(?:GOCSPX-[\w-]+|EAA[A-Za-z0-9]{20,}|ya29\.[\w.-]+|sk-[\w-]{16,}|[a-fA-F0-9]{32,}|(?=[\w-]*[A-Za-z])(?=[\w-]*\d)[A-Za-z0-9_-]{32,})/g;
export function hideSecrets(text: string): { text: string; hidden: boolean } {
  const out = text.replace(/https?:\/\/\S+|\S+/g, (w) => (/^https?:/.test(w) ? w.replace(/[?#].*$/, "") : w.replace(SECRET, "[hidden key]")));
  return { text: out, hidden: out.includes("[hidden key]") };
}

/** What the box on the screen must look like; an error to show, or null. */
export function keyProblem(app: AppKind, k: { id: string; secret: string; configId: string }): string | null {
  if (!k.id || !k.secret) return "Fill in every box.";
  if (/\s/.test(k.id + k.secret + k.configId)) return "There is a space inside one of these. Copy it again.";
  if (app === "meta") {
    if (!/^\d{8,20}$/.test(k.id)) return "The App ID is a number only.";
    if (!/^[a-f0-9]{32}$/i.test(k.secret)) return "The App secret is 32 letters and numbers. Press Show beside it at Meta, then copy it.";
    if (!/^\d{8,20}$/.test(k.configId)) return "The Configuration ID is a number only.";
  }
  if (app === "google") {
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(k.id)) return "The Client ID ends with .apps.googleusercontent.com.";
    if (k.secret.length < 16) return "That Client secret looks too short. Copy it again.";
  }
  if (app === "tiktok" && (!/^[\w-]{6,64}$/.test(k.id) || k.secret.length < 16)) return "That does not look like TikTok's App ID and Secret. Copy both again.";
  return null;
}

/** Which branch each page or profile belongs to. One whose name says a branch
 *  goes there. A single one left over goes to the branch the admin chose, or to
 *  a clinic's only branch. Two or more are left alone: some may not be a clinic. */
export function assignBranches<T extends { name: string }>(items: T[], byName: (name: string) => string | null, chosen: string | null): { item: T; clinic: string | null }[] {
  const out = items.map((item) => ({ item, clinic: byName(item.name) }));
  const fallback = chosen ?? (BRAND.clinics.length === 1 ? BRAND.clinics[0].key : null);
  if (!fallback) return out;
  let rest = out.filter((o) => !o.clinic);
  const own = rest.filter((o) => o.item.name.toLowerCase().includes(BRAND.name.toLowerCase()));
  if (own.length === 1) rest = own;
  if (rest.length === 1) rest[0].clinic = fallback;
  return out;
}

const STOPPED = "You cancelled the sign-in, so nothing was shared.";
/** A company sent the admin back without a code. Pressing Cancel is not a fault
 *  (Facebook calls it "Permissions error"), so it is not told as one. */
export function noCodeMessage(q: URLSearchParams): string {
  const error = q.get("error");
  return !error || error === "access_denied" || error === "cancelled" ? `${STOPPED} Press Continue when you are ready.` : q.get("error_description") || `The sign-in did not finish (${error.slice(0, 80)}).`;
}
export const wasCancelled = (message?: string | null) => !!message?.startsWith(STOPPED);
