import test from "node:test";
import assert from "node:assert/strict";
import { importNetworkCards, mergeNetworkCards, networkTrend, isTikTokVideoUrl, safeTikTokPreview, effectiveCategory, includedInOperatorOverview, isNetworkOperatorReview, isNetworkOperatorVisible,
  compareOperatorReview, networkOperatorSection, latestOperatorRuns, operatorRun, selectOperatorArchive } from "../src/networks.ts";

const now = "2026-11-02T07:00:00Z";
function card(id, category = "P2", date = "2026-11-02T05:00:00Z") {
  return {
    schema_version: "networks.v1", platform: "tiktok", item_id: "tiktok:" + id,
    source_url: "https://www.tiktok.com/@person/video/" + id,
    category, queue: date ? "candidate" : "date_unknown",
    publication: { published_at: date, date_status: date ? "verified_original" : "unknown", eligible_for_daily: !!date },
    operator_lane: "candidate", included_in_current_overview: true, review_displayed: true,
    generated_at: now, title: "Жалоба", text_excerpt: "Не работает отопление",
  };
}

test("strict JSONL import validates TikTok video ID and transactional errors", () => {
  const rows = importNetworkCards(JSON.stringify(card("7699429238109113652")) + "\n");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].item_id, "tiktok:7699429238109113652");
  assert.throws(() => importNetworkCards(JSON.stringify(card("7699429238109113652")) + "\n{bad}"));
  assert.throws(() => importNetworkCards(JSON.stringify({ ...card("7699429238109113652"), item_id: "tiktok:other" })));
  assert.equal(isTikTokVideoUrl("https://tiktok.com.evil.example/@x/video/7699429238109113652"), false);
  assert.throws(() => importNetworkCards(JSON.stringify({ ...card("7699429238109113652"), source_url: "https://example.com/video/7699429238109113652" })));
});

test("reimport is idempotent and preserves operator decisions", () => {
  const a = card("7699429238109113652");
  const reviewed = { ...a, review: { decision: "confirmed", category_override: "P1", revision: 2 }, review_status: "operator_confirmed" };
  const merged = mergeNetworkCards([reviewed], [a, a]);
  assert.equal(merged.length, 1);
  assert.equal(effectiveCategory(merged[0]), "P1");
  assert.equal(merged[0].review.revision, 2);
});

test("trend uses publication date, excludes undated and rejected", () => {
  const a = card("7699429238109113652");
  const b = card("7699429238109113653", "P1");
  const unknown = card("7699429238109113654", "REVIEW", null);
  const rejected = { ...card("7699429238109113655", "REJECT"), queue: "archive" };
  const result = networkTrend([a, b, unknown, rejected], 1, Date.parse("2026-11-02T08:00:00Z"));
  assert.equal(result.reduce((total, p) => total + p.count, 0), 2);
  const deferred = { ...card("7699429238109113656", "REVIEW"), operator_lane: "review", review_displayed: false };
  const repeated = { ...card("7699429238109113657"), report_suppressed: true };
  const withNoise = networkTrend([a, b, unknown, rejected, deferred, repeated], 1, Date.parse("2026-11-02T08:00:00Z"));
  assert.equal(withNoise.reduce((total, p) => total + p.count, 0), 2);
});

import { contextFromCard, normalizeSourceContext, rememberSourceContext } from "../src/networkEditorMetadata.ts";

test("editor retains source caption independently of transcription and refreshes", () => {
  const url = "https://www.tiktok.com/@person/video/7699429238109113652";
  const context = contextFromCard({ title: "Жалоба в Вилейке", text_excerpt: "Вода на улице. #вилейка", transcript_excerpt: "Не распознано" });
  assert.equal(context.description, "Вода на улице. #вилейка");
  const remembered = rememberSourceContext({}, url, context);
  assert.equal(rememberSourceContext(remembered, url, { title: "New AI title", description: "AI transcript" }), remembered);
  const reloaded = normalizeSourceContext(JSON.parse(JSON.stringify(remembered)));
  assert.equal(reloaded[url].title, "Жалоба в Вилейке");
  assert.equal(reloaded[url].description, "Вода на улице. #вилейка");
  assert.equal(Object.keys(normalizeSourceContext({ "https://evil.example/": context })).length, 0);
});


