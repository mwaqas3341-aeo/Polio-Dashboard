/* Password helpers shared by the login page and pages/change-password.html.
   Policy: at least 8 characters, and the new password must differ from the CNIC / first password
   (which is the person's own CNIC, a public document number — never allowed to stay in use). */
const PASSWORD_MIN = 8;

/** Same rule as the login page: a bare 13-digit CNIC becomes <cnic>@cnic.polio.local. */
function loginEmail(raw) {
  const v = String(raw ?? "").trim();
  const digits = v.replace(/-/g, "");
  return /^\d{13}$/.test(digits) ? `${digits}@cnic.polio.local` : v;
}

/** Returns a human message when the new password is not acceptable, or "" when it is. */
function passwordProblem(newPassword, confirmPassword, cnic) {
  const p = String(newPassword ?? "");
  if (p.length < PASSWORD_MIN) return `The new password must be at least ${PASSWORD_MIN} characters long.`;
  if (p !== String(confirmPassword ?? "")) return "The two passwords do not match.";
  const digits = String(cnic ?? "").replace(/\D/g, "");
  if (digits && p.replace(/\D/g, "") === digits && digits.length === 13) return "The new password cannot be your CNIC — choose something else.";
  if (/^(.)\1+$/.test(p)) return "The new password is too simple — choose something else.";
  return "";
}

if (typeof module !== "undefined") module.exports = { PASSWORD_MIN, loginEmail, passwordProblem };
