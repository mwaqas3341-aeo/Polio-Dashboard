const test = require("node:test");
const assert = require("node:assert/strict");
const { Validate, WALLETS, DESIGNATIONS, esc } = require("../assets/js/validators.js");
const { PASSWORD_MIN, loginEmail, passwordProblem } = require("../assets/js/password.js");
const { FORMULA_DEFAULTS, calcFromFormula } = require("../assets/js/supabaseClient.js");

test("esc() escapes the five HTML characters and leaves text alone", () => {
  assert.equal(esc(`<img src=x onerror="alert('hi')"> & more`),
    "&lt;img src=x onerror=&quot;alert(&#39;hi&#39;)&quot;&gt; &amp; more");
  assert.equal(esc(null), "");
  assert.equal(esc(0), "0");
});

test("CNIC: formatting and validation", () => {
  assert.equal(Validate.formatCnic("35202 1234567 1"), "35202-1234567-1");
  assert.equal(Validate.formatCnic("3520212345671"), "35202-1234567-1");
  assert.equal(Validate.isCnic("35202-1234567-1"), true);
  assert.equal(Validate.isCnic("3520-21234567-1"), false);   // staff_cnic_format_check in the database
  assert.equal(Validate.isCnic(""), false);
});

test("mobile: formatting and validation", () => {
  assert.equal(Validate.formatMobile("03001234567"), "0300-1234567");
  assert.equal(Validate.formatMobile("+92 300 1234567"), "0300-1234567");
  assert.equal(Validate.isMobile("0300-1234567"), true);
  assert.equal(Validate.isMobile("03001234567"), false);
});

test("IBAN checksum follows mod-97", () => {
  assert.equal(Validate.ibanChecksum("PK36SCBL0000001123456702"), true);
  assert.equal(Validate.ibanChecksum("PK36SCBL0000001123456703"), false);
});

test("loginEmail turns a bare CNIC into the internal login address", () => {
  assert.equal(loginEmail("35202-1234567-1"), "3520212345671@cnic.polio.local");
  assert.equal(loginEmail("3520212345671"), "3520212345671@cnic.polio.local");
  assert.equal(loginEmail("  someone@example.com "), "someone@example.com");   // ordinary e-mail is untouched
});

test("passwordProblem rejects a short password, a mismatch, the CNIC itself and a trivial password", () => {
  assert.match(passwordProblem("short", "short", "35202-1234567-1"), /at least 8/);
  assert.match(passwordProblem("correct horse", "correct hors", "35202-1234567-1"), /do not match/);
  assert.match(passwordProblem("3520212345671", "3520212345671", "35202-1234567-1"), /cannot be your CNIC/);
  assert.match(passwordProblem("aaaaaaaa", "aaaaaaaa", "35202-1234567-1"), /too simple/);
  assert.equal(passwordProblem("Pak!polio2026", "Pak!polio2026", "35202-1234567-1"), "");
  assert.ok(PASSWORD_MIN >= 8);
});

test("calcFromFormula matches the arithmetic the database uses", () => {
  const f = { ...FORMULA_DEFAULTS };
  const got = calcFromFormula(f, { u1: 10, hh: 20, school: 5, mmp: 5 });
  assert.equal(got.total, 40);
  assert.equal(got.doses, 44.4);        // 40 * 1.11
  assert.equal(got.blue, 10);           // under_1 x 1 blue
  assert.equal(got.red, 30);            // (age 1-5 + school + mmp) x 1 red
  assert.deepEqual(calcFromFormula({ ...f, doses_per_child: 1.5 }, { u1: 0, hh: 2, school: 0, mmp: 0 }).doses, 3);
});

test("shared label maps cover the values the database allows", () => {
  assert.deepEqual(WALLETS.map(([v]) => v), ["easypaisa", "jazzcash", "other"]);
  for (const d of ["ucmo", "aic", "team_member", "driver"]) assert.ok(DESIGNATIONS[d], `no label for ${d}`);
});
