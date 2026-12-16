import { useEffect, useState, type FormEvent } from "react";
import { KantechNavigation } from "./KantechNavigation";
import { kantechTime as time } from "./kantechPresentation";
import {
  createReaderDisplay, deleteReaderDisplay, listDisplayReaders, listReaderDisplays, readReaderDisplayFeed,
  rotateReaderDisplayToken, updateReaderDisplay,
  type DisplayReader, type ReaderDisplay, type ReaderDisplayMessage,
} from "../../services/readerDisplayService";
import "./KantechReaders.css";
import "./KantechDisplays.css";

type Draft = { id?: number; name: string; readerIds: string[] };
type IssuedToken = { displayName: string; token: string };

const MESSAGE_VISIBLE_MS = 8_000;
const readerName = (reader: Pick<DisplayReader, "id" | "label">) =>
  reader.label && reader.label !== reader.id ? `${reader.id} · ${reader.label}` : reader.id;

export default function KantechDisplays() {
  const [displays, setDisplays] = useState<ReaderDisplay[]>();
  const [readers, setReaders] = useState<DisplayReader[]>([]);
  const [devTools, setDevTools] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [issued, setIssued] = useState<IssuedToken>();
  const [previewId, setPreviewId] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const [displayList, readerList] = await Promise.all([
          listReaderDisplays(controller.signal),
          listDisplayReaders(controller.signal) as Promise<{ readers: DisplayReader[]; devTools?: boolean }>,
        ]);
        if (controller.signal.aborted) return;
        setDisplays(displayList.displays);
        setReaders(readerList.readers);
        setDevTools(Boolean(readerList.devTools));
        setLoadError("");
      } catch {
        if (!controller.signal.aborted) setLoadError("Nie udało się odświeżyć listy wyświetlaczy.");
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 10_000);
      }
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [reload]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      setReload((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Nie udało się wykonać operacji.");
    } finally {
      setBusy(false);
    }
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    const input = { name: draft.name.trim(), readerIds: draft.readerIds };
    void run(async () => {
      if (draft.id) {
        await updateReaderDisplay(draft.id, input);
      } else {
        const { display, token } = await createReaderDisplay(input);
        setIssued({ displayName: display.name, token });
      }
      setDraft(undefined);
    });
  };

  const toggleReader = (id: string) => draft && setDraft({
    ...draft,
    readerIds: draft.readerIds.includes(id) ? draft.readerIds.filter((value) => value !== id) : [...draft.readerIds, id],
  });
  const ungrouped = draft?.readerIds.filter((id) => readers.find((reader) => reader.id === id)?.groupId == null) ?? [];

  return (
    <main className="kantech-monitor">
      <div className="kantech-monitor__body kantech-readers-view">
        <KantechNavigation view="displays" devTools={devTools} />
        <header className="kantech-monitor__heading"><h1>Wyświetlacze przy czytnikach</h1></header>
        <section className="kantech-readers-panel" aria-labelledby="kantech-display-heading">
          <div className="kantech-readers-panel__heading">
            <h2 id="kantech-display-heading">Wyświetlacze</h2>
            {!draft && <button type="button" className="admin-button admin-button--primary admin-button--small"
              disabled={!displays || busy} onClick={() => { setError(""); setDraft({ name: "", readerIds: [] }); }}>
              Dodaj wyświetlacz</button>}
          </div>
          <p className="kantech-readers__details kantech-rcp-help">
            Wyświetlacz pokazuje komunikat po odbiciu karty na przypisanych czytnikach, np. „Cześć, Jan | masz zajęcia
            w WI1 215”. Urządzenie pobiera komunikaty z <span className="kantech-monitor__mono">/api/reader-displays/feed</span> z
            nagłówkiem <span className="kantech-monitor__mono">Authorization: Bearer &lt;token&gt;</span>.
          </p>
          {error && <p role="alert" className="kantech-monitor__error">{error}</p>}
          {loadError && <p role="alert" className="kantech-monitor__error">{loadError}</p>}
          {issued && (
            <div className="kantech-display-token" role="status">
              <strong>Token wyświetlacza „{issued.displayName}”</strong>
              <p className="kantech-readers__details">Skopiuj go teraz. Później nie będzie można go odczytać, tylko wygenerować nowy.</p>
              <code className="kantech-monitor__mono">{issued.token}</code>
              <div className="kantech-readers__actions">
                <button type="button" className="admin-button admin-button--secondary admin-button--small"
                  onClick={() => void navigator.clipboard?.writeText(issued.token)}>Kopiuj token</button>
                <button type="button" className="admin-button admin-button--ghost admin-button--small"
                  onClick={() => setIssued(undefined)}>Gotowe</button>
              </div>
            </div>
          )}
          {draft && (
            <form className="kantech-rcp-form" onSubmit={save}>
              <h3>{draft.id ? "Edytuj wyświetlacz" : "Nowy wyświetlacz"}</h3>
              <label className="kantech-rcp-field">
                Nazwa
                <input required maxLength={128} value={draft.name} placeholder="np. WI1 215 wejście"
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
              </label>
              <fieldset className="kantech-rcp-device">
                <legend>Czytniki</legend>
                {!readers.length && <p className="kantech-readers__details">Brak czytników w konfiguracji Kantecha.</p>}
                {readers.map((reader) => (
                  <label className="kantech-display-reader" key={reader.id}>
                    <input type="checkbox" checked={draft.readerIds.includes(reader.id)} onChange={() => toggleReader(reader.id)} />
                    <span>{readerName(reader)}</span>
                    {reader.groupId == null && <span className="kantech-readers__details">bez grupy RCP</span>}
                  </label>
                ))}
              </fieldset>
              {ungrouped.length > 0 && <p className="kantech-display-warning">
                Czytnik bez grupy RCP nie zapisuje odbić do list obecności, więc wyświetlacz nie dostanie z niego komunikatów:
                {" "}{ungrouped.join(", ")}.
              </p>}
              <div className="kantech-readers__actions">
                <button className="admin-button admin-button--primary" type="submit"
                  disabled={busy || !draft.name.trim() || !draft.readerIds.length}>Zapisz wyświetlacz</button>
                <button className="admin-button admin-button--ghost" type="button" disabled={busy}
                  onClick={() => { setDraft(undefined); setError(""); }}>Anuluj</button>
              </div>
            </form>
          )}
          {!displays && !loadError && <p role="status" className="kantech-reader-list__empty">Ładowanie wyświetlaczy…</p>}
          {displays && !displays.length && !draft && <p className="kantech-reader-list__empty">Brak wyświetlaczy.</p>}
          {!!displays?.length && <ul className="kantech-reader-list">
            {displays.map((display) => (
              <li className="kantech-reader-row" key={display.id}>
                <div className="kantech-reader-row__header">
                  <span className="kantech-display-title">
                    <strong>{display.name}</strong>
                    <span className="kantech-rcp-summary__state" data-state={display.online ? "connected" : undefined}>
                      {display.online ? "Połączony" : display.lastSeenAt
                        ? `Ostatnio ${time.format(new Date(display.lastSeenAt))}` : "Jeszcze się nie połączył"}
                    </span>
                  </span>
                  <div className="kantech-readers__actions">
                    <button className="admin-button admin-button--secondary admin-button--small" type="button"
                      aria-pressed={previewId === display.id}
                      onClick={() => setPreviewId(previewId === display.id ? undefined : display.id)}>
                      {previewId === display.id ? "Ukryj podgląd" : "Podgląd"}</button>
                    <button className="admin-button admin-button--secondary admin-button--small" type="button" disabled={busy}
                      onClick={() => { setError(""); setDraft({ id: display.id, name: display.name, readerIds: display.readers.map(({ id }) => id) }); }}>
                      Edytuj</button>
                    <button className="admin-button admin-button--ghost admin-button--small" type="button" disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Wygenerować nowy token dla „${display.name}”? Stary przestanie działać.`)) {
                          void run(async () => {
                            const { token } = await rotateReaderDisplayToken(display.id);
                            setIssued({ displayName: display.name, token });
                          });
                        }
                      }}>Nowy token</button>
                    <button className="admin-button admin-button--ghost admin-button--small" type="button" disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Usunąć wyświetlacz „${display.name}”?`)) {
                          void run(async () => {
                            await deleteReaderDisplay(display.id);
                            if (previewId === display.id) setPreviewId(undefined);
                          });
                        }
                      }}>Usuń</button>
                  </div>
                </div>
                <p className="kantech-readers__details">
                  Czytniki: {display.readers.map(readerName).join(", ") || "brak"}
                </p>
                {previewId === display.id && <DisplayPreview displayId={display.id} />}
              </li>
            ))}
          </ul>}
        </section>
      </div>
    </main>
  );
}