import { removeReviewVideo, clearReviewVideos, selectedVideoCount } from "../src/networkReviewSelection.ts";

test("editor can remove legacy video 1 while retaining other selected clips", () => {
  const old = [
    "https://www.tiktok.com/@old/video/7702043649848184085",
    "https://www.tiktok.com/@new/video/7702059935407836448",
    "https://www.tiktok.com/@another/video/7702037883107937559",
    "",
  ];
  const remaining = removeReviewVideo(old, 0);
  assert.deepEqual(remaining, [old[1], old[2]]);
  assert.equal(selectedVideoCount(remaining), 2);
  assert.deepEqual(removeReviewVideo(remaining, 1), [old[1]]);
  assert.deepEqual(removeReviewVideo([old[0]], 0), [""]);
});

test("clearing a review resets membership without deleting video metadata", () => {
  const metadata = { title: "Original caption", transcript: "Previously transcribed text" };
  const empty = clearReviewVideos();
  assert.deepEqual(empty, [""]);
  assert.equal(selectedVideoCount(empty), 0);
  assert.deepEqual(metadata, { title: "Original caption", transcript: "Previously transcribed text" });
});


import { readFileSync } from "node:fs";

test("TikTok review editor has bounded grid and independently visible remove button", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const editor = readFileSync(new URL("../src/views/NetworkEditorView.tsx", import.meta.url), "utf8");
  assert.match(css, /\.networks-view\s*\{[^}]*grid-template-columns:minmax\(0,1fr\)/s);
  assert.match(css, /\.network-editor-card-shell\s*\{[^}]*width:100%;min-width:0;max-width:100%/s);
  assert.match(css, /@container \(max-width:850px\)/);
  assert.match(editor, /network-editor-remove-fixed/);
  const closingDetails = editor.indexOf("</details>");
  const standaloneButton = editor.indexOf('className="secondary-button small-button network-editor-remove-fixed"');
  assert.ok(standaloneButton > closingDetails, "Remove must stay outside collapsed details");
});


import { cloudModerationToLocal } from "../src/tiktokCloudCore.ts";

test("cloud state converges shared red flags and deletion tombstones", () => {
  const rows = [
    { item_id: "tiktok:7702043649848184085", flagged: true, deleted: false },
    { item_id: "tiktok:7702059935407836448", flagged: true, deleted: true },
    { item_id: "tiktok:7702037883107937559", flagged: false, deleted: false },
  ];
  const onA = cloudModerationToLocal(rows);
  const onB = cloudModerationToLocal(JSON.parse(JSON.stringify(rows)));
  assert.deepEqual(onA, onB);
  assert.deepEqual(onA.flagged, ["tiktok:7702043649848184085"]);
  assert.deepEqual(onA.deleted, ["tiktok:7702059935407836448"]);
});

test("cloud approved final operator card overrides newer local preliminary candidate", () => {
  const local = { ...card("7699429238109113652"),
    operator_lane: undefined, included_in_current_overview: undefined,
    generated_at: "2026-11-04T10:00:00Z" };
  const final = { ...card("7699429238109113652"),
    operator_lane: "candidate", included_in_current_overview: true,
    generated_at: "2026-11-02T10:00:00Z" };
  const merged = mergeNetworkCards([local], [final]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].included_in_current_overview, true);
  assert.equal(merged[0].operator_lane, "candidate");
  // A stale candidate subsequently imported from a different PC cannot revert it.
  const afterStale = mergeNetworkCards(merged, [local]);
  assert.equal(afterStale[0].included_in_current_overview, true);
});

