import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "./i18n";
import { createPresenceTracker, isPresenceInteraction } from "./presenceTracker";
import type { MonitorAccessState, WorkroomProfile, WorkroomSession } from "./types";
import {
  checkMonitorAccessRequest,
  clearAccessRequest,
  clearWorkroomSession,
  completeMonitorRegistration,
  getWorkroomAccessSnapshot,
  getWorkroomProfile,
  hydrateWorkroomPersistence,
  listMonitorAccess,
  loadAccessRequest,
  loadWorkroomConfig,
  loadWorkroomSession,
  recordMonitorPresence,
  requestMonitorAccess,
  requestPasswordRecovery,
  requestExistingUserMagicLink,
  saveWorkroomSession,
  setWorkroomPassword,
  signInWorkroom,
  updateWorkroomProfileLocale,
  verifySupabaseAuthLink,
} from "./workroom";

type AccessContextValue = {
  profile: WorkroomProfile;
  session: WorkroomSession;
  monitors: MonitorAccessState[];
  canOpenModule: (key: string) => boolean;
  refreshAccess: () => Promise<void>;
  setPreferredLocale: (locale: "ru" | "be") => Promise<void>;
  logout: () => void;
};

const AccessContext = createContext<AccessContextValue | null>(null);

export function useMonitorAccess() {
  const value = useContext(AccessContext);
  if (!value) throw new Error("useMonitorAccess must be used inside MonitorAccessProvider");
  return value;
}