function DisplayPreview({ displayId }: { displayId: number }) {
  const [messages, setMessages] = useState<ReaderDisplayMessage[]>([]);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const feed = await readReaderDisplayFeed(displayId, controller.signal);
        if (controller.signal.aborted) return;
        setMessages(feed.messages);
        setWarning(feed.warning ?? null);
        setNow(Date.parse(feed.serverTime));
        setError(false);
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 1_000);
      }
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [displayId]);

  const latest = messages[0];
  const visible = latest && now - Date.parse(latest.occurredAt) < MESSAGE_VISIBLE_MS ? latest : undefined;
  return (
    <div className="kantech-display-preview">
      <div className="kantech-display-screen" data-tone={visible?.tone ?? (warning ? "warning" : undefined)} aria-live="polite">
        {visible ? <>
          <span className="kantech-display-screen__greeting">{visible.greeting}</span>
          <span className="kantech-display-screen__text">{visible.text}</span>
        </> : warning
          ? <span className="kantech-display-screen__text">{warning}</span>
          : <span className="kantech-display-screen__idle">Odbij kartę</span>}
      </div>
      {error && <p role="alert" className="kantech-monitor__error">Nie udało się pobrać komunikatów.</p>}
      {messages.length > 0 && <ol className="kantech-display-history" aria-label="Ostatnie komunikaty">
        {messages.slice(0, 5).map((message) => (
          <li key={message.id}>
            <span className="kantech-monitor__mono">{time.format(new Date(message.occurredAt))}</span>
            {" "}{message.greeting} | {message.text}
            <span className="kantech-readers__details"> · czytnik {message.readerId}</span>
          </li>
        ))}
      </ol>}
    </div>
  );
}