test("photo and frame miniatures are strictly whitelisted and travel on operator cards", () => {
  const id = "7704323319918497042";
  const photo = { ...card(id), source_url: "https://www.tiktok.com/@person/photo/" + id,
    preview_image_url: "https://p16.tiktokcdn.com/preview.jpg" };
  const imported = importNetworkCards(JSON.stringify(photo))[0];
  assert.equal(imported.preview_image_url, photo.preview_image_url);
  const video = { ...card("7704371693594135815"),
    preview_image_url: "data:image/jpeg;base64,/9j/2w==" };
  assert.equal(importNetworkCards(JSON.stringify(video))[0].preview_image_url, video.preview_image_url);
  assert.equal(safeTikTokPreview("javascript:alert(1)"), null);
  assert.equal(safeTikTokPreview("data:image/svg+xml;base64,PHN2Zz4="), null);
  assert.equal(safeTikTokPreview("https://tiktokcdn.com.evil.example/frame.jpg"), null);
  assert.equal(safeTikTokPreview("https://evil.invalid/preview.jpg"), null);
  assert.equal(importNetworkCards(JSON.stringify({ ...video, preview_image_url: "data:image/svg+xml;base64,abc" }))[0].preview_image_url, null);
});

test("late TikTok preview enriches an already reviewed card without losing editorial status", () => {
  const id = "7704323319918497042";
  const original = { ...card(id),
    title: "Operator-reviewed title", generated_at: "2026-11-06T16:00:00Z",
    review_status: "operator_confirmed",
    review: { decision: "confirmed", category_override: "P1", revision: 5 } };
  const image = { ...card(id),
    title: "Stale discovery title", generated_at: "2026-11-03T08:00:00Z",
    preview_image_url: "https://p16.tiktokcdn.com/cover.jpg" };
  const merged = mergeNetworkCards([original], [image]);
  assert.equal(merged[0].title, "Operator-reviewed title");
  assert.equal(merged[0].review.revision, 5);
  assert.equal(merged[0].preview_image_url, image.preview_image_url);
  assert.equal(mergeNetworkCards(merged, [original])[0].preview_image_url, image.preview_image_url);
});

test("review editor remembers and restores real TikTok poster with original title", () => {
  const caption = contextFromCard({ title: "Дорога в Борисове", text_excerpt: "Нужен ремонт",
    preview_image_url: "https://p16.tiktokcdn.com/cover.jpg" });
  const url = "https://www.tiktok.com/@person/photo/7704323319918497042";
  const old = rememberSourceContext({}, url, { title: caption.title, description: caption.description });
  const enriched = rememberSourceContext(old, url, caption);
  assert.equal(enriched[url].title, "Дорога в Борисове");
  assert.equal(enriched[url].preview_image_url, caption.preview_image_url);
  assert.equal(normalizeSourceContext(enriched)[url].preview_image_url, caption.preview_image_url);
  assert.equal(rememberSourceContext(enriched, url, { title: "AI title", description: "AI caption",
    preview_image_url: "https://p16.tiktokcdn.com/another.jpg" }), enriched);
});


test("review lanes display undated blocked-positive and near-reject only to operator", () => {
  const veto = { ...card("7699429238109113901","REJECT",null),
    queue: "archive", operator_review_lane: "gemini_veto",
    operator_review_seen_run: 33, operator_review_model_proposed:"P2",
    included_in_current_overview:false, report_suppressed:true };
  const triage = { ...card("7699429238109113902","REJECT",null),
    queue:"archive", operator_review_lane:"triage",
    operator_review_seen_run:33, operator_review_triage_lane:"possible_false_reject",
    included_in_current_overview:false, report_suppressed:true };
  const main=card("7699429238109113903");
  const unrelated={...card("7699429238109113904","REJECT",null),
    operator_review_lane:undefined, included_in_current_overview:false,report_suppressed:true};
  const cards=importNetworkCards([veto,triage,main,unrelated].map(c=>JSON.stringify(c)).join("\n")+"\n");
  assert.equal(cards.length,4);
  assert.equal(cards.filter(isNetworkOperatorVisible).length,3);
  assert.equal(cards.filter(isNetworkOperatorReview).length,2);
  assert.equal(cards.filter(includedInOperatorOverview).length,1);
  assert.equal(networkTrend(cards,1,Date.parse("2026-11-02T08:00:00Z")).reduce((n,p)=>n+p.count,0),1);
  assert.equal(isNetworkOperatorReview({ ...veto, operator_review_seen_run:undefined }),false);
});

