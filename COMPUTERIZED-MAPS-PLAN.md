# Computerized Team Day Maps — schema & conversion plan

**Status:** schema **applied to the live project on 2027-01-02** (migration
`computerized_team_day_maps`; all 30 existing photo rows read `not_started`), and the
side-by-side editor is built: `pages/digitize-map.html` shows the uploaded photo on the
left (tracing drawn over it) and the computerized, coloured map on the right, rebuilt
automatically from the traced features (`assets/js/computermap.js`, also used by the
`maps.html` 7MP sheets to print both sides). Screens: *Plan → Computerize maps*, plus a
"Computerize map →" button in `operational-plan.html` → Day map tab.

**One-line summary:** the uploaded hand-drawn photo stays exactly as it is today; on top of it
we store a *traced vector version* of the same sheet — the day's boundary, the route in walking
order with start/end points, landmarks, high-risk areas and transcribed labels — one per
team per day, digitized by the AIC side and approved by the UCMO, so the map becomes searchable,
re-drawable and checkable data instead of only a picture.

---

## 1. What exists today (checked in this repo and in the live database)

### 1.1 The current flow

```
operational-plan.html  (tab "2. Day map")
  choose photo → compressImage(2400px) → optional rotate → Save map
  → storage bucket `operational-plans`
      {uc_id}/{campaign_id}/maps/team-{team_id}/day{day}.jpg
  → upsert team_day_maps (campaign_id, team_id, campaign_day, storage_path)   [migration 0038]

maps.html / 7MP PDF (assets/js/forms.js FS.mapPage)
  → prints the stored PHOTO inside the sheet. Nothing is redrawn.
  → a submitted operational plan is blocked until the photo row exists
    (operational_plans_biu, migrations 0041/0044/0046)
```

So today "the map" is a JPEG in a bucket, and the row only knows *who/day/file*.
Everything a supervisor actually checks on a route map — starting point, ending point,
movement pattern, landmarks, team-to-team borders, high-risk groups
(`assets/js/forms.js`: Desk Review "AIC Map" + "Team Route Map" indicators, and the
Field Validation variables 1–5, 7, 8) — exists only as handwriting in the picture.

### 1.2 AIC No. 3 — the maps already uploaded (live check, 2027-01-02)

AIC No. 3 is **Hafeez Ul Qamar**, UC **Fateh Pur Urban**, with an AIC area map uploaded.
His mobile teams and uploaded day-map photos:

| Team | Day 1 | Day 2 | Day 3 | Village / area (from the operational plan) |
|-----:|:-----:|:-----:|:-----:|---|
| 15 | ✓ photo | ✓ photo | ✓ photo | Ward No. 6 Ahsan Colony → Ward No. 6 → Dera Jaat |
| 16 | ✓ photo | ✓ photo | ✓ photo | Chak No. 107 ML (all 3 days) |
| 17 | ✓ photo | ✓ photo | ✓ photo | Chak No. 107 ML (all 3 days) |
| 18 | ✓ photo | ✓ photo | ✓ photo | Model Town Kachar Colony / Kachar Colony |
| 19 | ✓ photo | ✓ photo | ✓ photo | Iqbal → Ward No. 6 → Ward No. 6 |

* 15 unique photos (5 teams × 3 days), first uploaded for **SNID Nov 2026**.
* The **NID December 2026** campaign has its own 15 `team_day_maps` rows, but they are
  carry-over copies (migration `0042` copies the row *and* the storage path), so the
  December rows still point at the November files (`.../c8aca560…/maps/team-…/day1.jpg`,
  where `c8aca560…` is the SNID campaign). Same paper map, two campaign rows — the schema
  in §4 is built so a computerized version attaches to the *row*, not to the file path,
  and one tracing can be cloned to the carried-over row (§7).
* The matching operational plans already carry the route's bookends in text form —
  e.g. Team 15 Day 1: first family “MMP population”, last family “Arif Jutt”, 102 households —
  but `working_order` ("team's order of work as per map") is `'.'` or empty on the
  AIC No. 3 plans. The walking order exists only on the paper.

---

## 2. What "computerized map" means here (and what it does not)

Three levels, in the order they become possible:

