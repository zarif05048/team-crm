// The team list follows the clinic's CMS accounts (src/lib/cms-staff-plan.ts), offline.
// Run: node scripts/test-cms-staff.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const clinics = [{ key: "dungun", branch: "Dungun" }, { key: "paka", branch: "Paka" }];
const load = (p) => {
  const mod = { exports: {} };
  const js = ts.transpileModule(readFileSync(new URL(`../src/lib/${p}.ts`, import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(js, { module: mod, exports: mod.exports, require: (n) => n === "./brand" ? { BRAND: { clinics }, clinicIn: (s) => clinics.find((c) => (s ?? "").includes(c.branch)) ?? null } : load(n.slice(2)) });
  return mod.exports;
};
const { readStaff, planStaff } = load("cms-staff-plan");
const eq = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b, m);
const boss = { sid: "3-1", name: "ADMIN", role: "admin", dept: "ADMIN", branch: "" };
const fin = { sid: "3-7", name: "AINA", role: "agent", dept: "FINANCE", branch: "Klinik Dungun" };
const clin = { sid: "3-9", name: "KAUNTER PAKA", role: "agent", dept: "CLINICAL", branch: "Klinik Paka" };
const plan = (staff, have) => planStaff(readStaff({ org: 3, staff }), have);
const acc = (sid, more = {}) => ({ id: `id-${sid}`, email: `cms-${sid}@cms.invalid`, full_name: "ADMIN", role: "admin", teams: null, approved: true, ...more });

let p = plan([boss, fin, clin], []);
eq(p.make.map((w) => [w.email, w.full_name, w.role, w.teams]), [["cms-3-1@cms.invalid", "ADMIN", "admin", []], ["cms-3-7@cms.invalid", "AINA", "agent", ["finance"]], ["cms-3-9@cms.invalid", "KAUNTER PAKA", "agent", ["clinical-paka"]]], "everyone is added, before they ever sign in");
eq(p.fixed, ["cms-3-7@cms.invalid", "cms-3-9@cms.invalid"]);
const settled = [acc("3-1", { teams: ["hr"] }), acc("3-7", { full_name: "AINA", role: "agent", teams: ["finance"] })];
p = plan([boss, fin], settled);
eq([p.make, p.change, p.shut], [[], [], []], "nothing to do costs nothing, and an admin keeps the teams chosen here");
p = plan([boss, { ...fin, name: "NUR AINA", dept: "HR" }], settled);
eq(p.change, [{ id: "id-3-7", patch: { full_name: "NUR AINA", teams: ["hr"] } }], "a new name and a new department follow");
p = plan([boss], [...settled, { id: "old", email: "aina@clinic.com", full_name: "Aina", role: "agent", approved: true }, acc("4-7"), { ...acc("1-1"), email: "guest-1-1@cms.invalid" }]);
eq(p.shut, ["id-3-7"], "who left is locked out; an old e-mail account, another clinic's and the visitor are not touched");
eq(plan([boss], [settled[0], { ...settled[1], approved: false }]).shut, []);
eq(plan([boss, fin], [settled[0], { ...settled[1], approved: false }]).change, [{ id: "id-3-7", patch: { approved: true } }], "someone who comes back is let in again");
eq(readStaff({ org: 3, staff: [boss, { ...fin, sid: "4-7" }] }).staff.map((s) => s.sid), ["3-1"], "another clinic's person in the answer is dropped");
const port = { sid: "3-20", name: "SITI", role: "agent", dept: "CLINICAL", branch: "Klinik Paka", portal: true };
eq(plan([boss, port], [settled[0]]).make.map((w) => [w.email, w.teams]), [["portal-3-20@cms.invalid", ["clinical-paka"]]], "a clinical assistant from the Staff Portal has an account of their own kind");
eq(plan([boss], [settled[0], acc("3-20", { email: "portal-3-20@cms.invalid" })]).shut, ["id-3-20"], "…and loses it the same way");
for (const bad of [null, {}, { org: 3, staff: [] }, { org: 3, staff: [fin] }, { staff: [boss] }, { org: 3, staff: "x" }]) assert.equal(readStaff(bad), null, "an empty or broken answer locks nobody out");
console.log("cms-staff: all checks pass");