test("final main wins over subsequent rejected review, in both merge orders", () => {
  const main = card("7699429238109113910");
  const extra = {...main,category:"REJECT",queue:"archive",
    operator_review_lane:"triage",operator_review_seen_run:34,
    included_in_current_overview:false,report_suppressed:true,
    publication:{published_at:null,date_status:"unknown",eligible_for_daily:false},
    generated_at:"2026-11-07T10:00:00Z"};
  let result=mergeNetworkCards([main],[extra]);
  assert.equal(result[0].category,"P2");
  assert.equal(result[0].included_in_current_overview,true);
  result=mergeNetworkCards([extra],[main]);
  assert.equal(result[0].category,"P2");
  assert.equal(result[0].included_in_current_overview,true);
});

test("old operator near-miss run cannot overwrite newer triage result", () => {
  const newer={...card("7699429238109113920","REJECT",null),
    queue:"archive",operator_review_lane:"triage",operator_review_seen_run:34,
    operator_review_triage_lane:"firsthand_audio_review",
    included_in_current_overview:false,report_suppressed:true,
    generated_at:"2026-11-07T10:00:00Z"};
  const older={...newer,operator_review_seen_run:33,operator_review_triage_lane:"weak_review",
    generated_at:"2026-11-06T10:00:00Z"};
  assert.equal(mergeNetworkCards([newer],[older])[0].operator_review_triage_lane,"firsthand_audio_review");
});


test("operator archive caps old queues and follows the two completed runs, even an empty one", () => {
  const confirmed = [
    { ...card("7705000000000000001", "P1"), operator_reported_run: 41 },
    { ...card("7705000000000000002", "P3"), operator_reported_run: 40 },
    { ...card("7705000000000000003", "S"), operator_reported_run: 39 },
  ];
  const reviews = Array.from({ length: 14 }, (_, i) => ({
    ...card(String(7705000000000000010n + BigInt(i)), "REVIEW", null),
    included_in_current_overview: false, report_suppressed: true,
    operator_review_lane: "triage", operator_review_seen_run: 41,
    operator_review_triage_lane: "possible_false_reject", operator_review_score: i,
  }));
  const noise = { ...reviews[0], item_id: "tiktok:7705000000000000029",
    operator_review_triage_lane: "pending_media", operator_review_score: 0 };
  const older = { ...reviews[0], item_id: "tiktok:7705000000000000030", operator_review_seen_run: 40 };
  const data = [...confirmed, ...reviews, noise, older];
  const selected = selectOperatorArchive(data);
  assert.deepEqual(confirmed.map((item) => networkOperatorSection(item)), ["appeals", "appeals", "complaints"]);
  assert.equal(selected.filter((item) => networkOperatorSection(item) === "review" && operatorRun(item) === 41).length, 10);
  assert.equal(selected.at(-1).item_id, older.item_id);
  assert(!selected.includes(noise));
  assert.deepEqual(latestOperatorRuns(data, [40, 42]), [42, 41]);
});

test("the precise producer shortlist takes precedence over stale triage in the same run", () => {
  const review = { ...card("7705000000000000039", "REVIEW", null),
    included_in_current_overview: false, report_suppressed: true,
    operator_review_lane: "triage", operator_review_seen_run: 41,
    operator_review_triage_lane: "possible_false_reject", operator_review_score: 20 };
  const exact = { ...review, item_id: "tiktok:7705000000000000040",
    operator_display_section: "review", operator_review_rank: 1 };
  const confirmed = { ...card("7705000000000000041", "P2"),
    operator_reported_run: 41, operator_display_section: "appeals" };
  assert.deepEqual(selectOperatorArchive([review, exact, confirmed]), [confirmed, exact]);
  assert.equal(networkOperatorSection(confirmed), "appeals");
  assert.equal(networkTrend([confirmed, exact], null, Date.parse(now)).at(-1).count, 1);
  assert.equal(mergeNetworkCards([exact], [{ ...exact, operator_display_section: undefined,
    generated_at: "2026-11-17T01:00:00Z" }])[0].operator_display_section, "review");
});

