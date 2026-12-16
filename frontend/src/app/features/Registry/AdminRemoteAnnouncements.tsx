import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { WorkspaceLayout } from "../../layout/WorkspaceLayout";
import { announcementTextColor } from "../../layout/tabletAnnouncements";
import { useProtectedSession } from "../../router/ProtectedRoute";
import { canOpenLecturerPlan } from "../../services/authService";
import AdminPanelSection from "./adminPanel/AdminPanelSection";
import AdminPanelTable from "./adminPanel/AdminPanelTable";
import { useAdminScrollRoot } from "./useAdminScrollRoot";
import "./AdminRegistry.css";
import "./AdminRemoteAnnouncements.css";

const api = "/api/announcements/admin";

type Scope = "university" | "faculty" | "building" | "room";

interface Announcement {
  id: string;
  title: string;
  body: string;
  color: string;
  priority: number;
  scope: Scope;
  targets: string[];
  startsAt: string;
  endsAt: string | null;
  createdAt: string;
  source: string;
  status: "active" | "scheduled" | "ended" | "cancelled";
}

interface Source {
  id: number;
  name: string;
  address: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface Plan {
  refreshedAt: string | null;
  refreshing: boolean;
  rooms: number;
  faculties: { code: string; buildings: { code: string; rooms: string[] }[] }[];
}

interface Snapshot {
  clientIp: string;
  sources: Source[];
  announcements: Announcement[];
  plan: Plan;
}

const colors: [string, string][] = [
  ["#c62828", "Czerwony"], ["#ef6c00", "Pomarańczowy"], ["#f9a825", "Żółty"], ["#2e7d32", "Zielony"],
  ["#1565c0", "Niebieski"], ["#6a1b9a", "Fioletowy"], ["#455a64", "Szary"], ["#111111", "Czarny"],
];
const scopeLabels: Record<Scope, string> = {
  university: "Cała uczelnia", faculty: "Wydziały", building: "Budynki", room: "Sale",
};
const statusLabels: Record<Announcement["status"], string> = {
  active: "Wyświetlany", scheduled: "Zaplanowany", ended: "Zakończony", cancelled: "Wycofany",
};
const formatter = new Intl.DateTimeFormat("pl-PL", {
  day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Warsaw",
});
const formatDate = (value: string | null) => value ? formatter.format(new Date(value)) : "—";
const toIso = (value: string) => value ? new Date(value).toISOString() : undefined;

const emptyForm = {
  title: "", body: "", color: "#1565c0", priority: 5, scope: "university" as Scope,
  targets: [] as string[], startsAt: "", endsAt: "",
};

async function send(path: string, init: RequestInit = {}) {
  const response = await fetch(api + path, {
    credentials: "include", ...init,
    headers: init.body ? { "Content-Type": "application/json" } : undefined,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { message?: string; errors?: { message: string }[] } | null;
    throw new Error([data?.message, ...(data?.errors ?? []).map(({ message }) => message)].filter(Boolean).join(" ")
      || "Nie udało się wykonać operacji.");
  }
  return response.status === 204 ? null : response.json();
}

export default function AdminRemoteAnnouncements() {
  useAdminScrollRoot();
  const session = useProtectedSession();
  const targetListId = useId();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [targetInput, setTargetInput] = useState("");
  const [source, setSource] = useState({ name: "", address: "" });

  const load = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(api, { cache: "no-store", credentials: "include", signal });
    if (!response.ok) throw new Error();
    setSnapshot(await response.json());
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch(() => {
      if (!controller.signal.aborted) setError("Nie udało się pobrać komunikatów.");
    });
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (!snapshot?.plan.refreshing) return;
    const timer = window.setTimeout(() => void load().catch(() => undefined), 5_000);
    return () => window.clearTimeout(timer);
  }, [load, snapshot]);

