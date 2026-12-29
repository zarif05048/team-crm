// The note the clinic CMS signs people in with (src/lib/cms-pass.ts).
// Run: node --experimental-strip-types scripts/test-cms-pass.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
process.env.CMS_REMINDER_TOKEN = "brand.SIHAT.1.abc";
const { chatPath, readCmsPass, dayPass, dayPassOk } = await import("../src/lib/cms-pass.ts");
const { cmsEmail, guestEmail, isCmsAccount, isGuest, portalEmail, portalSid } = await import("../src/lib/cms-account.ts");
const h = (k, t) => crypto.createHmac("sha256", k).update(t).digest("hex");
const now = Math.floor(Date.now() / 1000);
// exactly as klinik-hijraa-cms server/src/crm.js crmPass writes it
const write = (over = {}, key = process.env.CMS_REMINDER_TOKEN) => {
  const body = Buffer.from(JSON.stringify({ brand: "SIHAT", sid: "34-7", name: "AINA", role: "admin", exp: now + 60, ...over })).toString("base64url");
  return `${body}.${h(h(key, "crm-pass-v1"), body)}`;
};
assert.deepEqual(readCmsPass(write({ dept: "FINANCE", branch: "Paka" })), { brand: "SIHAT", sid: "34-7", name: "AINA", role: "admin", dept: "FINANCE", guest: false, branch: "Paka", portal: false, until: 0 });
assert.equal(readCmsPass(write()).dept, "", "a pass from an older CMS still opens the door");
assert.equal(readCmsPass(write({ role: "owner" })).role, "agent", "any other role is an agent");
for (const bad of [write({ exp: now - 1 }), write({}, "brand.WARIS.1.abc"), write({ sid: "x" }), write() + ".x", write().replace(/.$/, (c) => (c === "0" ? "1" : "0")), "", null, "a.b"]) {
  assert.equal(readCmsPass(bad), null, `refused: ${bad}`);
}
const forged = Buffer.from(JSON.stringify({ sid: "34-7", role: "admin", exp: now + 60 })).toString("base64url") + "." + write().split(".")[1];
assert.equal(readCmsPass(forged), null, "a changed note is refused");
const day = dayPass("user-1");
assert.deepEqual([dayPassOk(day, "user-1"), dayPassOk(day, "user-2"), dayPassOk(undefined, "user-1"), dayPassOk(`${now - 1}.${day.split(".")[1]}`, "user-1"), dayPassOk(`${now + 9e6}.${day.split(".")[1]}`, "user-1")],
  [true, false, false, false, false]);
const shift = readCmsPass(write({ portal: true, until: now + 5400 }));
assert.deepEqual([shift.portal, dayPass("u", shift.until).split(".")[0], Number(dayPass("u", now + 9e6).split(".")[0]) <= now + 86401, dayPassOk(dayPass("u", now - 1), "u")], [true, String(now + 5400), true, false], "the Staff Portal's access ends with the shift, never later than a day");
assert.deepEqual([portalSid(portalEmail("1-55")), portalSid(cmsEmail("1-55")), isCmsAccount(portalEmail("1-55")), isGuest(portalEmail("1-55"))], ["1-55", null, true, false]);
delete process.env.CMS_REMINDER_TOKEN;
assert.equal(readCmsPass(write({}, "")), null, "no key set: nobody comes in this way");
assert.equal(dayPassOk(dayPass("u"), "u"), false);
assert.deepEqual([isCmsAccount(cmsEmail("34-7")), isCmsAccount("aina@clinic.com"), isCmsAccount(null)], [true, false, false]);
assert.deepEqual([isGuest(guestEmail("1-1")), isCmsAccount(guestEmail("1-1")), isGuest(cmsEmail("1-1"))], [true, false, false], "a visitor is not staff");
const chat = "/inbox/0a1b2c3d-0000-4000-8000-000000000001";
assert.deepEqual([chat, "/inbox", "//evil.example", "/inbox/../settings", chat + "?x=1", undefined].map(chatPath), [chat, null, null, null, null, null], "only a chat is gone back to");
console.log("cms-pass: all checks pass");