| Level | What it is | Needs |
|---|---|---|
| **1. Traced over the photo** *(this schema, now)* | Vector boundary/route/landmarks drawn **on top of the uploaded photo**, coordinates stored as fractions (0–1) of the photo. Prints exactly over the source sheet; searchable and countable. | A person tracing with mouse/touch in a browser editor. No GPS, no PostGIS. |
| **2. Redrawn computerized sheet** | The same vectors rendered cleanly (SVG→print/PDF) with typed labels, team colours — the 7MP route map and a composite 8MP AIC map generated from data. | Level 1 + the print change in §6. |
| **3. Georeferenced GIS map** | The vectors converted to real WGS84 coordinates (lon/lat), so teams/days/UCs overlay on a true base map and overlaps/gaps between neighbouring teams can be measured. | Field GPS for ≥3 known points per map ("ground control points", already in the schema). Optional follow-up migration adds PostGIS geometry then. |

It is **not** an automatic handwriting conversion. Urdu/English mixed handwriting, rotated
photos and sketch proportions make unattended OCR/vectorization unreliable — so conversion is
human-in-the-loop: a person traces and transcribes, and anything they cannot read is honestly
flagged (`confidence = 'illegible'`) instead of guessed. An AI/OCR assist may be offered later
as a *suggestion* layer (`method = 'ai_assist'` is already in the schema) but never auto-approved.

---

## 3. How a hand-drawn map is converted (workflow)

```
1. PHOTO          existing upload/rotate flow (unchanged). Photo must exist —
                  digitization off a missing photo is refused by the schema.
2. OPEN           AIC/UCMO opens "Computerize" on the team-day map.
                  The editor shows the signed-URL photo full-frame with a
                  drawing layer above it. If the file was re-uploaded since
                  tracing (hash mismatch), it warns and starts a new version.
3. TRACE BOUNDARY click around the day's area → closed polygon
                  ("coverage_boundary"). Separate named segments where the
                  border follows a landmark ("border" features).
4. TRACE ROUTE    click in walking order → polyline ("route"), with an
                  ordered, numbered start / waypoints / end ("route_stop").
5. LANDMARKS      drop a pin for each mosque, madrassa, school, market,
                  health house / fixed site, transit point, dera, … that is
                  named on the sheet; type the label as written (English
                  and/or Urdu) and flag anything unclear/illegible.
                  Link to the existing register when it is the same place
                  (school_id → schools, mmp_contact_id → mmp_contacts).
6. RISK + BLOCKS  shade high-risk population areas ("high_risk_area") and
                  household blocks ("household_block" + house/child counts;
                  the block counts should reconcile with the operational
                  plan's households for that team-day).
7. TRANSCRIBE     any other written labels (area names, north arrow, title)
                  as "label" features.
8. SAVE DRAFT →   AIC-side user saves; status `draft`.
   REVIEW         UCMO/admin checks it against the photo → `approved`
                  (locked) or `rejected` with a note. Approval is only
                  possible with boundary + route + start + end + ≥1 landmark
                  (the same things the supervision forms check).
9. USE            maps.html can print the computerized sheet (level 2);
                  desk-review indicators fill themselves (§6).
```

If the photo is later replaced, the tracing is **not** silently reused: the map flips to
`needs_redigitize`, the old version stays as history, and starting again opens a new version.

---

## 4. The schema (migration `0051`)

Additive only — nothing existing changes meaning, and the plan-submission gate keeps using
the photo row. Following this repo's conventions (RLS via `plan_team_visible(team_id)`,
`can_enter_data()` to write, `plan_manager()` to approve/delete, audit triggers on both tables).

### 4.1 `team_day_maps` — one new column

| Column | Meaning |
|---|---|
| `digitization_status` | Mirror of the current tracing: `not_started` (photo only) · `draft` · `in_review` · `approved` · `rejected` · `needs_redigitize`. Maintained by trigger; existing screens get a computerized-map badge for free. |

### 4.2 `team_day_map_digitizations` — one row per tracing *version*

| Column | Meaning |
|---|---|
| `campaign_id, team_id, campaign_day` | Composite **FK to `team_day_maps`** — a tracing can only exist for an uploaded photo, and stays tied to the right campaign row even when carry-over reuses the same file (§1.2). |
| `team_day_map_id` | Convenience FK to the photo row. |
| `version`, `is_current` | Re-tracing after a photo replacement opens version 2, 3, …; exactly one current version (partial unique index). |
| `status` | `draft → in_review → approved / rejected`; approved is locked (like a submitted plan). |
| `method` | `manual_trace` (default) · `ai_assist` · `gps_survey` · `imported_geojson`. |
| `source_storage_path`, `source_content_hash` | Snapshot of the photo traced over. Re-upload keeps the same path (upsert), so the hash is what proves the current file is the traced one. |
| `geojson` | The whole computerized map as one GeoJSON `FeatureCollection` — the rendering/export document. |
| `ground_control_points` | `[{label, image_xy:[0..1,0..1], lon, lat}]` — filled in during later georeferencing (level 3). |
| `coord_space` | `image` \| `wgs84` \| `mixed`. |
| `coverage_area_km2`, `route_length_km`, `north_deg` | Measured once georeferenced; null until then (photo fractions have no scale). |
| `digitized_by/at`, `reviewed_by/at`, `review_notes` | Who traced it, who approved/rejected it. |

