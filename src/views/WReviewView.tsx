import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { desktopApi } from "../api";
import { MONITOR_BOOKMARKLET, parseBrowserCapture } from "../browserImport";
import { exactCompressForProfile, type CompressionMode } from "../editorialCompression";
import { wEditorialMap, wEvidenceBatch, wStyleProfile, wSynthesize, type WDensity, type WEditorialMap, type WEditorialTrend, type WFactCheck, type WUsage, type WEvidenceData } from "../wReviewAi";
import { useI18n } from "../i18n";
import { buildStylePattern } from "../wReviewStyle";
import { writeEvidenceCheckpoint } from "../wReviewEvidenceCheckpoint";
import { isTechnicalReviewQueue, pendingEditorialAssignments, availableEditorialTargets, assignQueuedPublication } from "../wReviewEditorialDistribution";
import { isEvidencePrepared, pendingEvidenceEntries } from "../wReviewEvidenceProgress";
import { resolvePoolMarkersForExport, canonicalWReviewSourceName } from "../wReviewSourceLabels";
import {fetchCloud, fingerprint, syncCloudOnce, type SyncBaseline, type CloudWorkspaces, type SyncConflictMemo} from "../wReviewCloud";

const W_EVIDENCE_CONTRACT_VERSION = 6; // Preserve verified evidence and do not reanalyse articles.
const W_MAP_CONTRACT_VERSION = 8; // Recalculate only the editorial dossier.
const W_STYLE_CONTRACT_VERSION = 4; // Keep existing style profiles; Evidence v2 and its map are recalculated.
const MAX_ITEMS = 18;
const HARD_MAX_ITEMS = 30; // Legacy pools remain intact; the operator can trim them manually.
const MAX_SAMPLES = 5;
const BATCH_MAX_ITEMS = 2; // Keep evidence calls small so completed cards survive an upstream model failure.
const BATCH_MAX_CHARS = 20_000;
const MAX_ITEM_CHARS = 10_000; // Operator must trim longer articles before any AI analysis.
const MAX_IMPORT_CHARS = 40_000; // Allow an editable tail but reject book-length imports.
const MAX_SAVED_TEXT_CHARS = 1_200_000; // Guard three local workspaces against WebView storage exhaustion.

type WItem = {
  id: string; title: string; source: string; region: string; url: string;
  sourceText: string; editorialText: string; evidence: string; evidenceData?: WEvidenceData; evidenceContract?: number;
};
type WSample = { id: string; name: string; text: string };

type WState = {
  items: WItem[];
  topic: string;
  tasks: string[];
  exclusions: string;
  targetChars: number;
  samples: WSample[];
  styleProfile: string;
  styleContract?: number;
  editorialMap: WEditorialMap | null;
  mapContract?: number;
  selectedTrendIds: string[];
  density: { quotes: WDensity; headlines: WDensity; experts: WDensity };
  reviewText: string;
  activeReviewRoute?: "cloudflare_first"|"gemini_first";
  reviewVariants?: Partial<Record<"cloudflare_first"|"gemini_first",{text:string;sectionTitles:string[];boldPhrases:string[];model:string}>>;
  sectionTitles: string[];
  boldPhrases: string[];
  factCheck: WFactCheck | null;
  factCheckContract?: number;
  auditDecisions?: Record<string, {action:string;reason:string}>;
  lastReanalysis?: {status:"partial"|"saved"|"failed";processed:number;total:number;verifiedRecords:number};
};

const STORAGE_KEY = "monitor-w-review-v1";
const EMPTY: WState = {
  items: [], topic: "", tasks: [""], exclusions: "", targetChars: 3000, samples: [], styleProfile: "", styleContract: 0,
  editorialMap: null, mapContract: 0, selectedTrendIds: [],
  density: { quotes: "moderate", headlines: "moderate", experts: "moderate" }, reviewText: "", sectionTitles: [], boldPhrases: [],
  factCheck: null, factCheckContract: 0, auditDecisions: {},reviewVariants:{},activeReviewRoute:undefined
};