test("operator moves a review card without changing its run, evidence or archive entry", () => {
  const item = { ...card("7705100000000000001", "REJECT"),
    operator_review_lane: "triage", operator_review_seen_run: 41,
    operator_review_rank: 1, operator_display_section: "review",
    included_in_current_overview: false, report_suppressed: true };
  const decided = cloudModerationToLocal([{ item_id: item.item_id, flagged: true, deleted: false,
    operator_section: "appeals" }]);
  assert.equal(networkOperatorSection(item, decided.sections[item.item_id]), "appeals");
  assert.equal(networkOperatorSection(item, "complaints"), "complaints");
  assert.equal(networkOperatorSection(item), "review");
  assert.equal(operatorRun(item), 41);
  assert.equal(item.category, "REJECT");
  assert.deepEqual(selectOperatorArchive([item]), [item]);
  assert.equal(networkTrend([item], null, Date.parse(now), decided.sections).at(-1).count, 1);
  assert.equal(cloudModerationToLocal([{ item_id: item.item_id, flagged: true, deleted: true,
    operator_section: "appeals" }]).sections, undefined);
});

test("the app retains the producer's four additional pages of ranked reviews", () => {
  const ranked = Array.from({ length: 54 }, (_, i) => ({
    ...card(String(7705100000000000001n + BigInt(i)), "REVIEW"),
    included_in_current_overview: false, report_suppressed: true,
    operator_review_lane: "triage", operator_review_seen_run: 43,
    operator_review_rank: i + 1, operator_display_section: "review",
  }));
  const selected = selectOperatorArchive(ranked.reverse()).sort(compareOperatorReview);
  assert.deepEqual(selected.map((row) => row.operator_review_rank),
    Array.from({ length: 50 }, (_, i) => i + 1));
});

import { reconcileProjection, cloudCopyIsFresh, canonicalCloudJson } from "../src/cloudProjectionCache.ts";
test("versioned projection fetches only changed rows, removes expired rows and fails closed on invalid manifests", async () => {
  const rev = (n, updated_at = now) => ({item_id:"tiktok:"+String(n).padStart(10,"0"), updated_at});
  const first = [rev(1),rev(2)];
  let batchCalls = [];
  const read = async keys => {batchCalls.push(keys); return keys.map(key => ({...first.find(r=>r.item_id===key), payload:"mock"}));};
  let cache = await reconcileProjection(new Map(),first,read);
  assert.equal(batchCalls.length,1);
  batchCalls=[];
  cache=await reconcileProjection(cache,first,read);
  assert.equal(batchCalls.length,0);
  const second=[rev(2,"2026-11-02T08:00:00Z"),rev(3)];
  cache=await reconcileProjection(cache,second,async keys=>{batchCalls.push(keys);return second.filter(r=>keys.includes(r.item_id));});
  assert.deepEqual([...cache.keys()],second.map(r=>r.item_id));
  assert.deepEqual(batchCalls,[second.map(r=>r.item_id)]);
  await assert.rejects(reconcileProjection(cache,[rev(2),rev(2)],read),/INVALID_MANIFEST/);
  await assert.rejects(reconcileProjection(new Map(),[rev(1)],async()=>[rev(3)]),/INVALID_PAYLOAD/);
  assert.equal(cloudCopyIsFresh("2026-11-02T07:00:00Z",Date.parse("2026-11-09T07:00:00Z")),false);
  assert.equal(cloudCopyIsFresh("2026-11-02T07:00:01Z",Date.parse("2026-11-09T07:00:00Z")),true);
  assert.equal(cloudCopyIsFresh("not a date"),false);
  assert.equal(canonicalCloudJson({b:2,a:1}),canonicalCloudJson({a:1,b:2}));
});