### 4.3 `team_day_map_features` — the traced pieces (the queryable twin of the GeoJSON)

| Column | Meaning |
|---|---|
| `digitization_id` | Parent tracing (cascade delete). |
| `kind` | `coverage_boundary` · `route` · `route_stop` · `landmark` · `high_risk_area` · `household_block` · `border` · `label` · `other`. |
| `landmark_type` | For landmarks: `mosque, madrassa, school, market, health_facility, fixed_site, transit_point, dera, water_body, road, other` (DB check: required for landmarks, points only). |
| `geom_type` + `coords` | `point`/`line`/`polygon`; **image-normalised `[x, y]` pairs, 0–1 over the photo** (DB trigger enforces range, point/line arity and closed polygon rings). |
| `geo_coords` | Same geometry as WGS84 `[lon, lat]`, null until georeferenced. |
| `seq`, `route_role` | Walking order; `start` / `waypoint` / `end` for stops. |
| `name_en`, `name_ur` | Label transcribed as written on the hand map. |
| `household_count`, `child_count` | For household blocks / HRP areas. |
| `school_id`, `mmp_contact_id` | Link to the existing registers when the landmark is that school/MMP point (enables register cross-checks). |
| `confidence` | `clear` · `unclear` · `illegible` — never silently guess handwriting. |
| `style` | Optional stroke/fill/dash overrides for printing (e.g. one colour per team on the composite AIC map). |

### 4.4 Helper + view

* **`start_team_day_map_digitization(campaign, team, day) → uuid`** — idempotent RPC:
  returns the current tracing, or opens the next version snapshotting the photo path.
  Refuses when no photo is uploaded. permission-checked (`can_enter_data` + `plan_team_visible`).
* **`team_day_map_computerized_status`** (view, `security_invoker`) — one row per uploaded
  photo: status, version, boundary/route/start/end present, landmark & HRP counts,
  illegible-label flag. This is the worklist and desk-review evidence query.

### 4.5 Example — Team 15, Day 1 traced (from its real plan data; coordinates illustrative)

```json
{
  "type": "FeatureCollection",
  "features": [
    { "properties": { "kind": "coverage_boundary", "name_en": "Ward No. 6 Ahsan Colony" },
      "geometry": { "type": "Polygon", "coordinates": [[[0.08,0.10],[0.92,0.08],[0.95,0.88],[0.10,0.92],[0.08,0.10]]] } },
    { "properties": { "kind": "route", "seq": 1 },
      "geometry": { "type": "LineString", "coordinates": [[0.18,0.22],[0.45,0.40],[0.70,0.62],[0.84,0.80]] } },
    { "properties": { "kind": "route_stop", "route_role": "start", "seq": 1, "name_en": "MMP population" },
      "geometry": { "type": "Point", "coordinates": [0.18,0.22] } },
    { "properties": { "kind": "route_stop", "route_role": "end", "seq": 4, "name_en": "Arif Jutt" },
      "geometry": { "type": "Point", "coordinates": [0.84,0.80] } },
    { "properties": { "kind": "landmark", "landmark_type": "mosque", "name_en": "⟨transcribed from photo⟩", "confidence": "clear" },
      "geometry": { "type": "Point", "coordinates": [0.45,0.40] } }
  ]
}
```

The start/end labels above are real (Team 15 Day 1's first/last family names from its
operational plan); the landmark name must be read off the photo itself during tracing.

---

## 5. Backfill: AIC No. 3 first (the 15 uploaded maps)

1. Apply migration `0051` (all rows become `digitization_status = 'not_started'`).
2. Worklist query (also in the migration footer):

   ```sql
   select t.team_no, m.campaign_day, m.storage_path, m.digitization_status
     from team_day_maps m
     join teams t on t.id = m.team_id
     join staff s on s.id = t.aic_staff_id
    where s.aic_no = 3 and s.designation = 'aic'
    order by t.team_no, m.campaign_day, m.updated_at;
   ```