function id(prefix = "w") { return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`; }
function estimateTokens(chars: number) { return Math.max(0, Math.round(chars / 3.2)); }
function evidenceModelLabel(model?:string) {
  if(model==="gemini-3.5-flash-lite")return "Gemini 3.5";
  if(model==="@cf/openai/gpt-oss-120b")return "Cloudflare 120B";
  if(model==="openai/gpt-oss-120b")return "Groq 120B";
  return model||"модель не указана";
}
function densityValue(value: unknown): WDensity { return value === "minimum" || value === "many" || value === "all" ? value : "moderate"; }

function loadState(): WState {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null") as any;
    if (!raw) return EMPTY;
    const rawSamples = Array.isArray(raw.samples) ? raw.samples.slice(0, MAX_SAMPLES) : [];
    const samples: WSample[] = rawSamples.map((sample: any, index: number) =>
      typeof sample === "string"
        ? { id: id("sample"), name: `Образец ${index + 1}`, text: sample }
        : { id: String(sample?.id || id("sample")), name: String(sample?.name || `Образец ${index + 1}`), text: String(sample?.text || "") }
    ).filter((sample: WSample) => sample.text.trim());
    return {
      items: Array.isArray(raw.items) ? raw.items.slice(0, HARD_MAX_ITEMS).map((item:any)=>{
        const {evidenceAlternative: _legacyAlternative,...current}=item;return current;
      }) : [],
      topic: String(raw.topic || "").slice(0, 140),
      tasks: Array.isArray(raw.tasks) && raw.tasks.length
        ? raw.tasks.slice(0,5).map((v:unknown)=>String(v||"").slice(0,500))
        : [String(raw.task||"").slice(0,500)],
      exclusions: String(raw.exclusions || "").slice(0, 300),
      targetChars: [1000, 2000, 3000, 4000, 6000, 8000].includes(Number(raw.targetChars)) ? Number(raw.targetChars) : 3000,
      samples,
      styleProfile: String(raw.styleProfile || "").slice(0, 10000),
      styleContract: Number(raw.styleContract || 0),
      editorialMap: raw.editorialMap && typeof raw.editorialMap === "object" ? raw.editorialMap as WEditorialMap : null,
      mapContract: Number(raw.mapContract || 0),
      selectedTrendIds: Array.isArray(raw.selectedTrendIds) ? raw.selectedTrendIds.map(String) : [],
      density: {
        quotes: densityValue(raw.density?.quotes),
        headlines: densityValue(raw.density?.headlines),
        experts: densityValue(raw.density?.experts),
      },
      reviewText: String(raw.reviewText || ""),
      activeReviewRoute:raw.activeReviewRoute==="gemini_first"?"gemini_first":raw.activeReviewRoute==="cloudflare_first"?"cloudflare_first":undefined,
      reviewVariants:raw.reviewVariants&&typeof raw.reviewVariants==="object"
        ? Object.fromEntries(["cloudflare_first","gemini_first"].flatMap(route=>{
          const v=raw.reviewVariants[route];
          return v&&typeof v.text==="string"?[[route,{text:v.text,
            sectionTitles:Array.isArray(v.sectionTitles)?v.sectionTitles.map(String):[],
            boldPhrases:Array.isArray(v.boldPhrases)?v.boldPhrases.map(String):[],
            model:String(v.model||"")}]]:[];
        })):{},
      sectionTitles: Array.isArray(raw.sectionTitles) ? raw.sectionTitles.map(String).slice(0, 5) : [],
      boldPhrases: Array.isArray(raw.boldPhrases) ? raw.boldPhrases.map(String).slice(0, 4) : [],
      factCheck: raw.factCheck && typeof raw.factCheck === "object" ? raw.factCheck as WFactCheck : null,
      factCheckContract: Number(raw.factCheckContract || 0),
      auditDecisions: raw.auditDecisions && typeof raw.auditDecisions === "object" ? raw.auditDecisions : {},
    };
  } catch { return EMPTY; }
}

type WWorkspaceStore = { activeSlot: number; names: string[]; slots: WState[] };
const WORKSPACES_KEY = "monitor-w-review-workspaces-v1";
const LEGACY_OWNER_KEY=WORKSPACES_KEY+":claimed-by";
const accountKey=(userId:string)=>WORKSPACES_KEY+":account:"+userId;
const syncBaseKey=(userId:string)=>WORKSPACES_KEY+":cloud-baseline:"+userId;
function readSyncBaseline(userId:string):SyncBaseline|null{
  try{
    const raw=JSON.parse(localStorage.getItem(syncBaseKey(userId))||"null");
    return Number.isInteger(raw?.revision)&&typeof raw?.fingerprint==="string"?raw:null;
  }catch{return null;}
}
function hasLegacyWorkspaces():boolean{
  const text=localStorage.getItem(WORKSPACES_KEY);
  return Boolean(text && text!=="null");
}

function emptyWorkspace(): WState {
  return {...EMPTY,items:[],samples:[],density:{...EMPTY.density},selectedTrendIds:[],sectionTitles:[],boldPhrases:[]};
}
function loadWorkspaceStore(userId:string): WWorkspaceStore {
  const owner=localStorage.getItem(LEGACY_OWNER_KEY);
  const legacy=!owner||owner===userId?loadState():emptyWorkspace();
  const initial: WWorkspaceStore = {
    activeSlot:0, names:["Тема 1","Тема 2","Тема 3"],
    slots:[legacy, {...emptyWorkspace(),samples:legacy.samples,styleProfile:legacy.styleProfile,styleContract:legacy.styleContract},
      {...emptyWorkspace(),samples:legacy.samples,styleProfile:legacy.styleProfile,styleContract:legacy.styleContract}]
  };
  try {
    const scoped=accountKey(userId);
    const owner=localStorage.getItem(LEGACY_OWNER_KEY);
    // Claim pre-cloud local content only ONCE, for the currently signed-in
    // account. Another account on the same PC never inherits the old pool.
    if(!localStorage.getItem(scoped)&&(!owner||owner===userId)&&hasLegacyWorkspaces()){
      const legacy=localStorage.getItem(WORKSPACES_KEY)!;
      localStorage.setItem(scoped,legacy);
      localStorage.setItem(LEGACY_OWNER_KEY,userId);
    }
    const saved = JSON.parse(localStorage.getItem(scoped)||"null");
    if (!saved || !Array.isArray(saved.slots) || saved.slots.length!==3) return initial;
    const slots = saved.slots.map((slot:any)=>({
      ...emptyWorkspace(), ...slot,
      items:Array.isArray(slot?.items)?slot.items.slice(0,HARD_MAX_ITEMS).map((item:any)=>{
        const {evidenceAlternative: _legacyAlternative,...current}=item;return current;
      }):[],
      topic:String(slot?.topic||"").slice(0,140),
      tasks:Array.isArray(slot?.tasks)&&slot.tasks.length ? slot.tasks.slice(0,5).map((v:unknown)=>String(v||"").slice(0,500)) : [String(slot?.task||"").slice(0,500)],
      exclusions:String(slot?.exclusions||"").slice(0,300),
      targetChars:[1000,2000,3000,4000,6000,8000].includes(Number(slot?.targetChars))?Number(slot.targetChars):3000,
      density:{quotes:densityValue(slot?.density?.quotes),headlines:densityValue(slot?.density?.headlines),experts:densityValue(slot?.density?.experts)},
      selectedTrendIds:Array.isArray(slot?.selectedTrendIds)?slot.selectedTrendIds:[],
      sectionTitles:Array.isArray(slot?.sectionTitles)?slot.sectionTitles:[],
      boldPhrases:Array.isArray(slot?.boldPhrases)?slot.boldPhrases:[]
    })) as WState[];
    const shared=slots[0];
    for(let i=1;i<3;i++){slots[i].samples=shared.samples;slots[i].styleProfile=shared.styleProfile;slots[i].styleContract=shared.styleContract;}
    return {activeSlot:[0,1,2].includes(saved.activeSlot)?saved.activeSlot:0,
      names:Array.from({length:3},(_,i)=>String(saved.names?.[i]||`Тема ${i+1}`).slice(0,60)), slots};
  }catch{return initial;}
}

export function WReviewView({ section = "review", onCloseStyle, userId }: { section?: "review" | "style"; onCloseStyle?: () => void; userId:string }) {
  const { locale } = useI18n();
  const be = locale === "be";
  const [workspaces, setWorkspaces] = useState<WWorkspaceStore>(()=>loadWorkspaceStore(userId));
  const activeSlot = workspaces.activeSlot;
  const state = workspaces.slots[activeSlot];
  function setState(next: WState | ((current: WState) => WState)) {
    setWorkspaces((store) => {
      const current=store.slots[store.activeSlot];
      const updated=typeof next==="function" ? next(current) : next;
      const sharedChanged=updated.samples!==current.samples || updated.styleProfile!==current.styleProfile || updated.styleContract!==current.styleContract;
      const slots=store.slots.map((slot,i)=>{
        if(i===store.activeSlot)return updated;
        if(!sharedChanged)return slot;
        return {...slot,samples:updated.samples,styleProfile:updated.styleProfile,styleContract:updated.styleContract};
      });
      return {...store,slots};
    });
  }
  const [activeId, setActiveId] = useState<string | null>(state.items[0]?.id ?? null);
  const [url, setUrl] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [manual, setManual] = useState({ title: "", source: "", region: "", url: "", text: "" });
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [compressionMode, setCompressionMode] = useState<CompressionMode>("standard");
  const [analysisText, setAnalysisText] = useState("");
  const [queueTargets, setQueueTargets] = useState<Record<string,string>>({});
  const [cloudPreview,setCloudPreview]=useState<CloudWorkspaces<WState>|null>(null);
  const [cloudBrowserOpen,setCloudBrowserOpen]=useState(false);
  const [usage, setUsage] = useState<WUsage>({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });

  // Local checkpoint always happens first. Network sync is a later, optional
  // operation and cannot erase an accepted local Evidence batch.
  const latestRef=useRef(workspaces);
  latestRef.current=workspaces;
  const baselineRef=useRef<SyncBaseline|null>(readSyncBaseline(userId));
  const syncingRef=useRef(false);
  const conflictMemoRef=useRef<{userId:string;memo:SyncConflictMemo}|null>(null);
  const [cloudStatus,setCloudStatus]=useState<{kind:"connecting"|"saved"|"offline"|"conflict";detail:string}>({
    kind:"connecting",detail:"Соединение с облачным хранилищем…"
  });
  useEffect(()=>{localStorage.setItem(accountKey(userId),JSON.stringify(workspaces));},[workspaces,userId]);
  const syncNow=useCallback(async(explicitRetry=false)=>{
    if(syncingRef.current||busy==="analyze"||busy==="trends"||busy==="synthesize_gemini"||busy==="synthesize_cloudflare")return;
    syncingRef.current=true;
    const before=latestRef.current;
    const payload:CloudWorkspaces<WState>={names:before.names,slots:before.slots};
    const originalFingerprint=fingerprint(payload);
    try{
      // Persist this exact candidate before any network commit. A crash must
      // not leave a newer cloud baseline paired with an older local payload.
      localStorage.setItem(accountKey(userId),JSON.stringify(before));
      const memo=!explicitRetry&&conflictMemoRef.current?.userId===userId
        ?conflictMemoRef.current.memo:null;
      // An explicit retry must reread; periodic polls retain metadata only
      // for the same deterministic conflict.
      const outcome=await syncCloudOnce(userId,payload,baselineRef.current,memo);
      conflictMemoRef.current=outcome.kind==="conflict"&&outcome.conflictMemo
        ?{userId,memo:outcome.conflictMemo}:null;
      if(outcome.kind==="conflict"){
        setCloudStatus({kind:"conflict",detail:outcome.detail||"На двух компьютерах обнаружены несовместимые изменения."});
        return;
      }
      if(outcome.kind==="downloaded"||outcome.kind==="merged"){
        const latest=latestRef.current;
        const latestPayload={names:latest.names,slots:latest.slots};
        if(fingerprint(latestPayload)!==originalFingerprint){
          // Never mark a remote revision as accepted while newer local edits
          // prevented applying that revision; the next sync must reconcile it.
          setCloudStatus({kind:"conflict",detail:"Локальные изменения сохранены; требуется повторное согласование облачной версии."});
          return;
        }
        const next={...latest,names:outcome.payload.names,slots:outcome.payload.slots};
        localStorage.setItem(accountKey(userId),JSON.stringify(next));
        latestRef.current=next;
        setWorkspaces(next);
      }
      baselineRef.current=outcome.baseline;
      localStorage.setItem(syncBaseKey(userId),JSON.stringify(outcome.baseline));
      setCloudStatus({kind:"saved",
        detail:outcome.kind==="merged"?"Материалы двух компьютеров объединены; Evidence сохранены.":
          outcome.kind==="downloaded"?"Облачные материалы и стиль загружены.":
          "Пулы, Evidence и авторский стиль синхронизированы."});
    }catch(error){
      conflictMemoRef.current=null;
      // Offline and network failures preserve the complete on-disk snapshot;
      // the next run will compare revisions instead of blind overwrite.
      setCloudStatus({kind:"offline",detail:"Локальные данные сохранены; облако недоступно: "+String(error).slice(0,155)});
    }finally{syncingRef.current=false;}
  },[userId,busy]);
  useEffect(()=>{
    const poll=()=>{if(!document.hidden)void syncNow();};
    const bootstrap=window.setTimeout(poll,900);
    const periodic=window.setInterval(poll,30000);
    return()=>{window.clearTimeout(bootstrap);window.clearInterval(periodic);};
  },[syncNow]);
  useEffect(()=>{
    const handle=window.setTimeout(()=>{if(!document.hidden)void syncNow();},4000);
    return()=>window.clearTimeout(handle);
  },[workspaces,syncNow]);

  useEffect(() => { if (activeId && !state.items.some((item) => item.id === activeId)) setActiveId(state.items[0]?.id ?? null); }, [state.items, activeId]);

  function switchWorkspace(index:number) {
    if(busy || index===activeSlot) return;
    setWorkspaces(current=>({...current,activeSlot:index}));
    setActiveId(workspaces.slots[index].items[0]?.id??null);
    setUrl("");setManualOpen(false);setAnalysisText("");setMessage("");setError("");
  }
  const active = state.items.find((item) => item.id === activeId) ?? state.items[0] ?? null;
  const totalChars = useMemo(() => state.items.reduce((sum, item) => sum + item.editorialText.length, 0), [state.items]);
  const overLimitCount = state.items.filter(item => item.editorialText.length > MAX_ITEM_CHARS).length;
  function storedTextChars() {
    return workspaces.slots.reduce((sum, slot) =>
      sum + slot.items.reduce((inside, item) => inside + item.sourceText.length + item.editorialText.length, 0), 0);
  }
  const prepared = state.items.filter((item) => isEvidencePrepared(item,W_EVIDENCE_CONTRACT_VERSION)).length;
  const mapReady = Boolean(state.editorialMap?.version === 3 && state.editorialMap?.trends?.length && state.mapContract === W_MAP_CONTRACT_VERSION);
  const selectedTrends = mapReady ? state.editorialMap!.trends.filter((trend) =>
    state.selectedTrendIds.includes(trend.id)&&!isTechnicalReviewQueue(trend)) : [];
  const reviewQueueItems = mapReady ? pendingEditorialAssignments(state.editorialMap) : [];
  const editorialTargets = mapReady ? availableEditorialTargets(state.editorialMap) : [];
  const styleReady = Boolean(state.styleProfile.trim() && state.styleContract === W_STYLE_CONTRACT_VERSION);
  const topicReady = state.topic.trim().length > 0;
  const operatorTask = useMemo(() => {
    const tasks=state.tasks.map(v=>v.trim()).filter(Boolean);
    return [
      `ТЕМА: ${state.topic.trim()}`,
      `ЗАДАЧИ: ${tasks.length?tasks.map((v,i)=>`${i+1}. ${v}`).join(" | "):"Выявить главные тенденции освещения темы, аргументы и наиболее важные факты."}`,
      `ИСКЛЮЧЕНИЯ — НЕ УПОМИНАТЬ: ${state.exclusions.trim()||"Дополнительных исключений нет."}`
    ].join("\n");
  },[state.topic,state.tasks,state.exclusions]);
  const reviewReady = state.items.length > 0 && state.items.length <= MAX_ITEMS &&
    prepared === state.items.length && mapReady && selectedTrends.length > 0 && topicReady && styleReady;

  function invalidateMap(current: WState): WState {
    return { ...current, editorialMap: null, mapContract: 0, selectedTrendIds: [], reviewText: "",reviewVariants:{},activeReviewRoute:undefined, sectionTitles: [], boldPhrases: [], factCheck: null, factCheckContract: 0 };
  }
  function addUsage(next: WUsage) {
    setUsage((current) => ({
      promptTokens: current.promptTokens + next.promptTokens,
      completionTokens: current.completionTokens + next.completionTokens,
      totalTokens: current.totalTokens + next.totalTokens,
    }));
  }
  function evidenceCards(items: WItem[]) {
    return items.map((item,index) => `ID: P${String(index+1).padStart(2,"0")}\nИСТОЧНИК: «${canonicalWReviewSourceName(item.source)}»\nКАТАЛОЖНЫЙ_РЕГИОН: ${item.region||"не указан"}\nЗАГОЛОВОК: ${item.title}\nURL: ${item.url||"не указан"}\n${item.evidence}`);
  }

  function addItem(input: { title: string; source: string; region?: string; url?: string; text: string }) {
    if(busy==="analyze")throw new Error("W_REVIEW_ANALYSIS_IN_PROGRESS");
    if (state.items.length >= MAX_ITEMS) throw new Error("W_REVIEW_MAX_ITEMS");
    const text = input.text.trim();
    if (!input.title.trim() || !text) throw new Error("W_REVIEW_ITEM_REQUIRED");
    if (text.length > MAX_IMPORT_CHARS) throw new Error(
      `Материал содержит ${text.length.toLocaleString()} знаков. Максимальный объём загружаемого исходника — ${MAX_IMPORT_CHARS.toLocaleString()}. Предварительно удалите лишние разделы.`);
    if (storedTextChars() + text.length * 2 > MAX_SAVED_TEXT_CHARS)
      throw new Error("Достигнут безопасный предел локального хранилища трёх рабочих пространств. Удалите лишние публикации.");
    const next: WItem = {
      id: id(), title: input.title.trim(), source: input.source.trim() || "Источник",
      region: input.region?.trim() || "", url: input.url?.trim() || "",
      sourceText: text, editorialText: text, evidence: "", evidenceContract: 0,
    };
    setState((current) => invalidateMap({ ...current, items: [...current.items, next] }));
    setActiveId(next.id);
  }

  async function importUrl() {
    if (!url.trim() || state.items.length >= MAX_ITEMS) return;
    setBusy("url"); setError(""); setMessage("");
    try {
      const result = await desktopApi.fetchKnownSourceArticle(url.trim());
      addItem({ title: result.title, source: result.source, region: result.region || "", url: result.url, text: result.text });
      setUrl(""); setMessage(be ? "Матэрыял дададзены ў пул." : "Материал добавлен в пул.");
    } catch {
      try { await desktopApi.openUrl(url.trim()); } catch { /* best effort */ }
      setError(be ? "Прамая загрузка не ўдалася. Адкрыйце матэрыял у браўзеры, націсніце «→ Monitor», затым «Уставіць з браўзера»." : "Прямая загрузка не удалась. Откройте материал в браузере, нажмите «→ Monitor», затем «Вставить из браузера».");
    } finally { setBusy(""); }
  }

  async function pasteBrowser() {
    if (state.items.length >= MAX_ITEMS) return;
    setBusy("clipboard"); setError(""); setMessage("");
    try {
      const raw = await desktopApi.readClipboardText();
      const capture = parseBrowserCapture(raw);
      let source = capture.siteName || new URL(capture.url).hostname.replace(/^www\./, "");
      let region = /(?:^|\.)by$/i.test(new URL(capture.url).hostname) ? "Беларусь" : "";
      try {
        const resolved = await desktopApi.resolveKnownSource(capture.url);
        source = resolved.source || source; region = resolved.region || region;
      } catch { /* arbitrary source */ }
      addItem({ title: capture.title || source, source, region, url: capture.url, text: capture.text });
      setMessage(be ? "Старонка з браўзера дададзена ў пул." : "Страница из браузера добавлена в пул.");
    } catch (reason) { setError(String(reason)); } finally { setBusy(""); }
  }

  async function copyBookmarklet() {
    await desktopApi.writeClipboardText(MONITOR_BOOKMARKLET);
    setMessage(be ? "Код закладкі скапіяваны." : "Код закладки скопирован.");
  }

  function updateItem(itemId: string, patch: Partial<WItem>) {
    if(busy==="analyze")return; // Freeze source edits until the in-flight batch is checkpointed.
    if (patch.editorialText !== undefined) {
      const before = state.items.find(item => item.id === itemId)?.editorialText.length || 0;
      const after = patch.editorialText.length;
      if (after > MAX_IMPORT_CHARS && after > before) {
        setError(`Максимальный размер редактируемого исходника — ${MAX_IMPORT_CHARS.toLocaleString()} знаков.`);
        return;
      }
      if (storedTextChars() + after - before > MAX_SAVED_TEXT_CHARS && after > before) {
        setError("Недостаточно места для сохранения текста в трёх рабочих пространствах. Сократите публикации.");
        return;
      }
    }
    setState((current) => {
      const edited = patch.editorialText !== undefined;
      const items = current.items.map((item) => item.id === itemId
        ? { ...item, ...patch, evidence: edited ? "" : item.evidence,
            evidenceData: edited ? undefined : item.evidenceData,
            evidenceContract: edited ? 0 : item.evidenceContract }
        : item);
      return edited ? invalidateMap({ ...current, items }) : { ...current, items };
    });
  }

  function exact() {
    if (!active || busy==="analyze") return;
    const result = exactCompressForProfile(active.editorialText, compressionMode, "l");
    updateItem(active.id, { editorialText: result.text });
    setMessage(`${be ? "Exact-скарачэнне" : "Exact-сокращение"}: ${result.reductionPct}%.`);
  }

  function buildBatches(items: WItem[]) {
    const pending=pendingEvidenceEntries(items,W_EVIDENCE_CONTRACT_VERSION);
    const batches: Array<Array<{ item: WItem; index: number }>> = [];
    let current: Array<{ item: WItem; index: number }> = [];
    let chars = 0;
    for (const entry of pending) {
      const len = entry.item.editorialText.length;
      if (len > MAX_ITEM_CHARS) throw new Error(`Материал «${entry.item.title}» длиннее ${MAX_ITEM_CHARS.toLocaleString()} знаков. Сократите его Exact или вручную.`);
      if (current.length && (current.length >= BATCH_MAX_ITEMS || chars + len > BATCH_MAX_CHARS)) {
        batches.push(current); current = []; chars = 0;
      }
      current.push(entry); chars += len;
    }
    if (current.length) batches.push(current);
    return batches;
  }

  async function analyzePool(forceRequested=false) {
    if (!state.items.length) { setError(be ? "Спачатку дадайце матэрыялы." : "Сначала добавьте материалы."); return; }
    if (!topicReady) { setError(be ? "Укажыце тэму агляду." : "Укажите тему обзора."); return; }
    if (state.items.length>MAX_ITEMS) { setError("Сократите пул до "+MAX_ITEMS+" публикаций."); return; }
    if (overLimitCount) {
      setError("Сначала сократите "+overLimitCount+" публикац. до "+MAX_ITEM_CHARS.toLocaleString()+" знаков.");
      return;
    }
    setBusy("analyze"); setError(""); setMessage("");
    const force=Boolean(forceRequested && state.items.length>0 && prepared===state.items.length);
    let next=[...state.items];
    // Always derive progress from verified cards, not from a stale 'done' counter.
    const isReady=(item:WItem)=>isEvidencePrepared(item,W_EVIDENCE_CONTRACT_VERSION);
    const countReady=()=>next.filter(isReady).length;
      let checkpointStore=workspaces;
    let savedThisRun=0;
    const batchesProviders:string[]=[];
    const warned=new Set<number>();
    let rejected=0;

    // Commit EACH verified batch synchronously, before asking another AI.
    // The persisted snapshot is the input to the next commit: no stale
    // React closure may overwrite previously confirmed cards.
    const checkpoint=(status:"partial"|"saved")=>{
      const ready=countReady();
      const verifiedRecords=next.reduce((n,item)=>
        n+(isReady(item)?item.evidenceData?.validation.accepted||0:0),0);
      const updated=invalidateMap({...checkpointStore.slots[activeSlot],
        items:[...next],lastReanalysis:{status,processed:ready,
          total:next.length,verifiedRecords}});
      checkpointStore=writeEvidenceCheckpoint(accountKey(userId),checkpointStore,
        activeSlot,updated,localStorage);
      latestRef.current=checkpointStore;
      setWorkspaces(checkpointStore);
      return ready;
    };

    try {
      if(force){
        // A rare deliberate FULL restart begins a new, unambiguous run:
        // remove all old Evidence first, never mix two generations.
        next=next.map(item=>({...item,evidence:"",evidenceData:undefined,evidenceContract:0}));
        checkpoint("partial");
      }
      const batches=buildBatches(next);
      setAnalysisText((be?"Аналіз матэрыялаў: ":"Анализ материалов: ")+countReady()+" из "+next.length);
      for(const batch of batches){
        const result=await wEvidenceBatch(
          batch.map(({item,index})=>({pool_index:index+1,publication_id:item.id,
            title:item.title,source:item.source,region:item.region,text:item.editorialText})),
          seconds=>setAnalysisText((be?"Ліміт AI. Працяг праз ~":"Лимит AI. Продолжение через ~")+seconds+" с…")
        );
        batchesProviders.push(result.model);
        let acceptedInBatch=0;
        for(const card of result.cards){
          const target=batch[card.index];
          if(!target||!card.evidence||card.evidenceData?.version!==2||
             card.evidenceData.publication_id!==target.item.id||
             isReady(next[target.index]))continue;
          next[target.index]={...next[target.index],
            evidence:card.evidence,evidenceData:card.evidenceData,
            evidenceContract:W_EVIDENCE_CONTRACT_VERSION};
          acceptedInBatch++;
          rejected+=card.evidenceData.validation.rejected;
          if(card.evidenceData.quality_warnings?.length)warned.add(target.index);
        }
        // Even a partial 1-of-2 answer survives a later batch failure,
        // app close or network interruption.
        if(acceptedInBatch){
          checkpoint(countReady()===next.length?"saved":"partial");
          savedThisRun+=acceptedInBatch;
        }
        addUsage(result.usage);
        setAnalysisText((be?"Аналіз матэрыялаў: ":"Анализ материалов: ")+
          countReady()+" из "+next.length+" · сохранено, осталось "+(next.length-countReady()));
      }

      const ready=countReady();
      if(ready!==next.length){
        const missing=next.map((item,index)=>!isReady(item)?"P"+String(index+1).padStart(2,"0"):null)
          .filter(Boolean).join(", ");
        throw new Error("Обработано "+ready+" из "+next.length+
          ". Не завершены: "+missing+". Нажмите «Продолжить анализ» — готовые карточки будут пропущены.");
      }
      const verifiedRecords=next.reduce((n,item)=>n+(item.evidenceData?.validation.accepted||0),0);
      setAnalysisText("");
      setMessage((be?"Аналіз Evidence завершаны. ":"Анализ Evidence завершён. ")+
        "Сохранено "+ready+" из "+next.length+" публикаций, "+verifiedRecords+
        " проверенных записей. В этом запуске добавлено "+savedThisRun+" карточек."+
        " Теперь отдельно рассчитайте тенденции."+
        (batchesProviders.length?" Модели: "+batchesProviders.join("; ")+".":"")+
        (rejected?" Отклонено кандидатных записей: "+rejected+".":"")+
        (warned.size?" Проверьте полноту "+warned.size+" публикаций.":""));
    } catch(reason){
      setAnalysisText("");
      const ready=checkpointStore.slots[activeSlot].items.filter(isReady).length;
      // Only report durable committed cards, never an in-flight uncommitted batch.
      setError(String(reason)+". Сохранено "+ready+" из "+next.length+
        " публикаций; осталось "+(next.length-ready)+
        ". Нажмите «Продолжить анализ» — сохранённые карточки повторно не отправляются.");
    } finally { setBusy(""); }
  }

  async function recalculateTrends() {
    if (!topicReady || state.items.length>MAX_ITEMS || prepared !== state.items.length) return;
    setBusy("map"); setError(""); setMessage("");
    try {
      const result = await wEditorialMap(
        { task: operatorTask, evidenceCards: evidenceCards(state.items) },
        (seconds) => setAnalysisText(be ? `Ліміт AI. Працяг праз ~${seconds} с…` : `Лимит AI. Продолжение через ~${seconds} с…`)
      );
      addUsage(result.usage);
      setState((current) => ({
        ...current, editorialMap: result.editorialMap, mapContract: W_MAP_CONTRACT_VERSION,
        selectedTrendIds: result.editorialMap.trends.filter((trend: WEditorialTrend) => !trend.operator_optional).map((trend: WEditorialTrend) => trend.id), reviewText: "",reviewVariants:{},activeReviewRoute:undefined, factCheck: null, factCheckContract: 0,
      }));
      setMessage(be ? "Тэндэнцыі пералічаны." : "Тенденции пересчитаны.");
    } catch (reason) { setError(String(reason)); } finally { setAnalysisText(""); setBusy(""); }
  }

  function reassignReviewQueue(publicationId:string){
    if(busy||!state.editorialMap)return;
    const target=queueTargets[publicationId];
    if(!target){setError("Сначала выберите содержательную сюжетную ветку.");return;}
    try{
      const next=assignQueuedPublication(state.editorialMap,publicationId,target);
      const itemIndex=Number(publicationId.slice(1))-1;
      const article=state.items[itemIndex];
      const targetTitle=editorialTargets.find(t=>t.branchId===target)?.branchTitle||target;
      setState(current=>({...current,editorialMap:next,
        selectedTrendIds:current.selectedTrendIds.filter(id=>
          next.trends.some(t=>t.id===id&&!isTechnicalReviewQueue(t))),
        factCheck:null,factCheckContract:0
      }));
      setQueueTargets(current=>({...current,[publicationId]:""}));
      setError("");
      setMessage((be?"Матэрыял":"Материал")+" "+(article?.title||publicationId)+
        (be?" размеркаваны ў сюжэт «":" распределён в сюжет «")+targetTitle+"». "+
        (be?"Захаваны агляд не зменены.":"Сохранённый обзор не изменён; новый синтез учтёт перераспределение."));
    }catch(error){setError(String(error));}
  }

  function clearPool() {
    if (!state.items.length || busy==="analyze") return;
    setState((current) => ({
      ...current,
      items: [],
      editorialMap: null,
      mapContract: 0,
      selectedTrendIds: [],
      reviewText: "",reviewVariants:{},activeReviewRoute:undefined,
      sectionTitles: [],
      boldPhrases: [],
      factCheck: null,
      factCheckContract: 0,
    }));
    setActiveId(null);
    setAnalysisText("");
    setError("");
    setMessage(be ? "Пул матэрыялаў ачышчаны." : "Пул материалов очищен.");
  }

  async function importSamples() {
    if (state.samples.length >= MAX_SAMPLES) return;
    const selected = await open({
      multiple: true, directory: false,
      title: be ? "Выберыце ўзоры W-Review" : "Выберите образцы W-Review",
      filters: [{ name: "Образцы", extensions: ["docx", "txt"] }],
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    setBusy("sample"); setError(""); setMessage("");
    try {
      const room = MAX_SAMPLES - state.samples.length;
      const added: WSample[] = [];
      for (const path of paths.slice(0, room)) {
        const text = await desktopApi.extractWReviewSample(path);
        const name = path.split(/[\\/]/).pop() || `Образец ${state.samples.length + added.length + 1}`;
        added.push({ id: id("sample"), name, text });
      }
      setState((current) => ({ ...current, samples: [...current.samples, ...added].slice(0, MAX_SAMPLES), styleContract: 0 }));
      setMessage(be ? `Дададзена ўзораў: ${added.length}. Абнавіце профіль стылю.` : `Добавлено образцов: ${added.length}. Обновите профиль стиля.`);
    } catch (reason) { setError(String(reason)); } finally { setBusy(""); }
  }

  async function buildStyleProfile() {
    const samples = state.samples.map((sample) => sample.text).filter((sample) => sample.trim());
    if (!samples.length) return;
    setBusy("style"); setError(""); setMessage("");
    try {
      const result = await wStyleProfile(
        samples,
        (seconds) => setMessage(be ? `Ліміт правайдара ШІ. Паўтор праз ~${seconds} с…` : `Временный лимит провайдера ИИ. Повтор через ~${seconds} с…`)
      );
      setState((current) => ({ ...current, styleProfile: result.styleProfile, styleContract: W_STYLE_CONTRACT_VERSION }));
      addUsage(result.usage);
      const styleModel = result.model.startsWith("@cf/") ? "Cloudflare GPT-OSS-120B"
        : result.model === "gemini-3.5-flash-lite" ? "Gemini 3.5 Flash-Lite" : result.model;
      const tokens = Math.max(0, result.usage.totalTokens).toLocaleString();
      setMessage(be
        ? `Профіль стылю гатовы. Мадэль: ${styleModel}. Токенаў: ${tokens}.`
        : `Профиль стиля готов. Модель: ${styleModel}. Токенов: ${tokens}.`);
    } catch (reason) { setError(String(reason)); } finally { setBusy(""); }
  }

  async function synthesize(route:"cloudflare_first"|"gemini_first") {
    if (!reviewReady) return;
    setBusy(route==="gemini_first"?"synthesize_gemini":"synthesize_cloudflare"); setError(""); setMessage("");
    const {excerpts:styleExcerpts,...styleComposition}=buildStylePattern(state.samples);
    try {
      const result = await wSynthesize({
        topicKey: `workspace-${activeSlot + 1}`,
        synthesisRoute:route,
        task: operatorTask,
        targetChars: state.targetChars,
        evidenceCards: evidenceCards(state.items),
        styleProfile: state.styleProfile,
        styleExcerpts,
        styleComposition,
        trends: selectedTrends,
        dossier: state.editorialMap!,
        density: state.density,
        sourceNames: Array.from(new Set(state.items.map((item) => canonicalWReviewSourceName(item.source)).filter(Boolean))),
      }, (seconds) => setMessage(be ? `Ліміт Groq. Генерацыя працягнецца праз ~${seconds} с…` : `Лимит Groq. Генерация продолжится автоматически через ~${seconds} с…`));
      setState(current=>({...current,reviewText:result.reviewText,
        sectionTitles:result.sectionTitles,boldPhrases:result.boldPhrases,
        activeReviewRoute:route,
        reviewVariants:{...current.reviewVariants,
          [route]:{text:result.reviewText,sectionTitles:result.sectionTitles,
            boldPhrases:result.boldPhrases,model:result.model}},
        factCheck:null,factCheckContract:0,auditDecisions:{}}));
      addUsage(result.usage);
      const warning=result.preflightWarnings.length
        ? " Возможные расхождения по Evidence: "+result.preflightWarnings.join("; ").slice(0,360) : "";
      const lengthNotice=result.lengthWithinTolerance?"":(be
        ? ` Аб'ём ${result.actualChars} знакаў замест ${result.targetChars}; праверце паўнату і пры неабходнасці дапрацуйце.`
        : ` Объём ${result.actualChars} знаков вместо ${result.targetChars}; проверьте полноту и при необходимости доработайте.`);
      setMessage((be?"Агляд атрыманы. Яго можна рэдагаваць і экспартаваць у DOCX.":"Обзор получен. Можно редактировать и экспортировать в DOCX.")+
        lengthNotice+warning);
    } catch (reason) {
      const text = String(reason);
      setError(text.includes("w_review_daily_generation_limit")
        ? (be
          ? "Для гэтай тэмы сёння ўжо сфарміраваны 2 агляды. Ліміт абновіцца ў 00:00 па Мінску."
          : "Для этой темы сегодня уже сформированы 2 обзора. Лимит обновится в 00:00 по Минску.")
        : text);
    } finally { setBusy(""); }
  }

  async function exportDocx() {
    if (!state.reviewText.trim()) { setError(be?"Агляд пусты.":"Обзор пуст."); return; }
    const exportCopy=resolvePoolMarkersForExport(state.reviewText.trim(),state.items);
    if(exportCopy.unresolved.length){
      setError((be?"Невядомыя спасылкі на матэрыялы: ":"Не удалось определить источники: ")+
        exportCopy.unresolved.join(", ")+". "+
        (be?"Праверце тэкст перад экспартам.":"Проверьте текст перед экспортом."));
      return;
    }
    const path = await save({ title: "W-Review DOCX", defaultPath: "W-Review.docx", filters: [{ name: "Word", extensions: ["docx"] }] });
    if (!path) return;
    // Only one unique URL per media outlet may be linked automatically.
    // Multiple different articles by the same outlet are left unlinked to
    // avoid sending the reader to the wrong publication.
    const sourceNames=Array.from(new Set(state.items
      .map(item=>canonicalWReviewSourceName(item.source)).filter(Boolean)));
    const sourceLinks=sourceNames.map(name=>{
        const urls=Array.from(new Set(state.items
          .filter(item=>canonicalWReviewSourceName(item.source)===name)
          .map(item=>item.url.trim()).filter(url=>/^https?:\/\//i.test(url))));
        return urls.length===1?{name,url:urls[0]}:null;
      }).filter((item):item is {name:string;url:string}=>Boolean(item));
    await desktopApi.exportWReview(path, exportCopy.text, sourceNames, state.sectionTitles, state.boldPhrases, sourceLinks);
    setMessage((be ? "DOCX захаваны ў фармаце W-Review." : "DOCX сохранён в формате W-Review.") + (exportCopy.replaced ? (be ? ` Выпраўлена спасылак: ${exportCopy.replaced}.` : ` Заменено внутренних обозначений источников: ${exportCopy.replaced}.`) : ""));
  }

  const densityOptions = <><option value="minimum">{be ? "мінімум" : "минимум"}</option><option value="moderate">{be ? "умерана" : "умеренно"}</option><option value="many">{be ? "многа" : "много"}</option><option value="all">{be ? "усе знойдзеныя" : "все найденные"}</option></>;
  async function browseCloud(){
    try{
      const row=await fetchCloud<WState>(userId);
      setCloudPreview(row?.payload||null);
      setCloudBrowserOpen(true);
      setError("");
    }catch(reason){setError("Не удалось открыть облачную библиотеку: "+String(reason));}
  }
  function importCloudItem(item:WItem){
    if(busy)return;
    if(state.items.some(x=>x.id===item.id||
      (item.url&&x.url&&item.url===x.url))){
      setMessage("Эта публикация уже присутствует в текущем пуле.");return;
    }
    if(state.items.length>=HARD_MAX_ITEMS){
      setError("В пуле 30 материалов. Сначала освободите место для облачной публикации.");return;
    }
    const safe={...item};
    // Keep the previous written review and source Evidence. An existing trend
    // map becomes stale, but must not be destroyed by simply browsing/importing.
    setState(current=>({...current,items:[...current.items,safe],mapContract:0}));
    setMessage("Публикация «"+safe.title+"» перенесена из облака с готовой Evidence. "+
      "Имеющиеся обзор и карта тенденций сохранены; перед новой генерацией пересчитайте тенденции.");
  }
  function importCloudSample(sample:WSample){
    if(busy)return;
    if(state.samples.some(x=>x.id===sample.id||x.text===sample.text)){
      setMessage("Этот образец уже имеется в авторском стиле.");return;
    }
    if(state.samples.length>=MAX_SAMPLES){
      setError("Уже загружено пять образцов. Чтобы добавить другой, сначала выберите ненужный.");return;
    }
    setState(current=>({...current,samples:[...current.samples,{...sample}],
      styleContract:0}));
    setMessage("Образец «"+sample.name+"» перенесён. Исходный текст сохранён; обновите профиль авторского стиля.");
  }
  function useCloudStyle(){
    const from=cloudPreview?.slots[0];if(!from||busy)return;
    const previous={samples:state.samples,styleProfile:state.styleProfile,
      styleContract:state.styleContract};
    try{localStorage.setItem(accountKey(userId)+":style-backup",
      JSON.stringify(previous));}catch{
      setError("Не удалось сохранить резервную копию местного авторского стиля.");return;
    }
    setState(current=>({...current,samples:from.samples||[],
      styleProfile:from.styleProfile||"",styleContract:from.styleContract||0}));
    setMessage("Облачный авторский стиль применён ко всем рабочим темам. "+
      "Предыдущий стиль сохранён локально и может быть восстановлен.");
  }
  function restoreLocalStyle(){
    try{
      const data=JSON.parse(localStorage.getItem(accountKey(userId)+":style-backup")||"null");
      if(!data||!Array.isArray(data.samples))throw Error("Нет сохранённой резервной копии.");
      setState(current=>({...current,samples:data.samples,
        styleProfile:String(data.styleProfile||""),styleContract:Number(data.styleContract||0)}));
      setMessage("Прежний авторский стиль восстановлен из локальной копии.");
    }catch(error){setError(String(error));}
  }
  const cloudLine=<div role="status" aria-live="polite"
    style={{display:"flex",alignItems:"center",gap:12,flexWrap:"wrap",fontSize:12,
      border:"1px solid var(--border,#dedede)",borderRadius:9,padding:"7px 11px",margin:"8px 0"}}>
    <span>{cloudStatus.kind==="saved"?"✓ ":cloudStatus.kind==="conflict"?"⚠ ":cloudStatus.kind==="offline"?"○ ":"↻ "}
      {be?"Воблака W-Review":"Облако W-Review"}: {cloudStatus.detail}</span>
    <button type="button" className="secondary-button" disabled={busy!==""||syncingRef.current}
      onClick={()=>void syncNow(true)}>{be?"Сінхранізаваць":"Синхронизировать"}</button>
    <button type="button" className="secondary-button" onClick={()=>void browseCloud()}>
      {be?"Паглядзець у воблаку":"Посмотреть в облаке"}</button>
  </div>;
  const cloudBrowser=cloudBrowserOpen&&<section className="panel" style={{padding:12,margin:"6px 0 12px"}}>
    <div style={{display:"flex",justifyContent:"space-between",gap:10}}>
      <b>{be?"Воблачная бібліятэка гэтай ўліковай запісы":"Облачная библиотека этой учётной записи"}</b>
      <button className="ghost-button" onClick={()=>setCloudBrowserOpen(false)}>×</button>
    </div>
    {!cloudPreview?<p>В облаке пока нет сохранённых рабочих материалов.</p>:<>
      {cloudPreview.slots.map((slot,index)=><div key={index} style={{marginTop:8}}>
        <b>{cloudPreview.names[index]||"Тема "+(index+1)} ({slot.items.length})</b>
        {slot.items.map(item=><div key={item.id} style={{display:"flex",alignItems:"center",gap:8,margin:"4px 0"}}>
          <span style={{flex:1}}>{item.source}: {item.title}</span>
          <button className="secondary-button" disabled={busy!==""} onClick={()=>importCloudItem(item)}>
            {be?"Дадаць у бягучы пул":"Добавить в текущий пул"}</button>
        </div>)}
      </div>)}
      <p><b>Авторские образцы ({cloudPreview.slots[0]?.samples?.length||0}):</b>
        <button type="button" className="secondary-button" style={{marginLeft:8}}
          disabled={busy!==""||!cloudPreview.slots[0]?.styleProfile}
          onClick={useCloudStyle}>Использовать облачный профиль стиля</button>
        {Boolean(localStorage.getItem(accountKey(userId)+":style-backup"))&&
          <button type="button" className="secondary-button" style={{marginLeft:8}}
            disabled={busy!==""} onClick={restoreLocalStyle}>Вернуть прежний стиль</button>}
      </p>
      {(cloudPreview.slots[0]?.samples||[]).map(sample=><div key={sample.id}
        style={{display:"flex",gap:8,alignItems:"center",margin:"4px 0"}}>
        <span style={{flex:1}}>{sample.name}</span>
        <button className="secondary-button" disabled={busy!==""} onClick={()=>importCloudSample(sample)}>
          {be?"Узяць узор":"Добавить образец"}</button>
      </div>)}
    </>}
  </section>;
  if (section === "style") {
    return <div className="view-stack w-review w-review-style-page">
      <section className="view-heading"><div><div className="eyebrow dark">W-REVIEW</div><h2>{be ? "Аўтарскі стыль" : "Авторский стиль"}</h2><p>{be ? "Дадайце да 5 узораў DOCX/TXT і стварыце профіль, які будзе выкарыстоўвацца ў наступных аглядах." : "Добавьте до 5 образцов DOCX/TXT и создайте профиль, который будет использоваться в следующих обзорах."}</p></div><div className="w-review-style-heading-actions"><span className={`badge ${styleReady?"ready":""}`}>{styleReady?"✓":state.samples.length+"/"+MAX_SAMPLES}</span><button className="ghost-button w-review-close-button" onClick={onCloseStyle} aria-label={be?"Закрыць аўтарскі стыль":"Закрыть авторский стиль"} title={be?"Закрыць":"Закрыть"}>×</button></div></section>
      {message && <div className="notice success">{message}</div>}{error && <div className="notice error">{error}</div>}
      {cloudLine}{cloudBrowser}
      <section className="panel w-review-style"><div className="panel-head"><div><h3>{be?"Узоры і профіль":"Образцы и профиль"}</h3><p>{be?"Профіль можна выкарыстоўваць для многіх аглядаў без пераліку." : "Профиль можно использовать для многих обзоров без пересчёта."}</p></div></div>
        <div className="w-review-controls"><button className="secondary-button" disabled={busy!==""||state.samples.length>=MAX_SAMPLES} onClick={importSamples}>{busy==="sample"?"…":be?"Дадаць DOCX/TXT":"Добавить DOCX/TXT"}</button><button className="primary-button" disabled={busy!==""||!state.samples.length} onClick={buildStyleProfile}>{busy==="style"?"…":styleReady?(be?"Абнавіць профіль":"Обновить профиль"):(be?"Стварыць профіль стылю":"Создать профиль стиля")}</button></div>
        {state.samples.length>0&&<div className="w-review-samples">{state.samples.map((sample)=><div key={sample.id}><span>{sample.name}</span><button className="ghost-button small-button" onClick={()=>setState((current)=>({...current,samples:current.samples.filter((item)=>item.id!==sample.id),styleContract:0}))}>×</button></div>)}</div>}
        {styleReady&&<p className="w-review-style-ready">{be?"✓ Профіль стылю гатовы":"✓ Профиль стиля готов"}</p>}
      </section>
    </div>;
  }

  const allEvidenceReady=state.items.length>0 && prepared===state.items.length;
  const evidenceRecords=state.items.reduce((n,item)=>
    n+(item.evidenceContract===W_EVIDENCE_CONTRACT_VERSION
      ?item.evidenceData?.validation.accepted||0:0),0);
  const canRunPool=busy===""&&state.items.length>0&&state.items.length<=MAX_ITEMS&&
    topicReady&&overLimitCount===0;
  const remainingArticles=state.items.length-prepared;
  const analysisButtonText=busy==="analyze" || busy==="map"
    ? (analysisText || (be?"Аналізую…":"Анализирую…"))
    : allEvidenceReady
      ? (be?"Разлічыць тэндэнцыі":"Рассчитать тенденции")
      : prepared>0
        ? (be?"Працягнуць аналіз (засталося ":"Продолжить анализ (осталось ")+remainingArticles+")"
        : (be?"Прааналізаваць пул":"Проанализировать пул");

  return <div className="view-stack w-review">
    {cloudLine}{cloudBrowser}
    <section className="view-heading"><div><div className="eyebrow dark">W-REVIEW</div><h2>{be ? "Папярэдні агляд" : "Предварительный обзор"}</h2><p>{be ? "Збярыце матэрыялы, задайце тэму і атрымаеце абагульнены погляд на медыяполе." : "Соберите материалы, задайте тему и получите обобщённый взгляд на медиаполе."}</p></div><div className="w-review-metrics"><b>{state.items.length}/{MAX_ITEMS}</b><span>~{estimateTokens(totalChars).toLocaleString()} input tokens</span></div></section>
    <div role="tablist" aria-label={be?"Тэмы W-Review":"Темы W-Review"} style={{display:"flex",gap:12,flexWrap:"wrap",marginBottom:12}}>
      {workspaces.names.map((name,index)=><div key={index} style={{display:"flex",alignItems:"center",gap:6,padding:"6px 8px",borderRadius:8,border:index===activeSlot?"2px solid var(--accent, #b91c1c)":"1px solid #8885",maxWidth:260}}>
        <button role="tab" aria-selected={index===activeSlot} disabled={busy!==""} onClick={()=>switchWorkspace(index)} className={index===activeSlot?"primary-button":"secondary-button"} style={{padding:"6px 10px",whiteSpace:"nowrap"}}>{index+1}</button>
        <span title={workspaces.slots[index].topic||name} style={{display:"inline-block",maxWidth:155,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",fontWeight:index===activeSlot?700:400}}>{workspaces.slots[index].topic||name}</span>
        <span title={be?"Матэрыялаў у пуле":"Материалов в пуле"}>{workspaces.slots[index].items.length}</span>
      </div>)}
    </div>
    {message && <div className="notice success">{message}</div>}{error && <div className="notice error">{error}</div>}

    <section className="panel w-review-import"><div className="panel-head"><div><h3>{be ? "1. Матэрыялы" : "1. Материалы"}</h3><p>{be ? "Прамая загрузка, закладка → Monitor або ручны ўвод." : "Прямая загрузка, закладка → Monitor или ручной ввод."}</p></div></div>
      <div className="w-review-import-row"><input value={url} onChange={(e)=>setUrl(e.target.value)} placeholder="https://…" /><button className="secondary-button" onClick={importUrl} disabled={busy!==""||!url.trim()||state.items.length>=MAX_ITEMS}>{busy==="url"?"…":be?"Спампаваць":"Скачать"}</button><button className="primary-button" onClick={pasteBrowser} disabled={busy!==""||state.items.length>=MAX_ITEMS}>{busy==="clipboard"?"…":be?"Уставіць з браўзера":"Вставить из браузера"}</button><button className="ghost-button" onClick={()=>setManualOpen((v)=>!v)}>{be?"Дадаць уручную":"Добавить вручную"}</button><button className="ghost-button" onClick={copyBookmarklet}>→ Monitor</button></div>
      {manualOpen&&<div className="w-review-manual"><input placeholder={be?"Загаловак":"Заголовок"} value={manual.title} onChange={(e)=>setManual({...manual,title:e.target.value})}/><input placeholder={be?"Крыніца":"Источник"} value={manual.source} onChange={(e)=>setManual({...manual,source:e.target.value})}/><input placeholder={be?"Краіна / рэгіён":"Страна / регион"} value={manual.region} onChange={(e)=>setManual({...manual,region:e.target.value})}/><input placeholder="URL" value={manual.url} onChange={(e)=>setManual({...manual,url:e.target.value})}/><textarea placeholder={be?"Тэкст публікацыі":"Текст публикации"} value={manual.text} onChange={(e)=>setManual({...manual,text:e.target.value})}/><button className="primary-button" disabled={busy!==""} onClick={()=>{try{addItem(manual);setManual({title:"",source:"",region:"",url:"",text:""});setManualOpen(false)}catch(reason){setError(String(reason))}}}>{be?"Дадаць":"Добавить"}</button></div>}
    </section>

    <section className="panel w-review-task">
      <div className="panel-head"><div><h3>{be?"2. Заданне для агляду":"2. Задание для обзора"}</h3>
        <p>{be?"Тэма абавязковая. Задачы і выключэнні — пры неабходнасці.":"Тема обязательна. Задачи и исключения — по необходимости."}</p></div></div>
      <label style={{display:"block",marginBottom:12}}><strong>{be?"Тэма агляду *":"Тема обзора *"}</strong>
        <input maxLength={140} disabled={busy==="analyze"} value={state.topic} onChange={e=>setState(current=>invalidateMap({...current,topic:e.target.value}))}
          placeholder={be?"Напрыклад: Міжнародная рэакцыя на санкцыі":"Например: Международная реакция на санкции"}/>
      </label>
      <div style={{display:"grid",gap:10}}>
        {state.tasks.map((value,index)=><label key={index} style={{display:"block"}}>
          <span style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10}}>
            <strong>{be?"Задача":"Задача"} {index+1}{index===0?(be?" (неабавязкова)":" (необязательно)"):""}</strong>
            {index>0&&<button type="button" className="ghost-button small-button" disabled={busy!==""} aria-label={be?"Выдаліць задачу":"Удалить задачу"}
              onClick={()=>setState(current=>invalidateMap({...current,tasks:current.tasks.filter((_,i)=>i!==index)}))}>×</button>}
          </span>
          <textarea rows={2} maxLength={160} disabled={busy==="analyze"} value={value} onChange={e=>setState(current=>invalidateMap({...current,tasks:current.tasks.map((task,i)=>i===index?e.target.value:task)}))}
            placeholder={index===0?"Что проанализировать, на чём сделать акцент? Например: основные тенденции и оценки СМИ."
              :"Дополнительный акцент: аргументы экспертов, риски, прогнозы, различия в позициях…"}/>
        </label>)}
        {state.tasks.length<5&&<button type="button" className="secondary-button small-button" disabled={busy!==""} style={{justifySelf:"start"}}
          onClick={()=>setState(current=>invalidateMap({...current,tasks:[...current.tasks,""]}))}>
          + {be?"Дадаць задачу":"Добавить задачу"}
        </button>}
      </div>
      <label style={{display:"block",marginTop:14}}><strong>{be?"Што выключыць з агляду":"Что исключить из обзора"}</strong>
        <textarea rows={2} maxLength={300} disabled={busy==="analyze"} value={state.exclusions} onChange={e=>setState(current=>invalidateMap({...current,exclusions:e.target.value}))}
          placeholder={be?"Якія сюжэты, звесткі ці аспекты не закранаць…":"Что не затрагивать? Например: историю вопроса, неподтверждённые слухи, второстепенные реакции."}/>
      </label>
    </section>

    <section className="w-review-grid">
      <aside className="panel w-review-pool"><div className="panel-head"><div><h3>{be?"Пул матэрыялаў":"Пул материалов"}</h3><p>{state.items.length ? (allEvidenceReady ? (be?`Захаваны Evidence: ${prepared}/${state.items.length}, ${evidenceRecords} запісаў`:`Сохранены Evidence: ${prepared}/${state.items.length}, ${evidenceRecords} записей`) : (be?`Захаваны Evidence: ${prepared}/${state.items.length}`:`Сохранены Evidence: ${prepared}/${state.items.length}`)) : (be?"пакуль пуста":"пока пусто")}{allEvidenceReady&&!mapReady?(be?" · тэндэнцыі не разлічаны":" · тенденции не рассчитаны"):""}</p></div><button className="ghost-button small-button" disabled={busy!==""||!state.items.length} onClick={clearPool}>{be?"Ачысціць":"Очистить"}</button></div>
        {state.items.map((item,index)=><button key={item.id} className={`w-review-item ${active?.id===item.id?"active":""}`} onClick={()=>setActiveId(item.id)}><span>P{String(index+1).padStart(2,"0")}</span><div><b>{item.title}</b><small>{item.source}{item.evidence&&item.evidenceContract===W_EVIDENCE_CONTRACT_VERSION?" · ✓ "+(item.evidenceData?.records.length||0)+" записей · "+evidenceModelLabel(item.evidenceData?.model)+(item.evidenceData?.validation ? " · "+item.evidenceData.validation.covered_passages+"/"+item.evidenceData.validation.total_passages+" фрагментов" : ""):""}
          {item.evidenceData?.quality_warnings?.length ? " · проверить полноту" : ""}
          {item.editorialText.length>MAX_ITEM_CHARS?` · +${(item.editorialText.length-MAX_ITEM_CHARS).toLocaleString()} знаков`:""}</small></div></button>)}
        <div className="w-review-pool-action">
          <button className="primary-button" disabled={!canRunPool}
            onClick={()=>allEvidenceReady?recalculateTrends():analyzePool(false)}>{analysisButtonText}</button>
          {allEvidenceReady&&<button className="secondary-button small-button" disabled={!canRunPool}
            onClick={()=>{if(window.confirm(be?"Пачаць аналіз усяго пула нанова? Старыя Evidence будуць заменены новымі.":"Переанализировать все публикации заново? Сохранённые Evidence будут заменены новыми по мере обработки."))analyzePool(true);}}>{be?`Перааналізаваць пул (${state.items.length} публікацый)`:`Переанализировать пул (${state.items.length} публикаций)`}</button>}
          {busy==="analyze"&&<small>{analysisText}</small>}{error&&<small style={{color:"#b42318",whiteSpace:"normal"}}>{error}</small>}{overLimitCount>0&&<small className="w-review-limit-warning" role="alert">
            {be ? `Скараціце ${overLimitCount} публікац. да ${MAX_ITEM_CHARS.toLocaleString()} знакаў: пакуль аналіз адключаны.`
              : `Сократите ${overLimitCount} публикац. до ${MAX_ITEM_CHARS.toLocaleString()} знаков: анализ пока недоступен.`}
          </small>}
          {!topicReady&&state.items.length>0&&<small>{be?"Для аналізу ўкажыце тэму вышэй.":"Для анализа укажите тему выше."}</small>}
          {state.items.length>MAX_ITEMS&&<small style={{color:"#b42318"}}>Сократите пул до {MAX_ITEMS} публикаций. Сохранённые материалы не удаляются автоматически.</small>}</div>
      </aside>
      <div className="panel w-review-editor">{active?<><div className="panel-head"><div><h3>{active.title}</h3><p>{active.source}{active.region?` · ${active.region}`:""}</p></div><button className="ghost-button small-button" disabled={busy!==""} onClick={()=>setState((current)=>invalidateMap({...current,items:current.items.filter((item)=>item.id!==active.id)}))}>{be?"Выдаліць":"Удалить"}</button></div><div className="w-review-exact"><select value={compressionMode} onChange={(e)=>setCompressionMode(e.target.value as CompressionMode)}><option value="light">20–30%</option><option value="standard">30–50%</option><option value="maximum">50–70%</option><option value="extract">70–90%</option></select><button className="secondary-button small-button" disabled={busy!==""} onClick={exact}>Exact</button><button className="ghost-button small-button" disabled={busy!==""} onClick={()=>updateItem(active.id,{editorialText:active.sourceText})}>{be?"Вярнуць зыходны":"Вернуть исходный"}</button></div><div className="w-review-length-state">
  <span className={active.editorialText.length>MAX_ITEM_CHARS?"exceeded":"within"}>
    {active.editorialText.length.toLocaleString()} / {MAX_ITEM_CHARS.toLocaleString()} {be?"знакаў для ІІ":"знаков для ИИ"}
  </span>
  {active.editorialText.length>MAX_ITEM_CHARS&&<strong>
    {be?`Не змяшчаецца ${(active.editorialText.length-MAX_ITEM_CHARS).toLocaleString()} знакаў. Выдаліце неважныя фрагменты перад аналізам.`
      :`Не помещается ${(active.editorialText.length-MAX_ITEM_CHARS).toLocaleString()} знаков. Удалите малозначимые фрагменты перед анализом.`}
  </strong>}
</div>
<div className="w-review-text-guard">
  <div className="w-review-text-backdrop" aria-hidden="true">
    <span>{active.editorialText.slice(0,MAX_ITEM_CHARS)}</span><span className="w-review-text-tail">{active.editorialText.slice(MAX_ITEM_CHARS)}</span>{"\n"}
  </div>
  <textarea className="report-editor-textarea w-review-edit-input" lang={be?"be":"ru"} spellCheck={true} disabled={busy==="analyze"}
    aria-label={be?"Рэдагуемы тэкст публікацыі":"Редактируемый текст публикации"}
    value={active.editorialText} onChange={(e)=>updateItem(active.id,{editorialText:e.target.value})}
    onScroll={(event)=>{
      const backdrop=event.currentTarget.previousElementSibling as HTMLDivElement|null;
      if(backdrop){backdrop.scrollTop=event.currentTarget.scrollTop;backdrop.scrollLeft=event.currentTarget.scrollLeft;}
    }}/>
</div></>:<div className="report-empty">{be?"Выберыце матэрыял.":"Выберите материал."}</div>}</div>
    </section>

    {mapReady&&state.editorialMap&&<section className="panel w-review-map"><div className="panel-head"><div><h3>{be?"3. Тэндэнцыі медыяполя":"3. Тенденции медиаполя"}</h3><p>{be?"Зніміце галачку толькі з тых акцэнтаў, якія не павінны ўваходзіць у агляд." : "Основные тенденции включены по умолчанию. Дополнительные (периферийные) — на выбор оператора."}</p></div><button className="ghost-button small-button" disabled={busy!==""} onClick={recalculateTrends}>{be?"Пералічыць":"Пересчитать"}</button></div>
      <div className="w-review-trends">{state.editorialMap.trends.map((trend,index)=><label key={trend.id} className={`w-review-trend ${state.selectedTrendIds.includes(trend.id)&&!isTechnicalReviewQueue(trend)?"selected":""}`}><input type="checkbox" disabled={busy!==""||isTechnicalReviewQueue(trend)} checked={!isTechnicalReviewQueue(trend)&&state.selectedTrendIds.includes(trend.id)} onChange={()=>{if(isTechnicalReviewQueue(trend))return;setState((current)=>({...current,selectedTrendIds:current.selectedTrendIds.includes(trend.id)?current.selectedTrendIds.filter((value)=>value!==trend.id):[...current.selectedTrendIds,trend.id],reviewText:"",reviewVariants:{},activeReviewRoute:undefined,factCheck:null,factCheckContract:0}));}}/><span><b>{index+1}. {trend.title}{isTechnicalReviewQueue(trend)?(be?" — патрабуе размеркавання":" — требуется распределение"):trend.operator_optional?(be?" — дадатковая, на выбар":" — дополнительная, на выбор"):""}</b><small>{trend.summary}</small>
        {trend.operator_optional&&trend.optional_reason&&<small>{be?"Чаму асобна":"Почему отдельно"}: {trend.optional_reason}</small>}
        <small>{be?"Сюжэтныя лініі":"Сюжетные ветки"}: {trend.branches.length} · {be?"абавязковыя":"обязательные"}: {trend.branches.filter(b=>b.required).length}</small>
        <small>{trend.branches.filter(b=>b.required).map(b=>b.title).join(" · ")}</small>
        </span></label>)}</div>
      {reviewQueueItems.length>0&&<div className="w-review-editorial-review-queue" style={{border:"1px solid #d6a573",borderRadius:12,padding:12,margin:"12px 0",fontSize:13}}>
        <b>{be?"Не размеркаваныя па сюжэтах публікацыі":"Публикации, не распределённые по сюжетам"}: {reviewQueueItems.length}</b>
        <p style={{fontSize:12,margin:"5px 0 10px"}}>{be?
          "Матэрыялы ўжо знаходзяцца ў пуле і маюць правераныя Evidence. Гэта не асобная тэндэнцыя. Прызначце кожны матэрыял да адпаведнай сюжэтнай веткі, не запускаючы ІІ паўторна.":
          "Эти материалы уже есть в пуле и имеют проверенные Evidence. Это не самостоятельная тенденция. Назначьте каждому подходящую сюжетную ветку без повторного анализа ИИ."}</p>
        {reviewQueueItems.map(p=>{
          const position=Number(p.publicationId.slice(1))-1;
          const item=state.items[position];
          return <div key={p.publicationId} style={{padding:"8px 0",borderTop:"1px solid #dcd4cb"}}>
            <div><b>{p.publicationId} · {item?.title||p.publicationId}</b>
              {" · "}<span>{item?.source||"Источник"}</span></div>
            <p style={{fontSize:12,margin:"4px 0"}}>{p.claim}</p>
            <div style={{display:"flex",flexWrap:"wrap",gap:8,alignItems:"center"}}>
              <select aria-label={"Выбрать сюжет для "+p.publicationId} value={queueTargets[p.publicationId]||""}
                disabled={busy!==""}
                onChange={e=>setQueueTargets(current=>({...current,[p.publicationId]:e.target.value}))}
                style={{minWidth:240,maxWidth:"100%",flex:"1 1 240px"}}>
                <option value="">{be?"Абярыце сюжэтную ветку":"Выберите сюжетную ветку"}</option>
                {editorialTargets.map(t=><option key={t.branchId} value={t.branchId}>{t.trendTitle+" → "+t.branchTitle}</option>)}
              </select>
              <button type="button" className="secondary-button" disabled={busy!==""||!queueTargets[p.publicationId]}
                onClick={()=>reassignReviewQueue(p.publicationId)}>
                {be?"Замацаваць за сюжэтам":"Привязать к сюжету"}
              </button>
            </div>
          </div>;
        })}
        <small>{be?
          "Калі публікацыя не адпавядае ніводнай ветцы, не размяркоўвайце яе фармальна: яна застанецца па-за выбраным аглядам.":
          "Если публикация не соответствует ни одной ветке, не распределяйте её формально: она останется вне выбранного обзора."}</small>
      </div>}
      <details style={{margin:"10px 0",fontSize:12}}>
        <summary>{be?"Улік усіх публікацый":"Учёт всех публикаций"} — {state.editorialMap.coverage.length};
          {" "}{be?"звязана з сюжэтамі":"связано с сюжетами"}: {state.editorialMap.coverage.filter(c=>c.status==="used"||c.status==="supporting").length}; {" "}{be?"у выбраных тэндэнцыях":"в выбранных тенденциях"}: {new Set(selectedTrends.flatMap(t=>t.branches.flatMap(b=>[...b.evidence_ids,...b.contrary_evidence_ids].map(ref=>ref.split(":")[0])))).size}
        </summary>
        <div style={{maxHeight:220,overflowY:"auto",padding:"8px 4px"}}>
          {state.editorialMap.coverage.map(c=><p key={c.publication_id} style={{margin:"4px 0"}}>
            <strong>{c.publication_id}</strong> · {c.status} — {c.reason}
          </p>)}
        </div>
      </details>
      <div className="w-review-inventory">{be?"Знойдзена ў пуле":"Найдено в пуле"}: <b>{state.editorialMap.inventory.quotes}</b> {be?"цытат":"цитат"} · <b>{state.items.filter(item=>item.title.trim().length>0).length}</b> {be?"загалоўкаў публікацый":"заголовков публикаций"} ({be?"асобна выдзелена ў Evidence":"отдельно выделено в Evidence"}: {state.items.reduce((n,item)=>n+(item.evidenceData?.records?.filter(record=>record.kind==="headline").length||0),0)}) · <b>{state.editorialMap.inventory.experts}</b> {be?"экспертных каментарыяў":"экспертных комментариев"}</div>
      <div className="w-review-density">
        <label><span>{be?"Цытаты":"Цитаты"}</span><select value={state.density.quotes} onChange={(e)=>setState({...state,density:{...state.density,quotes:e.target.value as WDensity},reviewText:"",reviewVariants:{},activeReviewRoute:undefined,factCheck:null,factCheckContract:0})}>{densityOptions}</select></label>
        <label><span>{be?"Загалоўкі":"Заголовки"}</span><select value={state.density.headlines} onChange={(e)=>setState({...state,density:{...state.density,headlines:e.target.value as WDensity},reviewText:"",reviewVariants:{},activeReviewRoute:undefined,factCheck:null,factCheckContract:0})}>{densityOptions}</select></label>
        <label><span>{be?"Эксперты":"Эксперты"}</span><select value={state.density.experts} onChange={(e)=>setState({...state,density:{...state.density,experts:e.target.value as WDensity},reviewText:"",reviewVariants:{},activeReviewRoute:undefined,factCheck:null,factCheckContract:0})}>{densityOptions}</select></label>
      </div>
    </section>}

    <section className="panel w-review-final"><div className="panel-head"><div><h3>{be?"4. Выніковы агляд":"4. Итоговый обзор"}</h3><p>{be?"AI будуе тэкст па выбраных тэндэнцыях.":"AI строит текст по выбранным тенденциям."}</p></div></div>
      <div className="w-review-readiness"><span className={prepared===state.items.length&&state.items.length?"ready":""}>{prepared===state.items.length&&state.items.length?"✓":"○"} {be?"Матэрыялы прааналізаваны":"Материалы проанализированы"}</span><span className={selectedTrends.length?"ready":""}>{selectedTrends.length?"✓":"○"} {be?"Тэндэнцыі выбраны":"Тенденции выбраны"}</span><span className={topicReady?"ready":""}>{topicReady?"✓":"○"} {be?"Тэма ўказана":"Тема указана"}</span><span className={styleReady?"ready":""}>{styleReady?"✓":"○"} {be?"Аўтарскі стыль (абавязкова)":"Авторский стиль (обязательно)"}</span></div>
      {!styleReady&&<p style={{fontSize:11,color:"#9a443b",margin:"0 0 10px"}}>{be?"Перад фарміраваннем агляду стварыце профіль на ўкладцы «Аўтарскі стыль».":"Перед формированием обзора создайте профиль на вкладке «Авторский стиль»."}</p>}
      <div className="w-review-final-actions"><label className="w-review-length-control"><span>{be?"Аб\’ём, знакаў":"Объём, знаков"}</span><select value={state.targetChars} onChange={(e)=>setState({...state,targetChars:Number(e.target.value),reviewText:"",reviewVariants:{},activeReviewRoute:undefined,sectionTitles:[],boldPhrases:[],factCheck:null,factCheckContract:0})}><option value={1000}>1 000</option><option value={2000}>2 000</option><option value={3000}>3 000</option><option value={4000}>4 000</option><option value={6000}>6 000</option><option value={8000}>8 000</option></select></label><button className="primary-button" disabled={busy!==""||!reviewReady}
        onClick={()=>synthesize("gemini_first")}>{busy==="synthesize_gemini"?"…":be?"Стварыць агляд":"Сформировать обзор"}</button>
        <button className="secondary-button" disabled={!state.reviewText.trim()||busy!==""} onClick={exportDocx}>DOCX</button>
</div>
      <textarea className="report-editor-textarea w-review-final-text" lang={be?"be":"ru"} spellCheck={true} value={state.reviewText} onChange={(e)=>setState(current=>{
          const sectionTitles=current.sectionTitles.filter(value=>e.target.value.includes(value));
          const boldPhrases=current.boldPhrases.filter(value=>e.target.value.includes(value));
          return {...current,reviewText:e.target.value,sectionTitles,boldPhrases,
            reviewVariants:current.activeReviewRoute?{
              ...current.reviewVariants,[current.activeReviewRoute]:{
                text:e.target.value,sectionTitles,boldPhrases,
                model:current.reviewVariants?.[current.activeReviewRoute]?.model||""
              }}:current.reviewVariants};
        })} placeholder={be?"Тут з'явіцца выніковы агляд…":"Здесь появится итоговый обзор…"}/>
      <div className="w-review-usage">
         {be?"Знакаў":"Знаков"}: {state.reviewText.length.toLocaleString()} / {state.targetChars.toLocaleString()}
         {" · "}{be?"Дапушчальна":"Допуск"}: {Math.round(state.targetChars*.95).toLocaleString()}–{Math.round(state.targetChars*1.05).toLocaleString()}
         {state.reviewText.trim()&& (state.reviewText.length<Math.round(state.targetChars*.95)||state.reviewText.length>Math.round(state.targetChars*1.05))?
           <strong style={{color:"#9a443b"}}> · {be?"Адхіленне ад аб'ёму":"Отклонение от объёма"}</strong>:null}
         {" · "}{be?"Токенаў у гэтай сесіі":"Токенов в этой сессии"}: {usage.totalTokens.toLocaleString()}
       </div>
       <div className="w-review-model-info" style={{fontSize:12,opacity:0.72,marginTop:8}}>
         {be?"Маршрут генерацыі":"Маршрут генерации"}: Gemini 3.5 → Cloudflare GPT-OSS-120B ({be?"асноўны акаўнт":"основной аккаунт"}) → Cloudflare GPT-OSS-120B ({be?"рэзервовы акаўнт":"резервный аккаунт"}).
         {state.activeReviewRoute && state.reviewVariants?.[state.activeReviewRoute]?.model ?
           <> {" · "}{be?"Першапачатковая мадэль гэтага тэксту":"Исходная модель этого текста"}: {evidenceModelLabel(state.reviewVariants[state.activeReviewRoute]?.model)}</> : null}
       </div>
    </section>
  </div>;
}