export function MonitorAccessProvider({ children }: { children: ReactNode }) {
  const { locale, setLocale } = useI18n();
  const [session, setSession] = useState<WorkroomSession | null>(null);
  const [profile, setProfile] = useState<WorkroomProfile | null>(null);
  const [monitors, setMonitors] = useState<MonitorAccessState[]>([]);
  const [loading, setLoading] = useState(true);

  const refreshInFlight = useRef<{ userId: string; task: Promise<void> } | null>(null);

  async function refreshAccess(activeSession = loadWorkroomSession()) {
    if (!activeSession) return;
    if (refreshInFlight.current?.userId === activeSession.userId) return refreshInFlight.current.task;
    const userId = activeSession.userId;
    const task = (async () => {
      try {
        const config = loadWorkroomConfig();
        const identity = await getWorkroomAccessSnapshot(config, activeSession);
        if (loadWorkroomSession()?.userId !== userId) return;
        setSession(identity.session);
        saveWorkroomSession(identity.session);
        setProfile(identity.profile);
        if (identity.profile.locale !== locale) setLocale(identity.profile.locale);
        setMonitors(identity.profile.status === "active" ? identity.monitors : []);
      } catch {
        const current = loadWorkroomSession();
        if (current && current.userId !== userId) return;
        clearWorkroomSession();
        setSession(null);
        setProfile(null);
        setMonitors([]);
      }
    })();
    refreshInFlight.current = { userId, task };
    try { await task; }
    finally { if (refreshInFlight.current?.task === task) refreshInFlight.current = null; }
  }

  useEffect(() => {
    let cancelled = false;
    hydrateWorkroomPersistence().then(async ({ session: restored }) => {
      if (cancelled) return;
      if (!restored) { setLoading(false); return; }
      setSession(restored);
      try {
        const config = loadWorkroomConfig();
        const identity = await getWorkroomAccessSnapshot(config, restored);
        if (cancelled) return;
        setSession(identity.session);
        saveWorkroomSession(identity.session);
        setProfile(identity.profile);
        if (identity.profile.locale !== locale) setLocale(identity.profile.locale);
        setMonitors(identity.profile.status === "active" ? identity.monitors : []);
      } catch {
        clearWorkroomSession();
        if (!cancelled) { setSession(null); setProfile(null); setMonitors([]); }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }).catch(() => setLoading(false));
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!session) return;
    const timer = window.setInterval(() => { void refreshAccess(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [session?.userId]);
  useEffect(() => {
    const onSessionChanged = () => {
      const current = localStorage.getItem("monitor-workroom-network-session-v1");
      if (!current) {
        setSession(null);
        setProfile(null);
        setMonitors([]);
      }
    };
    window.addEventListener("monitor:workroom-session-changed", onSessionChanged);
    return () => window.removeEventListener("monitor:workroom-session-changed", onSessionChanged);
  }, []);

  useEffect(() => {
    const userId = session?.userId;
    if (loading || !userId || profile?.id !== userId || profile.status !== "active") return;
    const tracker = createPresenceTracker(async (event) => {
      const current = loadWorkroomSession();
      if (!current || current.userId !== userId) throw new Error("PRESENCE_SESSION_CHANGED");
      await recordMonitorPresence(loadWorkroomConfig(), current, event);
    });
    const open = () => { void tracker.open(); };
    const interact = (event: Event) => {
      if (isPresenceInteraction(event.isTrusted, document.visibilityState, document.hasFocus())) {
        void tracker.open(); // Retry an unsuccessful opening, without recording background activity.
        void tracker.activity();
      }
    };
    open();
    const events = ["pointerdown", "keydown", "wheel", "touchstart"];
    for (const event of events) window.addEventListener(event, interact, { capture: true, passive: true });
    window.addEventListener("online", open);
    return () => {
      for (const event of events) window.removeEventListener(event, interact, true);
      window.removeEventListener("online", open);
      tracker.dispose();
    };
  }, [loading, session?.userId, profile?.id, profile?.status]);

  async function setPreferredLocale(nextLocale: "ru" | "be") {
    setLocale(nextLocale);
    if (!session) return;
    try {
      const active = await updateWorkroomProfileLocale(loadWorkroomConfig(), session, nextLocale);
      setSession(active);
      saveWorkroomSession(active);
      setProfile((current) => current ? { ...current, locale: nextLocale } : current);
    } catch { /* local language switch remains available */ }
  }


  function logout() {
    clearWorkroomSession();
    setSession(null);
    setProfile(null);
    setMonitors([]);
    window.dispatchEvent(new Event("monitor:workroom-session-changed"));
  }

  if (loading) return <div className="access-splash"><div className="brand-mark large">M</div><span>Monitor</span></div>;
  if (!session || !profile) return <AccessScreen onAuthenticated={(nextSession, nextProfile, nextMonitors) => {
    setSession(nextSession); setProfile(nextProfile); setMonitors(nextMonitors);
    if (nextProfile.locale !== locale) setLocale(nextProfile.locale);
  }} />;
  if (profile.status !== "active") return <div className="access-shell"><div className="access-card suspended-card"><div className="brand-mark large">M</div><h1>{locale === "be" ? "Доступ прыпынены" : "Доступ приостановлен"}</h1><p>{locale === "be" ? "Доступ да Monitor прыпынены адміністратарам." : "Доступ к Monitor приостановлен администратором."}</p><button className="primary-button" onClick={logout}>{locale === "be" ? "Выйсці" : "Выйти"}</button></div></div>;

  const value: AccessContextValue = {
    profile, session, monitors,
    canOpenModule: (key) => profile.isAdmin || monitors.some((item) => item.monitorKey === key && item.enabled),
    refreshAccess: () => refreshAccess(), setPreferredLocale, logout,
  };
  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}

function AccessScreen({ onAuthenticated }: { onAuthenticated: (session: WorkroomSession, profile: WorkroomProfile, monitors: MonitorAccessState[]) => void }) {
  const { locale, setLocale } = useI18n();
  const config = loadWorkroomConfig();
  const [mode, setMode] = useState<"login" | "request" | "set-password">("login");
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [authLink, setAuthLink] = useState("");
  const [passwordFlow, setPasswordFlow] = useState<"bootstrap" | "recovery">("bootstrap");
  const [requestState, setRequestState] = useState(loadAccessRequest);
  const [requestStatus, setRequestStatus] = useState<"pending" | "approved" | "rejected" | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const be = locale === "be";
  const tx = {
    title: be ? "Маніторынг СМІ" : "Мониторинг СМИ",
    subtitle: be ? "Увайдзіце ў Monitor або запытайце доступ у адміністратара." : "Войдите в Monitor или запросите доступ у администратора.",
    login: be ? "Увайсці" : "Войти",
    request: be ? "Запытаць доступ" : "Запросить доступ",
    name: be ? "Імя / лагін" : "Имя / логин",
    email: "E-mail",
    password: be ? "Пароль" : "Пароль",
    confirm: be ? "Паўтарыце пароль" : "Повторите пароль",
    send: be ? "Адправіць запыт" : "Отправить запрос",
    pending: be ? "Запыт адпраўлены і чакае рашэння адміністратара." : "Запрос отправлен и ожидает решения администратора.",
    approved: be ? "Доступ дазволены. Прыдумайце пароль: не менш за 8 сімвалаў, мінімум адна літара і адна лічба." : "Доступ разрешён. Придумайте пароль: не менее 8 символов, минимум одна буква и одна цифра.",
    rejected: be ? "Запыт адхілены адміністратарам." : "Запрос отклонён администратором.",
    check: be ? "Праверыць рашэнне" : "Проверить решение",
    create: be ? "Стварыць уліковы запіс" : "Создать учётную запись",
    forgot: be ? "Забылі пароль?" : "Забыли пароль?",
    firstAdmin: be ? "Першасная настройка адміністратара" : "Первичная настройка администратора",
    recovery: be ? "Ліст для аднаўлення адпраўлены. Адкрыйце яго, скапіруйце поўную спасылку і ўстаўце ніжэй." : "Письмо для восстановления отправлено. Откройте его, скопируйте полную ссылку и вставьте ниже.",
    bootstrapSent: be ? "Ліст для пацверджання адпраўлены. Адкрыйце яго, скапіруйце поўную спасылку і ўстаўце ніжэй." : "Письмо для подтверждения отправлено. Откройте его, скопируйте полную ссылку и вставьте ниже.",
    authLink: be ? "Спасылка з ліста" : "Ссылка из письма",
    authLinkHelp: be ? "Не адкрывайце спасылку ў браўзеры. Скапіруйце яе цалкам з ліста і ўстаўце сюды." : "Не открывайте ссылку в браузере. Скопируйте её целиком из письма и вставьте сюда.",
    setPassword: be ? "Задаць новы пароль" : "Задать новый пароль",
    backLogin: be ? "Назад да ўваходу" : "Назад ко входу",
  };

  useEffect(() => {
    if (requestState) {
      setMode("request");
      setEmail(requestState.email);
      setDisplayName(requestState.displayName);
      void checkRequest(requestState, true);
    }
  }, []);

  async function login() {
    if (!email.trim() || !password) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const next = await signInWorkroom(config, email.trim(), password);
      const identity = await getWorkroomProfile(config, next);
      if (identity.profile.status !== "active") {
        clearWorkroomSession();
        setError(be ? "Доступ прыпынены адміністратарам." : "Доступ приостановлен администратором.");
        return;
      }
      const access = await listMonitorAccess(config, identity.session, identity.profile);
      saveWorkroomSession(access.session);
      onAuthenticated(access.session, identity.profile, access.monitors);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function submitRequest() {
    if (displayName.trim().length < 2 || !email.includes("@")) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const state = await requestMonitorAccess(config, displayName, email, locale);
      setRequestState(state); setRequestStatus("pending"); setMessage(tx.pending);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function checkRequest(state = requestState, silent = false) {
    if (!state) return;
    if (!silent) setBusy(true);
    setError("");
    try {
      const result = await checkMonitorAccessRequest(config, state);
      setRequestStatus(result.status);
      if (!silent) setMessage(result.status === "pending" ? tx.pending : result.status === "approved" ? tx.approved : tx.rejected);
    } catch (reason) { if (!silent) setError(String(reason)); }
    finally { if (!silent) setBusy(false); }
  }

  async function completeRegistration() {
    if (!requestState) return;
    if (password.length < 8 || !/[A-Za-zА-Яа-яЁёІіЎў]/.test(password) || !/\d/.test(password) || password !== confirm) {
      setError(be ? "Пароль павінен мець не менш за 8 сімвалаў, літару і лічбу; абодва ўводы павінны супадаць." : "Пароль должен содержать не менее 8 символов, букву и цифру; оба ввода должны совпадать.");
      return;
    }
    setBusy(true); setError("");
    try {
      await completeMonitorRegistration(config, requestState, password);
      setRequestState(null); setRequestStatus(null);
      const next = await signInWorkroom(config, requestState.email, password);
      const identity = await getWorkroomProfile(config, next);
      const access = await listMonitorAccess(config, identity.session, identity.profile);
      saveWorkroomSession(access.session);
      onAuthenticated(access.session, identity.profile, access.monitors);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function startPasswordFlow(kind: "bootstrap" | "recovery") {
    if (!email.trim()) return;
    setBusy(true); setError(""); setMessage("");
    try {
      if (kind === "bootstrap") await requestExistingUserMagicLink(config, email);
      else await requestPasswordRecovery(config, email);
      setPasswordFlow(kind);
      setMode("set-password");
      setMessage(kind === "bootstrap" ? tx.bootstrapSent : tx.recovery);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function finishPasswordFlow() {
    if (!authLink.trim()) return;
    if (password.length < 8 || !/[A-Za-zА-Яа-яЁёІіЎў]/.test(password) || !/\d/.test(password) || password !== confirm) {
      setError(be ? "Пароль павінен мець не менш за 8 сімвалаў, літару і лічбу; абодва ўводы павінны супадаць." : "Пароль должен содержать не менее 8 символов, букву и цифру; оба ввода должны совпадать.");
      return;
    }
    setBusy(true); setError("");
    try {
      const verified = await verifySupabaseAuthLink(config, authLink);
      let active = verified;
      try {
        active = await setWorkroomPassword(config, verified, password);
      } catch (reason) {
        const detail = String(reason);
        // Supabase returns same_password when the requested password is already
        // the account's current password. Treat that as a successful bootstrap.
        if (!detail.includes("same_password")) throw reason;
      }
      const identity = await getWorkroomProfile(config, active);
      if (identity.profile.status !== "active") {
        clearWorkroomSession();
        setError(be ? "Доступ прыпынены адміністратарам." : "Доступ приостановлен администратором.");
        return;
      }
      const access = await listMonitorAccess(config, identity.session, identity.profile);
      saveWorkroomSession(access.session);
      setMessage("");
      onAuthenticated(access.session, identity.profile, access.monitors);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  function resetRejected() {
    clearAccessRequest();
    setRequestState(null); setRequestStatus(null); setMessage(""); setError("");
  }

  return <div className="access-shell">
    <div className="access-card">
      <div className="access-brand"><div className="brand-mark large">M</div><div><b>Monitor</b><span>{tx.title}</span></div></div>
      <div className="access-language"><button className={locale === "ru" ? "active" : ""} onClick={() => setLocale("ru")}>РУ</button><button className={locale === "be" ? "active" : ""} onClick={() => setLocale("be")}>БЕЛ</button></div>
      <h1>{tx.title}</h1><p>{tx.subtitle}</p>
      {!requestState && <div className="access-tabs"><button className={mode === "login" ? "active" : ""} onClick={() => setMode("login")}>{tx.login}</button><button className={mode === "request" ? "active" : ""} onClick={() => setMode("request")}>{tx.request}</button></div>}
      {message && mode !== "set-password" && <div className="notice success">{message}</div>}
      {error && <div className="notice error">{error}</div>}
      {mode === "login" && !requestState && <div className="access-form">
        <label>{tx.email}<input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" /></label>
        <label>{tx.password}<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" onKeyDown={(e) => { if (e.key === "Enter") void login(); }} /></label>
        <button className="primary-button" disabled={busy} onClick={login}>{busy ? "…" : tx.login}</button>
        <button className="link-button access-forgot" disabled={busy || !email.trim()} onClick={() => void startPasswordFlow("recovery")}>{tx.forgot}</button>
        <button className="link-button access-first-admin" disabled={busy || !email.trim()} onClick={() => void startPasswordFlow("bootstrap")}>{tx.firstAdmin}</button>
      </div>}
      {mode === "set-password" && !requestState && <div className="access-form">
        <div className="access-request-state approved">{message || (passwordFlow === "bootstrap" ? tx.bootstrapSent : tx.recovery)}</div>
        <label>{tx.authLink}<textarea className="access-link-input" value={authLink} onChange={(e) => setAuthLink(e.target.value)} placeholder={tx.authLinkHelp} rows={4} /></label>
        <label>{tx.password}<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></label>
        <label>{tx.confirm}<input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" /></label>
        <button className="primary-button" disabled={busy || !authLink.trim()} onClick={finishPasswordFlow}>{busy ? "…" : tx.setPassword}</button>
        <button className="secondary-button" disabled={busy} onClick={() => { setMode("login"); setAuthLink(""); setPassword(""); setConfirm(""); setMessage(""); setError(""); }}>{tx.backLogin}</button>
      </div>}
      {(mode === "request" || requestState) && <div className="access-form">
        {!requestState && <><label>{tx.name}<input value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={80} /></label><label>{tx.email}<input value={email} onChange={(e) => setEmail(e.target.value)} /></label><button className="primary-button" disabled={busy || displayName.trim().length < 2 || !email.includes("@")} onClick={submitRequest}>{busy ? "…" : tx.send}</button></>}
        {requestState && requestStatus !== "approved" && requestStatus !== "rejected" && <><div className="access-request-state">{tx.pending}</div><button className="secondary-button" disabled={busy} onClick={() => checkRequest()}>{busy ? "…" : tx.check}</button></>}
        {requestState && requestStatus === "approved" && <><div className="access-request-state approved">{tx.approved}</div><label>{tx.password}<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></label><label>{tx.confirm}<input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" /></label><button className="primary-button" disabled={busy} onClick={completeRegistration}>{busy ? "…" : tx.create}</button></>}
        {requestState && requestStatus === "rejected" && <><div className="access-request-state rejected">{tx.rejected}</div><button className="secondary-button" onClick={resetRejected}>{tx.request}</button></>}
      </div>}
    </div>
  </div>;
}
