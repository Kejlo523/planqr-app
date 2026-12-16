import { useEffect, useRef, useState, type FormEvent } from "react";
import { FaDownload, FaPlus, FaSyncAlt, FaTimes, FaTrash } from "react-icons/fa";
import "../Registry/AdminRegistry.css";
import { attendanceStatusLabel, type AttendanceDraft } from "./attendanceDrafts";
import { downloadAttendanceXlsx } from "./attendanceExport";
import AttendanceChoices from "./AttendanceChoices";
import { fetchAttendanceOpeningOptions, type AttendanceOpeningOptions } from "../../services/attendanceService";
import "./LessonAttendancePanel.css";

interface LessonAttendancePanelProps {
  lessonId?: string | number | null;
  lessonTitle?: string;
  draft?: AttendanceDraft | null;
  layout?: "panel" | "page";
  isLoading?: boolean;
  error?: string | null;
  readOnly?: boolean;
  openingWindow?: { from: string; to: string } | null;
  onOpenList?: (readerGroupId: number | null) => void;
  onCheckScan?: () => void;
  onCloseList?: () => void;
  onRefresh?: () => void;
  onAddRow?: (albumNumber: string, enteredAt: string | null) => Promise<boolean>;
  onRemoveRow?: (rowId: string, userId?: number) => void;
  onClosePanel?: () => void;
}

