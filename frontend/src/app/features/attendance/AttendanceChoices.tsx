import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { chooseAttendanceLesson, fetchPendingAttendance, type PendingAttendanceScan } from "../../services/attendanceService";

const startTime = new Intl.DateTimeFormat("pl-PL", {
  dateStyle: "short", timeStyle: "short", timeZone: "Europe/Warsaw",
});

export default function AttendanceChoices() {
  const [scans, setScans] = useState<PendingAttendanceScan[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [link, setLink] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const pending = await fetchPendingAttendance(controller.signal);
        if (!controller.signal.aborted) setScans(pending);
      } catch {
        // Keep the last snapshot until the next refresh.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 5_000);
      }
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  const choose = async (scan: PendingAttendanceScan, lesson: PendingAttendanceScan["choices"][number]) => {
    setSaving(true);
    setError(false);
    setMessage("");
    setLink("");
    try {
      const result = await chooseAttendanceLesson(scan.id, lesson.key);
      if (result.outcome === "opened") {
        setScans((current) => current.filter(({ id }) => id !== scan.id));
        const query = new URLSearchParams({ room: scan.room, from: lesson.start, to: lesson.end });
        setLink("/attendance/" + encodeURIComponent(lesson.id) + "?" + query.toString());
      } else {
        setScans((current) => current.map((item) => item.id === scan.id
          ? { ...item, outcome: result.outcome, selectedKey: lesson.key } : item));
        setMessage(result.message);
      }
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };

  if (!scans.length && !link) return null;
  return (
    <div className="lesson-attendance__choices">
      {link && <Link to={link}>Przejdź do wybranej listy</Link>}
      {error && <p role="alert">Nie udało się przypisać zajęć. Spróbuj ponownie.</p>}
      {message && <p role="status">{message}</p>}
      {scans.map((scan) => (
        <fieldset key={scan.id} disabled={saving}>
          <legend>Wybierz zajęcia dla odbicia w sali {scan.room}</legend>
          {scan.choices.map((lesson) => (
            <button key={lesson.key} type="button" className="admin-button admin-button--secondary admin-button--small"
              onClick={() => void choose(scan, lesson)}>
              {scan.outcome === "room_in_use" && scan.selectedKey === lesson.key ? "Ponów wybór: " : ""}
              {lesson.title}{lesson.group ? ` · Grupa ${lesson.group}` : ""} · {startTime.format(new Date(lesson.start))}
            </button>
          ))}
          {scan.outcome === "room_in_use" && (
            <p role="status">Sala ma aktywną listę. Po ustaniu konfliktu wybierz zajęcia ponownie.</p>
          )}
        </fieldset>
      ))}
    </div>
  );
}