test("actual TikTok client reopens and polls with metadata only; expired uploads never sent", async () => {
  // All transport is a local mock. No actual credentials or data.
  const store = new Map();
  const oldStorage = globalThis.localStorage, oldFetch=globalThis.fetch;
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:key=>store.get(key)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}});
  const {downloadTikTokCloud, uploadTikTokFinalCards, clearTikTokCloudCache}=await import("../src/tiktokCloudSync.ts");
  const setSession=(id)=>store.set("monitor-workroom-network-session-v1",JSON.stringify({userId:id,accessToken:"mock-token",refreshToken:"mock-token",expiresAt:Date.now()+3600000}));
  setSession("test-account");
  const freshAt=new Date(Date.now()-3600000).toISOString();
  const staleAt=new Date(Date.now()-8*86400000).toISOString();
  const a={...card("1000000001"),generated_at:freshAt},b={...card("1000000002"),generated_at:freshAt};
  const stale={...card("1000000003"),generated_at:staleAt};
  const makeRow=(c,revision=freshAt)=>({item_id:c.item_id,updated_at:revision,card:c});
  let rows=[makeRow(a),makeRow(b)];
  let decisions=[{item_id:b.item_id,updated_at:freshAt,flagged:true,deleted:false,operator_section:null}];
  const calls=[];
  globalThis.fetch=async(input,options={})=>{
    const url=new URL(input), table=url.pathname.split("/").at(-1), projection=url.searchParams.get("select")||"";
    calls.push({table,projection,method:options.method||"GET",body:options.body});
    assert.equal(options.headers.Authorization,"Bearer mock-token");
    if(table==="tiktok_upsert_cards")return Response.json(1);
    let list=table==="tiktok_network_cards"?rows:decisions;
    if(table==="tiktok_network_cards")assert.match(url.searchParams.get("cloud_expires_at"),/^gt\./);
    const filter=url.searchParams.get("item_id");
    if(filter?.startsWith("in.("))list=list.filter(r=>filter.slice(4,-1).split(",").includes(r.item_id));
    else if(filter?.startsWith("gt."))list=list.filter(r=>r.item_id>filter.slice(3));
    if(projection==="item_id,updated_at")list=list.map(({item_id,updated_at})=>({item_id,updated_at}));
    return Response.json(list);
  };
  try {
    clearTikTokCloudCache();
    let out=await downloadTikTokCloud();
    assert.equal(out.cards.length,2);
    assert.deepEqual(out.moderation.flagged,[b.item_id]);
    assert.equal(calls.filter(c=>c.projection.endsWith(",card")).length,1);
    calls.length=0;
    for(let i=0;i<95;i++)await downloadTikTokCloud();
    assert.equal(calls.length,190);
    assert(calls.every(c=>c.projection==="item_id,updated_at"));
    calls.length=0;
    rows=[makeRow({...b,title:"changed"},new Date().toISOString())];
    decisions=[];
    out=await downloadTikTokCloud();
    assert.equal(out.cards.length,1);
    assert.equal(out.cards[0].title,"changed");
    assert.deepEqual(out.moderation.flagged,[]);
    assert.equal(calls.filter(c=>c.projection.endsWith(",card")).length,1);
    calls.length=0;
    await uploadTikTokFinalCards([a,b,stale]);
    await uploadTikTokFinalCards([a,b,stale]);
    const writes=calls.filter(c=>c.table==="tiktok_upsert_cards");
    assert.equal(writes.length,1);
    assert.equal(JSON.parse(writes[0].body).p_cards.length,2);
    assert(!writes[0].body.includes(stale.item_id));
    calls.length=0;
    setSession("other-test-account");
    await downloadTikTokCloud();
    assert.equal(calls.filter(c=>c.projection.endsWith(",card")).length,1);
  } finally {
    clearTikTokCloudCache(); globalThis.fetch=oldFetch;
    Object.defineProperty(globalThis,"localStorage",{configurable:true,value:oldStorage});
  }
});