const timeFormat = new Intl.DateTimeFormat("pl-PL", {
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const activityFormat = new Intl.DateTimeFormat("pl-PL", {
  hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit",
});
const secondsFormat = new Intl.DateTimeFormat("pl-PL", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
/** The backend accepts a reopening one minute after the lecturer closed the list. */
const REOPEN_DELAY_MS = 60_000;

export default function LessonAttendancePanel({
  lessonId,
  lessonTitle,
  draft,
  layout = "panel",
  isLoading = false,
  error = null,
  readOnly = false,
  openingWindow,
  onOpenList,
  onCheckScan,
  onCloseList,
  onRefresh,
  onAddRow,
  onRemoveRow,
  onClosePanel,
}: LessonAttendancePanelProps) {
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [addError, setAddError] = useState(false);
  const [albumInput, setAlbumInput] = useState("");
  const [timeInput, setTimeInput] = useState("");
  const [openingOptions, setOpeningOptions] = useState<AttendanceOpeningOptions | null>(null);
  const [openingOptionsError, setOpeningOptionsError] = useState(false);
  const [selectingGroup, setSelectingGroup] = useState(false);
  const [selectedGroup, setSelectedGroup] = useState("");
  const addButton = useRef<HTMLButtonElement>(null);
  const albumField = useRef<HTMLInputElement>(null);
  const readerGroupField = useRef<HTMLSelectElement>(null);
  const canPrepareOpening = !readOnly && Boolean(lessonId && openingWindow && onOpenList)
    && (draft?.status === "idle" || draft?.status === "closed");

  useEffect(() => {
    setAdding(false);
    setAddError(false);
    setAlbumInput("");
    setTimeInput("");
    setSelectingGroup(false);
  }, [lessonId, draft?.sessionId, draft?.status]);

  useEffect(() => {
    if (adding) albumField.current?.focus();
  }, [adding]);

  useEffect(() => {
    if (!lessonId || !onRefresh || isLoading || !draft?.status) return;
    const timer = window.setTimeout(onRefresh, 3000);
    return () => window.clearTimeout(timer);
  }, [lessonId, draft?.status, isLoading, onRefresh]);

  useEffect(() => {
    if (!canPrepareOpening) return;
    const controller = new AbortController();
    setOpeningOptions(null);
    setOpeningOptionsError(false);
    void fetchAttendanceOpeningOptions(controller.signal).then((options) => {
      if (!controller.signal.aborted) setOpeningOptions(options);
    }).catch(() => {
      if (!controller.signal.aborted) setOpeningOptionsError(true);
    });
    return () => controller.abort();
  }, [canPrepareOpening, lessonId]);

  useEffect(() => {
    if (selectingGroup) readerGroupField.current?.focus();
  }, [selectingGroup]);

  const reopenAt = draft?.status === "closed" && draft.closedAt
    ? Date.parse(draft.closedAt) + REOPEN_DELAY_MS : NaN;
  const [, setReopenTick] = useState(0);
  useEffect(() => {
    const wait = reopenAt - Date.now();
    if (!(wait > 0)) return;
    const timer = window.setTimeout(() => setReopenTick((tick) => tick + 1), wait + 50);
    return () => window.clearTimeout(timer);
  }, [reopenAt]);

  if (!lessonId || !draft) {
    return (
      <section className={`lesson-attendance lesson-attendance--${layout}`}>
        <div className="lesson-attendance__body"><p className="lesson-attendance__empty">Wybierz zajęcia, aby zobaczyć listę obecności.</p></div>
        {!readOnly && <AttendanceChoices />}
      </section>
    );
  }

  const hasSession = Boolean(draft.sessionId);
  const hasList = hasSession || draft.simulated;
  const canEdit = hasSession && !readOnly && draft.status === "open";
  const canAdd = Boolean(canEdit && onAddRow);
  const canClose = canEdit && Boolean(onCloseList);
  const canCheckScan = draft.status === "idle" && Boolean(onCheckScan);
  const earliest = openingOptions && openingWindow
    ? Date.parse(openingWindow.from) - openingOptions.attendanceOpenMinutes * 60_000 : NaN;
  const deadline = openingOptions && openingWindow
    ? Date.parse(openingWindow.to) - openingOptions.attendanceCutoffMinutes * 60_000 : NaN;
  const now = Date.now();
  const coolingDown = hasSession && now < reopenAt;
  const canOpen = canPrepareOpening && Boolean(draft.loadedAt) && earliest <= now && now < deadline && !coolingDown;
  const showCooldown = coolingDown && canPrepareOpening && Boolean(draft.loadedAt) && now < deadline;
  const showGroupPicker = canOpen && selectingGroup && Boolean(openingOptions?.readerGroups.length);
  const pickedGroupOffline = showGroupPicker && Boolean(openingOptions?.readerGroups.find(({ id }) => String(id) === selectedGroup)?.readersOffline);
  const readersOffline = (canEdit && draft.readersOffline) || pickedGroupOffline;
  let statusLabel = attendanceStatusLabel[draft.status];
  if (draft.status === "idle" && canPrepareOpening && openingOptions) {
    if (now >= deadline) statusLabel = "Zapis zakończony";
    else if (now < earliest) statusLabel = `Otwarcie od ${activityFormat.format(new Date(earliest))}`;
  }
  const startOpening = () => {
    if (!canOpen || !onOpenList || !openingOptions) return;
    const { readerGroups } = openingOptions;
    if (hasSession || !readerGroups.length) onOpenList(null);
    else {
      setSelectedGroup(readerGroups.length === 1 ? String(readerGroups[0].id) : "");
      setSelectingGroup(true);
    }
  };
  const lessonSummary = layout === "page" ? [draft.title, draft.room, draft.group && `Grupa ${draft.group}`].filter(Boolean).join(" · ") : "";
  const closeForm = () => {
    setAdding(false);
    setAddError(false);
    setAlbumInput("");
    window.requestAnimationFrame(() => addButton.current?.focus({ preventScroll: true }));
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const album = albumInput.trim();
    if (!canAdd || !onAddRow || !album || isLoading || saving) return;
    setSaving(true);
    setAddError(false);
    try {
      if (await onAddRow(album, timeInput || null)) closeForm();
      else setAddError(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={`lesson-attendance lesson-attendance--${layout}`}>
      <header className="lesson-attendance__header">
        <div className="lesson-attendance__heading">
          <h2>Lista obecności</h2>
          {lessonTitle && <p className="lesson-attendance__lesson">{lessonTitle}</p>}
          <div className="lesson-attendance__summary">
            <span className="lesson-attendance__status" data-status={draft.status}>{statusLabel}</span>
            {draft.simulated && <span className="lesson-attendance__status">Symulacja Kantecha</span>}
            {hasList && <span>Wpisy · {draft.rows.length}</span>}
          </div>
        </div>
        <div className="lesson-attendance__header-actions">
          {onRefresh && <button type="button" className="admin-icon-button" onClick={onRefresh}
            disabled={isLoading} aria-label="Odśwież listę obecności" title="Odśwież">
            <FaSyncAlt aria-hidden="true" />
          </button>}
          {onClosePanel && <button type="button" className="admin-icon-button" data-panel-close onClick={onClosePanel}
            aria-label="Zamknij panel obecności" title="Zamknij">
            <FaTimes aria-hidden="true" />
          </button>}
        </div>
      </header>

      <div className="lesson-attendance__body" aria-busy={isLoading && !draft.loadedAt}>
        {!readOnly && <AttendanceChoices />}
        {lessonSummary && <p className="lesson-attendance__context">{lessonSummary}</p>}
        {readersOffline && <p className="lesson-attendance__warning" role="status">
          Czytniki kart w tej sali nie łączą się z systemem obecności. Odbicia z krótkiej przerwy dopiszą się po jej końcu, przy dłuższej dodaj obecnych ręcznie.
        </p>}
        {canEdit && draft.readerGroup && <p className="lesson-attendance__context">Listę możesz też zamknąć kartą na wyjściu z grupy.</p>}
        {canEdit && !draft.readerGroup && draft.exitReaderId && (
          <p className="lesson-attendance__context">{draft.doorId === draft.exitReaderId
            ? `Czytnik ${draft.doorId} · zamknięcie po minucie od otwarcia.`
            : `Czytniki ${draft.doorId} → ${draft.exitReaderId}`}</p>
        )}
        {canAdd && (
          <div className="lesson-attendance__add">
            <button ref={addButton} type="button" className="admin-button admin-button--secondary admin-button--small"
              aria-expanded={adding} hidden={adding} onClick={() => {
                setTimeInput(timeFormat.format(new Date()));
                setAdding(true);
              }}>
              <FaPlus aria-hidden="true" /> Dodaj osobę
            </button>
            {adding && (
              <form className="lesson-attendance__composer" onSubmit={(event) => void submit(event)}>
                <div className="lesson-attendance__fields">
                  <label>Numer albumu lub karta
                    <input ref={albumField} type="text" value={albumInput} autoComplete="off" required maxLength={100}
                      onChange={(event) => setAlbumInput(event.target.value)} disabled={saving} />
                  </label>
                  <label>Godzina
                    <input type="time" value={timeInput} onChange={(event) => setTimeInput(event.target.value)} disabled={saving} />
                  </label>
                </div>
                <div className="lesson-attendance__composer-actions">
                  <button type="button" className="admin-button admin-button--ghost admin-button--small" disabled={saving}
                    onClick={closeForm}>Anuluj</button>
                  <button type="submit" className="admin-button admin-button--primary admin-button--small"
                    disabled={isLoading || saving || !albumInput.trim()}>{saving ? "Dodawanie…" : "Dodaj do listy"}</button>
                </div>
                {addError && <p className="lesson-attendance__feedback" role="alert">
                  Nie udało się dodać osoby. Sprawdź dane i spróbuj ponownie.
                </p>}
              </form>
            )}
          </div>
        )}

        {showGroupPicker && (
          <form className="lesson-attendance__composer lesson-attendance__open-form" onSubmit={(event) => {
            event.preventDefault();
            if (!isLoading && selectedGroup) onOpenList?.(selectedGroup === "none" ? null : Number(selectedGroup));
          }}>
            <div className="lesson-attendance__fields lesson-attendance__fields--single">
              <label>Grupa RCP
                <select ref={readerGroupField} required value={selectedGroup} disabled={isLoading}
                  onChange={(event) => setSelectedGroup(event.target.value)}>
                  <option value="" disabled>Wybierz grupę</option>
                  {openingOptions?.readerGroups.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                  <option value="none">Bez czytników</option>
                </select>
              </label>
            </div>
            <div className="lesson-attendance__composer-actions">
              <button type="button" className="admin-button admin-button--ghost admin-button--small"
                disabled={isLoading} onClick={() => setSelectingGroup(false)}>Anuluj</button>
              <button type="submit" className="admin-button admin-button--primary admin-button--small"
                disabled={isLoading || !selectedGroup}>Otwórz listę</button>
            </div>
          </form>
        )}
        {canPrepareOpening && openingOptionsError && <p className="lesson-attendance__feedback" role="alert">
          Nie udało się sprawdzić, czy można otworzyć listę. Otwórz panel ponownie.
        </p>}
        {error && !addError && <p className="lesson-attendance__feedback" role="alert">{error}</p>}
        {isLoading && !draft.loadedAt ? (
          <p className="lesson-attendance__empty" role="status">Wczytywanie listy obecności…</p>
        ) : draft.rows.length === 0 ? (
          <p className="lesson-attendance__empty">
            {hasList ? "Brak wpisów." : "Dla tych zajęć nie ma jeszcze sesji obecności."}
          </p>
        ) : (
          <ul className="lesson-attendance__list">
            {draft.rows.map((row) => {
              const account = row.username || row.albumNumber;
              const ldapName = [row.givenName, row.surname].filter(Boolean).join(" ");
              const identity = ldapName || account || row.displayName;
              const detail = ldapName ? account : row.displayName;
              return (
                <li key={row.id} className="lesson-attendance__line">
                  <div className="lesson-attendance__person">
                    <strong>{identity}</strong>
                    {detail && detail !== identity && <span>{detail}</span>}
                  </div>
                  <div className="lesson-attendance__entry">
                    <time>{row.enteredAt || "—"}</time>
                    <span>{row.source === "scanner"
                      ? `Skan${row.scanCount && row.scanCount > 1 ? ` ×${row.scanCount}` : ""}` : "Ręcznie"}</span>
                  </div>
                  {canEdit && onRemoveRow && (
                    <button type="button" className="admin-icon-button" onClick={() => onRemoveRow(row.id, row.userId)}
                      disabled={isLoading} aria-label={`Usuń wpis ${account || identity}`} title="Usuń wpis">
                      <FaTrash aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {(hasList || canCheckScan || canOpen) && (
        <footer className="lesson-attendance__footer">
          {draft.truncated && <span className="lesson-attendance__context">Pokazano część wpisów</span>}
          {showCooldown && <span className="lesson-attendance__context" role="status">
            Ponowne otwarcie od {secondsFormat.format(new Date(reopenAt))}
          </span>}
          <div className="lesson-attendance__footer-actions">
            {canClose && <button type="button" className="admin-button admin-button--primary admin-button--small"
              disabled={isLoading} onClick={onCloseList}>Zamknij listę</button>}
            {hasList && <button type="button" className="admin-button admin-button--ghost admin-button--small"
              onClick={() => downloadAttendanceXlsx(draft, lessonId)}>
              <FaDownload aria-hidden="true" /> Pobierz XLSX
            </button>}
            {canCheckScan && <button type="button" className="admin-button admin-button--secondary admin-button--small"
              disabled={isLoading} onClick={onCheckScan}>Sprawdź odbicie</button>}
            {canOpen && !showGroupPicker && <button type="button" className="admin-button admin-button--primary admin-button--small"
              disabled={isLoading} onClick={startOpening}>{hasSession ? "Otwórz ponownie" : "Otwórz listę"}</button>}
            {showCooldown && <button type="button" className="admin-button admin-button--primary admin-button--small"
              disabled>Otwórz ponownie</button>}
          </div>
        </footer>
      )}
    </section>
  );
}