  const targetOptions = useMemo(() => {
    const faculties = snapshot?.plan.faculties ?? [];
    if (form.scope === "faculty") return faculties.map(({ code }) => code);
    if (form.scope === "building") return faculties.flatMap(({ buildings }) => buildings.map(({ code }) => code));
    if (form.scope === "room") return faculties.flatMap(({ buildings }) => buildings.flatMap(({ rooms }) => rooms));
    return [];
  }, [form.scope, snapshot]);

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      await load();
      setNotice(success);
      return true;
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Nie udało się wykonać operacji.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const addTarget = () => {
    const value = targetInput.trim();
    if (!value) return;
    setForm((current) => current.targets.includes(value) ? current : { ...current, targets: [...current.targets, value] });
    setTargetInput("");
  };

  const submitAnnouncement = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const sent = await run(() => send("/announcements", {
      method: "POST",
      body: JSON.stringify({
        title: form.title, body: form.body, color: form.color, priority: form.priority, scope: form.scope,
        targets: form.scope === "university" ? [] : form.targets,
        startsAt: toIso(form.startsAt), endsAt: toIso(form.endsAt),
      }),
    }), "Komunikat został wysłany.");
    if (sent) setForm(emptyForm);
  };

  const submitSource = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const added = await run(() => send("/sources", { method: "POST", body: JSON.stringify(source) }), "Adres został dodany.");
    if (added) setSource({ name: "", address: "" });
  };

  const current = snapshot?.announcements.filter(({ status }) => status === "active" || status === "scheduled") ?? [];
  const history = snapshot?.announcements.filter(({ status }) => status === "ended" || status === "cancelled") ?? [];
  const origin = window.location.origin;

  const announcementRows = (items: Announcement[], withActions: boolean) => items.map((announcement) => (
    <tr key={announcement.id}>
      <td data-label="Komunikat">
        <span className="remote-announcements__swatch" style={{ background: announcement.color }} aria-hidden="true" />
        <strong>{announcement.title}</strong>
        {announcement.body && <span className="remote-announcements__body">{announcement.body}</span>}
      </td>
      <td data-label="Zasięg">
        {scopeLabels[announcement.scope]}{announcement.targets.length ? ": " + announcement.targets.join(", ") : ""}
      </td>
      <td data-label="Priorytet">{announcement.priority}</td>
      <td data-label="Okres">{formatDate(announcement.startsAt)} – {announcement.endsAt ? formatDate(announcement.endsAt) : "do wycofania"}</td>
      <td data-label="Źródło">{announcement.source}</td>
      <td data-label="Stan">{statusLabels[announcement.status]}</td>
      {withActions && <td data-label="Działania">
        <button type="button" className="admin-button admin-button--ghost admin-button--small" disabled={busy}
          onClick={() => void run(() => send("/announcements/" + encodeURIComponent(announcement.id), { method: "DELETE" }),
            "Komunikat został wycofany.")}>Wycofaj</button>
      </td>}
    </tr>
  ));

  return (
    <WorkspaceLayout title="Administracja" login={session?.login}
      navigation={{ ownPlan: canOpenLecturerPlan(session) }}>
      <main className="admin-console__main remote-announcements">
        <h1 className="admin-workspace-title">Zdalne komunikaty</h1>
        {error && <p role="alert" className="admin-inline-message admin-inline-message--danger">{error}</p>}
        {notice && <p role="status" className="admin-inline-message">{notice}</p>}
        {!snapshot && !error && <p role="status">Ładowanie komunikatów…</p>}
        {snapshot && <>
          <AdminPanelSection title="Nowy komunikat">
            <form className="remote-announcements__form" onSubmit={(event) => void submitAnnouncement(event)}>
              <label className="admin-form-field remote-announcements__wide">
                <span className="admin-form-field__label">Napis</span>
                <input className="admin-form-field__input" required maxLength={120} value={form.title}
                  onChange={(event) => setForm({ ...form, title: event.target.value })} />
              </label>
              <label className="admin-form-field remote-announcements__wide">
                <span className="admin-form-field__label">Treść</span>
                <textarea className="admin-form-field__input" rows={3} maxLength={2000} value={form.body}
                  onChange={(event) => setForm({ ...form, body: event.target.value })} />
              </label>
              <label className="admin-form-field">
                <span className="admin-form-field__label">Kolor</span>
                <span className="remote-announcements__color">
                  <input type="color" aria-label="Własny kolor" value={form.color}
                    onChange={(event) => setForm({ ...form, color: event.target.value })} />
                  <select className="admin-form-field__input" value={colors.some(([value]) => value === form.color) ? form.color : ""}
                    onChange={(event) => event.target.value && setForm({ ...form, color: event.target.value })}>
                    {!colors.some(([value]) => value === form.color) && <option value="">Własny ({form.color})</option>}
                    {colors.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </span>
              </label>
              <label className="admin-form-field">
                <span className="admin-form-field__label">Priorytet</span>
                <select className="admin-form-field__input" value={form.priority}
                  onChange={(event) => setForm({ ...form, priority: Number(event.target.value) })}>
                  {Array.from({ length: 10 }, (_, index) => index + 1).map((value) => (
                    <option key={value} value={value}>{value}{value === 10 ? " (także na czarnym ekranie)" : ""}</option>
                  ))}
                </select>
              </label>
              <label className="admin-form-field">
                <span className="admin-form-field__label">Zasięg</span>
                <select className="admin-form-field__input" value={form.scope}
                  onChange={(event) => setForm({ ...form, scope: event.target.value as Scope, targets: [] })}>
                  {(Object.keys(scopeLabels) as Scope[]).map((scope) => <option key={scope} value={scope}>{scopeLabels[scope]}</option>)}
                </select>
              </label>
              {form.scope !== "university" && (
                <div className="admin-form-field remote-announcements__wide">
                  <label className="admin-form-field__label" htmlFor={targetListId + "-input"}>{scopeLabels[form.scope]}</label>
                  <span className="remote-announcements__target-input">
                    <input id={targetListId + "-input"} className="admin-form-field__input" list={targetListId}
                      value={targetInput} placeholder={form.scope === "faculty" ? "np. WI" : form.scope === "building" ? "np. WI WI1" : "np. WI WI1- 308"}
                      onChange={(event) => setTargetInput(event.target.value)}
                      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addTarget(); } }} />
                    <button type="button" className="admin-button admin-button--secondary" onClick={addTarget}>Dodaj</button>
                  </span>
                  <datalist id={targetListId}>{targetOptions.map((option) => <option key={option} value={option} />)}</datalist>
                  {form.targets.length > 0 && <ul className="remote-announcements__chips" aria-label="Wybrane cele">
                    {form.targets.map((target) => <li key={target}>{target}
                      <button type="button" aria-label={"Usuń " + target}
                        onClick={() => setForm({ ...form, targets: form.targets.filter((item) => item !== target) })}>×</button>
                    </li>)}
                  </ul>}
                </div>
              )}
              <label className="admin-form-field">
                <span className="admin-form-field__label">Początek (opcjonalnie)</span>
                <input type="datetime-local" className="admin-form-field__input" value={form.startsAt}
                  onChange={(event) => setForm({ ...form, startsAt: event.target.value })} />
              </label>
              <label className="admin-form-field">
                <span className="admin-form-field__label">Koniec (opcjonalnie)</span>
                <input type="datetime-local" className="admin-form-field__input" value={form.endsAt}
                  onChange={(event) => setForm({ ...form, endsAt: event.target.value })} />
              </label>
              <div className="remote-announcements__preview remote-announcements__wide" style={{ background: form.color, color: announcementTextColor(form.color) }}
                aria-label="Podgląd komunikatu">
                <strong>{form.title || "Napis komunikatu"}</strong>
                {form.body && <span>{form.body}</span>}
              </div>
              <button type="submit" className="admin-button admin-button--primary"
                disabled={busy || !form.title.trim() || (form.scope !== "university" && !form.targets.length)}>
                Wyślij komunikat
              </button>
            </form>
          </AdminPanelSection>

          <AdminPanelSection title="Aktywne i zaplanowane">
            {current.length ? (
              <AdminPanelTable caption="Aktywne i zaplanowane komunikaty" className="admin-table--compact"
                columns={["Komunikat", "Zasięg", "Priorytet", "Okres", "Źródło", "Stan", "Działania"]}>
                {announcementRows(current, true)}
              </AdminPanelTable>
            ) : <p className="remote-announcements__empty">Brak aktywnych komunikatów.</p>}
          </AdminPanelSection>

          <AdminPanelSection title="Dostęp do API">
            <p>API przyjmuje zapytania tylko z adresów z tej listy. Twój obecny adres to <strong>{snapshot.clientIp}</strong>.</p>
            {snapshot.sources.length ? (
              <AdminPanelTable caption="Adresy z dostępem do API komunikatów" className="admin-table--compact"
                columns={["Nazwa", "Adres lub zakres", "Ostatnie użycie", "Działania"]}>
                {snapshot.sources.map((item) => (
                  <tr key={item.id}>
                    <td data-label="Nazwa"><strong>{item.name}</strong></td>
                    <td data-label="Adres lub zakres"><code>{item.address}</code></td>
                    <td data-label="Ostatnie użycie">{formatDate(item.lastUsedAt)}</td>
                    <td data-label="Działania">
                      <button type="button" className="admin-button admin-button--ghost admin-button--small" disabled={busy}
                        onClick={() => void run(() => send("/sources/" + item.id, { method: "DELETE" }), "Adres został usunięty.")}>
                        Usuń
                      </button>
                    </td>
                  </tr>
                ))}
              </AdminPanelTable>
            ) : <p className="remote-announcements__empty">Żaden adres nie ma jeszcze dostępu.</p>}
            <form className="remote-announcements__source-form" onSubmit={(event) => void submitSource(event)}>
              <label className="admin-form-field">
                <span className="admin-form-field__label">Nazwa systemu</span>
                <input className="admin-form-field__input" required maxLength={80} value={source.name}
                  onChange={(event) => setSource({ ...source, name: event.target.value })} />
              </label>
              <label className="admin-form-field">
                <span className="admin-form-field__label">Adres IP lub zakres CIDR</span>
                <input className="admin-form-field__input" required maxLength={64} value={source.address}
                  placeholder="np. 10.0.0.5 lub 10.0.0.0/24"
                  onChange={(event) => setSource({ ...source, address: event.target.value })} />
              </label>
              <button type="submit" className="admin-button admin-button--primary" disabled={busy}>Dodaj adres</button>
            </form>
          </AdminPanelSection>

          <AdminPanelSection title="Wydziały, budynki i sale z planu"
            actions={<button type="button" className="admin-button admin-button--secondary admin-button--small"
              disabled={busy || snapshot.plan.refreshing}
              onClick={() => void run(() => send("/plan/refresh", { method: "POST" }), "Odświeżanie sal z planu rozpoczęte.")}>
              {snapshot.plan.refreshing ? "Odświeżanie…" : "Odśwież"}
            </button>}>
            <p>
              {snapshot.plan.rooms
                ? <>Plan zawiera <strong>{snapshot.plan.rooms}</strong> sal w <strong>{snapshot.plan.faculties.length}</strong> jednostkach.
                  Ostatnie odczytanie: {formatDate(snapshot.plan.refreshedAt)}.</>
                : "Sale nie zostały jeszcze odczytane z planu."} Lista odświeża się raz na dobę.
            </p>
            <div className="remote-announcements__plan">
              {snapshot.plan.faculties.map((faculty) => (
                <details key={faculty.code}>
                  <summary><strong>{faculty.code}</strong> · {faculty.buildings.length} bud. ·{" "}
                    {faculty.buildings.reduce((total, building) => total + building.rooms.length, 0)} sal</summary>
                  <ul>
                    {faculty.buildings.map((building) => (
                      <li key={building.code}><strong>{building.code}</strong>: {building.rooms.length} sal</li>
                    ))}
                  </ul>
                </details>
              ))}
            </div>
          </AdminPanelSection>

          <AdminPanelSection title="REST API">
            <div className="remote-announcements__docs">
              <p>Systemy z dozwolonych adresów wysyłają komunikaty na tablety bez logowania.</p>
              <AdminPanelTable caption="Metody API komunikatów" className="admin-table--compact" columns={["Metoda", "Działanie"]}>
                <tr><td data-label="Metoda"><code>POST /api/announcements</code></td><td data-label="Działanie">Wysyła komunikat, zwraca jego <code>id</code></td></tr>
                <tr><td data-label="Metoda"><code>GET /api/announcements</code></td><td data-label="Działanie">Aktywne i zaplanowane komunikaty</td></tr>
                <tr><td data-label="Metoda"><code>DELETE /api/announcements/:id</code></td><td data-label="Działanie">Wycofuje komunikat</td></tr>
                <tr><td data-label="Metoda"><code>GET /api/announcements/targets</code></td><td data-label="Działanie">Wydziały, budynki i sale z planu</td></tr>
              </AdminPanelTable>
              <AdminPanelTable caption="Parametry komunikatu" className="admin-table--compact" columns={["Parametr", "Opis"]}>
                <tr><td data-label="Parametr"><code>title</code></td><td data-label="Opis">Napis, do 120 znaków, wymagany</td></tr>
                <tr><td data-label="Parametr"><code>body</code></td><td data-label="Opis">Treść, do 2000 znaków</td></tr>
                <tr><td data-label="Parametr"><code>color</code></td><td data-label="Opis"><code>#rrggbb</code> albo red, orange, yellow, green, blue, purple, gray, black; domyślnie blue</td></tr>
                <tr><td data-label="Parametr"><code>priority</code></td><td data-label="Opis">1–10, domyślnie 5. Wyższy wygrywa; 10 pokazuje się też na czarnym ekranie</td></tr>
                <tr><td data-label="Parametr"><code>scope</code></td><td data-label="Opis"><code>university</code>, <code>faculty</code>, <code>building</code> albo <code>room</code></td></tr>
                <tr><td data-label="Parametr"><code>targets</code></td><td data-label="Opis">Lista lub tekst rozdzielony przecinkami, np. <code>WI</code>, <code>WI WI1</code>, <code>WI WI1- 308</code>. Pusta dla całej uczelni</td></tr>
                <tr><td data-label="Parametr"><code>startsAt</code>, <code>endsAt</code></td><td data-label="Opis">Opcjonalne daty ISO 8601 z ofsetem. Bez <code>endsAt</code> komunikat trwa do wycofania</td></tr>
              </AdminPanelTable>
              <pre className="remote-announcements__example"><code>{`curl -X POST ${origin}/api/announcements \\
  -H "Content-Type: application/json" \\
  -d '{"title":"Ewakuacja","body":"Opuść budynek najbliższym wyjściem.","color":"red","priority":10,"scope":"building","targets":["WI WI1"]}'`}</code></pre>
            </div>
          </AdminPanelSection>

          {history.length > 0 && <AdminPanelSection title="Historia">
            <AdminPanelTable caption="Zakończone i wycofane komunikaty" className="admin-table--compact"
              columns={["Komunikat", "Zasięg", "Priorytet", "Okres", "Źródło", "Stan"]}>
              {announcementRows(history, false)}
            </AdminPanelTable>
          </AdminPanelSection>}
        </>}
      </main>
    </WorkspaceLayout>
  );
}
