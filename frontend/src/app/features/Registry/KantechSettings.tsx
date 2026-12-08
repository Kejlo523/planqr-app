import { useEffect, useState, type FormEvent } from "react";
import AdminPanelSection from "./adminPanel/AdminPanelSection";
import { KantechNavigation } from "./KantechNavigation";

const api = "/api/kantech/settings";

interface Snapshot {
  attendanceCutoffMinutes: number;
  attendanceCutoffOptions: number[];
  attendanceOpenMinutes: number;
  attendanceOpenOptions: number[];
  devTools: boolean;
}

export default function KantechSettings() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [minutes, setMinutes] = useState<number>();
  const [openMinutes, setOpenMinutes] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void fetch(api, { cache: "no-store", credentials: "include", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data: Snapshot = await response.json();
        setSnapshot(data);
        setMinutes(data.attendanceCutoffMinutes);
        setOpenMinutes(data.attendanceOpenMinutes);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Nie udało się pobrać ustawień Kantecha.");
      });
    return () => controller.abort();
  }, []);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!snapshot || minutes === undefined || openMinutes === undefined || saving ||
      (minutes === snapshot.attendanceCutoffMinutes && openMinutes === snapshot.attendanceOpenMinutes)) return;
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const response = await fetch(api, {
        method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attendanceCutoffMinutes: minutes, attendanceOpenMinutes: openMinutes }),
      });
      if (!response.ok) throw new Error();
      const result: Pick<Snapshot, "attendanceCutoffMinutes" | "attendanceOpenMinutes"> = await response.json();
      setSnapshot({ ...snapshot, ...result });
      setMinutes(result.attendanceCutoffMinutes);
      setOpenMinutes(result.attendanceOpenMinutes);
      setSaved(true);
    } catch {
      setError("Nie udało się zapisać ustawień Kantecha.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="kantech-monitor">
      <div className="kantech-monitor__body">
        <KantechNavigation view="settings" devTools={snapshot?.devTools ?? false} />
        <header className="kantech-monitor__heading"><h1>Ustawienia Kantecha</h1></header>
        <AdminPanelSection title="Zapis obecności">
          <div className="kantech-settings__body">
            {error && <p role="alert" className="admin-inline-message admin-inline-message--danger">{error}</p>}
            {!snapshot && !error && <p role="status">Ładowanie ustawień…</p>}
            {snapshot && <>
              <p>Listę można otworzyć najwcześniej <strong>{snapshot.attendanceOpenMinutes} minut</strong> przed rozpoczęciem zajęć.</p>
              <p>Zapis obecności kończy się <strong>{snapshot.attendanceCutoffMinutes} minut</strong> przed końcem zajęć.</p>
              <form className="kantech-settings__form" onSubmit={(event) => void save(event)}>
                <label className="admin-form-field">
                  <span className="admin-form-field__label">Czas wcześniejszego otwarcia</span>
                  <select className="admin-form-field__input" value={openMinutes} disabled={saving}
                    onChange={(event) => { setOpenMinutes(Number(event.target.value)); setSaved(false); }}>
                    {snapshot.attendanceOpenOptions.map((value) => (
                      <option key={value} value={value}>{value} minut</option>
                    ))}
                  </select>
                </label>
                <label className="admin-form-field">
                  <span className="admin-form-field__label">Czas przed końcem zajęć</span>
                  <select className="admin-form-field__input" value={minutes} disabled={saving}
                    onChange={(event) => { setMinutes(Number(event.target.value)); setSaved(false); }}>
                    {snapshot.attendanceCutoffOptions.map((value) => (
                      <option key={value} value={value}>{value} minut</option>
                    ))}
                  </select>
                </label>
                <button type="submit" className="admin-button admin-button--primary"
                  disabled={saving || (minutes === snapshot.attendanceCutoffMinutes && openMinutes === snapshot.attendanceOpenMinutes)}>
                  {saving ? "Zapisywanie…" : "Zapisz ustawienie"}
                </button>
              </form>
              <p className="kantech-settings__note">
                Zmiana dotyczy nowych list. Przy krótszych zajęciach limit może wypaść przed ich rozpoczęciem.
              </p>
              {saved && <p role="status" className="kantech-settings__saved">Zapisano ustawienie.</p>}
            </>}
          </div>
        </AdminPanelSection>
      </div>
    </main>
  );
}
