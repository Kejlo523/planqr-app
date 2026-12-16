import { announcementTextColor, type TabletAnnouncement } from './tabletAnnouncements';

export function TabletAnnouncementScreen({ announcement }: { announcement: TabletAnnouncement }) {
  return (
    <div className="tablet-announcement-screen" role="alert" aria-live="assertive"
      style={{ background: announcement.color, color: announcementTextColor(announcement.color) }}>
      <div className="tablet-announcement-screen__content">
        <h1 className="tablet-announcement-screen__title">{announcement.title}</h1>
        {announcement.body && <p className="tablet-announcement-screen__body">{announcement.body}</p>}
      </div>
    </div>
  );
}
