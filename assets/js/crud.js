/** Fills a <select> with campaigns, most recent first. Returns the list. */
async function populateCampaignSelect(selectEl, { includeBlank = true } = {}) {
  const { data, error } = await supabaseClient
    .from("campaigns")
    .select("id, name, start_date")
    .order("start_date", { ascending: false });
  if (error) {
    console.error(error);
    return [];
  }
  selectEl.innerHTML =
    (includeBlank ? `<option value="">Select a campaign…</option>` : "") +
    data.map(c => `<option value="${c.id}">${c.name}</option>`).join("");
  return data;
}

/** Finds or creates the district → tehsil → union_council chain, returns the UC id. */
async function ensureUnionCouncil(districtName, tehsilName, ucName) {
  return (await ensureGeographyIds(districtName, tehsilName, ucName)).uc_id;
}

/** Union councils the signed-in user is allowed to work in (user_scope_uc_ids()).
 *  Admins get every UC; a UCMO/AIC gets their own; a district coordinator gets their district.
 *  Returns null when the answer could not be read, so callers can fall back to letting the
 *  database decide instead of blocking someone on a failed lookup. */
async function myScopeUcIds() {
  try {
    const { data, error } = await supabaseClient.rpc("user_scope_uc_ids");
    if (error) return null;
    return (data || []).map(r => (typeof r === "string" ? r : r.user_scope_uc_ids));
  } catch (e) { return null; }
}

/** Resolves a district/tehsil/UC name to its id WITHOUT creating anything, so a page can tell
 *  the user "that union council is not yours" before it writes a new UC row and then fails. */
async function findUnionCouncil(districtName, tehsilName, ucName) {
  const clean = (v) => String(v ?? "").trim();
  const d = await supabaseClient.from("districts").select("id").eq("name", clean(districtName)).maybeSingle();
  if (!d.data) return null;
  const t = await supabaseClient.from("tehsils").select("id").eq("district_id", d.data.id).eq("name", clean(tehsilName)).maybeSingle();
  if (!t.data) return null;
  const u = await supabaseClient.from("union_councils").select("id, name").eq("tehsil_id", t.data.id).eq("name", clean(ucName)).maybeSingle();
  return u.data ? { district_id: d.data.id, tehsil_id: t.data.id, uc_id: u.data.id, uc_name: u.data.name } : null;
}

/** Finds or creates district → tehsil → union_council and returns all three ids
 *  (the district and tehsil ids are needed when setting up a district_coordinator profile). */
async function ensureGeographyIds(districtName, tehsilName, ucName) {
  districtName = districtName.trim();
  tehsilName = tehsilName.trim();
  ucName = ucName.trim();

  const ids = async (table, filters, row) => {
    let { data } = await supabaseClient.from(table).select("id").match(filters).maybeSingle();
    if (data) return data.id;
    const { data: made, error } = await supabaseClient.from(table).insert(row).select("id").single();
    if (error) throw error;
    return made.id;
  };

  // district / tehsil / union council names are unique at their level, so match() finds the same row
  // that eq().eq().eq() did — one shared path instead of two copies that could drift apart.
  const district_id = await ids("districts", { name: districtName }, { name: districtName });
  const tehsil_id = await ids("tehsils", { district_id, name: tehsilName }, { district_id, name: tehsilName });
  const uc_id = await ids("union_councils", { tehsil_id, name: ucName }, { tehsil_id, name: ucName });
  return { district_id, tehsil_id, uc_id };
}

function showFormError(el, error) {
  el.textContent = error?.message || String(error);
  el.style.display = "block";
}

function clearFormError(el) {
  el.textContent = "";
  el.style.display = "none";
}
