import { WorkspaceLayout } from "../../layout/WorkspaceLayout";
import { useProtectedSession } from "../../router/ProtectedRoute";
import { canOpenLecturerPlan } from "../../services/authService";
import AdminPanelSection from "./adminPanel/AdminPanelSection";
import { useAdminScrollRoot } from "./useAdminScrollRoot";
import "./AdminRegistry.css";

const repositoryUrl = "https://github.com/Kejlo523/planqr-app";
const build = __PLANQR_BUILD__;
const formatter = new Intl.DateTimeFormat("pl-PL", {
  dateStyle: "long", timeStyle: "short", timeZone: "Europe/Warsaw",
});
const formatDate = (value: string | null) => {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? formatter.format(date) : "Nieznana";
};

export default function AdminVersion() {
  useAdminScrollRoot();
  const session = useProtectedSession();
  const shortCommit = build.commit?.slice(0, 7);

  return (
    <WorkspaceLayout title="Administracja" login={session?.login}
      navigation={{ ownPlan: canOpenLecturerPlan(session) }}>
      <main className="admin-console__main admin-version">
        <h1 className="admin-workspace-title">Wersja</h1>
        <AdminPanelSection title="Wdrożona wersja">
          <div className="admin-detail-list">
            <div className="admin-detail-list__row">
              <span>Wersja</span>
              <strong>
                {build.commit && shortCommit ? (
                  <a href={`${repositoryUrl}/commit/${build.commit}`} target="_blank" rel="noreferrer"
                    title={build.commit}>{shortCommit}</a>
                ) : "Nieznana"}
              </strong>
            </div>
            <div className="admin-detail-list__row">
              <span>Data wydania</span>
              <strong><time dateTime={build.builtAt}>{formatDate(build.builtAt)}</time></strong>
            </div>
            <div className="admin-detail-list__row">
              <span>Gałąź</span>
              <strong>{build.branch ?? "Nieznana"}</strong>
            </div>
            <div className="admin-detail-list__row">
              <span>Data ostatniej zmiany</span>
              <strong>{build.committedAt
                ? <time dateTime={build.committedAt}>{formatDate(build.committedAt)}</time> : "Nieznana"}</strong>
            </div>
            <div className="admin-detail-list__row admin-detail-list__row--stacked">
              <span>Ostatnia zmiana</span>
              <strong>{build.subject ?? "Brak opisu"}</strong>
            </div>
          </div>
        </AdminPanelSection>
      </main>
    </WorkspaceLayout>
  );
}
