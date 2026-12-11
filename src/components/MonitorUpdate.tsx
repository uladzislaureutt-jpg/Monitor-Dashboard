import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../i18n";

type UpdateStatus = { state: "disabled" | "current" | "ready" | "unavailable"; version: string | null };
const FOUR_HOURS = 4 * 60 * 60 * 1000;
const TEN_MINUTES = 10 * 60 * 1000;

export function MonitorUpdate() {
  const { locale } = useI18n();
  const be = locale === "be";
  const [version, setVersion] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let stopped = false, timer: number | undefined;
    const check = async () => {
      let delay = FOUR_HOURS;
      try {
        const status = await invoke<UpdateStatus>("prepare_monitor_update");
        if (stopped) return;
        if (status.state === "ready" && status.version) { setVersion(status.version); return; }
        if (status.state === "disabled") return;
        if (status.state === "unavailable") delay = TEN_MINUTES;
      } catch {
        delay = TEN_MINUTES;
      }
      if (!stopped) timer = window.setTimeout(check, delay);
    };
    void check();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, []);
  if (!version) return null;
  async function install() {
    if (!version || installing) return;
    if (!window.confirm(be
      ? "Захавайце незавершаную працу. Monitor закрыецца, усталюе абнаўленне і перазапусціцца. Працягнуць?"
      : "Сохраните незавершённую работу. Monitor закроется, установит обновление и перезапустится. Продолжить?")) return;
    setInstalling(true); setError(false);
    try { await invoke("install_monitor_update", { version }); }
    catch { setError(true); setInstalling(false); }
  }
  return <aside role="status" className="monitor-update-notice" style={{position:"fixed",bottom:20,right:20,zIndex:10000,maxWidth:380,padding:16,background:"var(--panel, #fff)",color:"var(--text, #173047)",border:"1px solid #aab9c4",borderRadius:10,boxShadow:"0 4px 20px #0002"}}>
    <strong>{be ? "Абнаўленне гатова" : "Обновление готово"}: Monitor {version}</strong>
    <p>{be ? "Правераная версія спампаваная. Усталюйце яе пасля завяршэння працы." : "Проверенная версия скачана. Установите её после завершения работы."}</p>
    {error && <p role="alert">{be ? "Не ўдалося ўсталяваць. Паўтарыце спробу." : "Не удалось установить. Повторите попытку."}</p>}
    <button className="primary-button" disabled={installing} onClick={() => void install()}>{installing ? (be ? "Усталяванне…" : "Установка…") : (be ? "Абнавіць і перазапусціць" : "Обновить и перезапустить")}</button>
  </aside>;
}