3. Trace the 15 SNID Nov 2026 photos (Teams 15–19 × Days 1–3) once.
4. Clone each approved tracing onto the NID December 2026 carry-over row (same photo,
   new campaign): copy the digitization row with a new `campaign_id`/`team_day_map_id`
   and copy its features to the new digitization id — a small app-side job next to the
   existing `0042` carry-over, not a manual edit. The composite FK guarantees the clone
   can only attach where a December photo row exists.

## 6. How the screens will use it (Phase 2+, not in this migration)

| Screen | Change |
|---|---|
| `pages/operational-plan.html` | The Day-map tab keeps photo upload/rotate, gains the computerized status chip (from `digitization_status`) and a **Computerize map** editor (photo + SVG/Canvas drawing layer; tools per §3). Hash check before overlaying. |
| `pages/maps.html` | Route-maps tab gains “Computerized” printing: approved tracings render as clean sheets (7MP) instead of, or beside, the photo; the AIC sheet (8MP) can composite all teams/days in team colours. |
| `assets/js/forms.js` (desk review) | Auto-fill becomes evidence-based: *AIC Map* “team-wise day-wise distribution” ← boundary per day; “borders labelled by landmarks” ← named boundary/border features; “HRP groups identified” ← `high_risk_area` present; “route map has start/end” ← `has_start_point/has_end_point`; “movement pattern” ← route traced. Field-validation items 1–5/7/8 get the same structured prompts. |
| Downloads (`download-micro-plan`, 7MP PDFs) | Print/export vectors or GeoJSON per team-day; photo remains the annex/source document. |

## 7. Validation rules built into the schema

* Coordinates are `[x, y]` numbers in 0–1 (image) / WGS84 ranges (geo); polygon rings closed.
* Landmark ⇒ `landmark_type` required, point geometry. Route stop ⇒ `start|waypoint|end`.
* Approve ⇒ plan manager only **and** boundary + route + start + end + ≥1 landmark present.
* Approved ⇒ locked for everyone except a manager (reopen first) — same rule as submitted plans.
* Photo replaced ⇒ `needs_redigitize`; old tracing kept as version history, never overwritten.
* RLS: an AIC only ever sees/traces their own teams (`plan_team_visible`); viewers are read-only.

## 8. Rollout

| Phase | Work | Size |
|---|---|---|
| **1. Schema** | Migration `0051` + this plan + tests. **Applied live 2027-01-02.** | Done. |
| **2. Editor** *(built)* | `pages/digitize-map.html`: split view (photo left with tracing overlay, computerized coloured map right, auto-rendered per click), trace/transcribe tools, colour picker, enhance-contrast, plan auto-filled start/end/area names, Save draft → Send for review → UCMO Approve/Reject, GeoJSON download, side-by-side print. Status badges in the operational plan; split sheets in `maps.html`. Clone-on-carry-over still to add. Digitize AIC No. 3's 15 maps as the pilot (next step). | Built; pilot tracing pending. |
| **3. Print & auto-checks** | Computerized sheets in `maps.html`/PDFs; desk-review auto-answers from the status view. | Small, after pilot. |
| **4. Georeference (optional)** | Collect GPS ground-control points in the field, fill `geo_coords`, add PostGIS geometry + area/length measurement, neighbour-overlap checks. | Later; schema already accommodates it. |

**Open questions for the owner:** (a) who traces — AIC office, or UCMO data-entry?
(recommended: AIC-side tracing, UCMO approval — matches who drew the paper maps);
(b) should an approved computerized sheet *replace* the photo on the printed 7MP,
or always print side-by-side with it? (recommended: computerized on the sheet,
photo kept in the Day-map tab as the source annex);
(c) is printing the photo underneath the tracing (level 1 output) acceptable
interim output for the next campaign? — the schema supports it with no further change.

---

*Verified against the live project on 2027-01-02 (AIC No. 3 teams/photos/plans above, and
`pg_extension` — PostGIS is not installed, hence the PostGIS-free core).
Migration `0051` was syntax-checked with `pglast` and smoke-tested end-to-end on an
ephemeral PostgreSQL with stubbed RLS helpers (start/idempotent-start, coordinate and
ring guards, landmark checks, manager-only approval, approved-lock, needs-redigitize on
photo replacement, status view) — all passed — and then **applied to the live project**
on 2027-01-02 (verified: tables/policies present, all 30 `team_day_maps` rows
`not_started`). The editor + renderer are covered by `tests/digitize-map.test.js`.
The one thing automation cannot do is read the handwriting itself — tracing/transcription
in the editor is the human step (start/end/area names are auto-filled from the
operational plan to speed it up).*
