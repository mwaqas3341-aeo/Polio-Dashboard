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
