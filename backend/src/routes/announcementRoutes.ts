import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { announcementInput, isAddressAllowed, normalizeIp, parseAllowedAddress } from '../announcements/announcements';
import {
    AnnouncementError, announcementDb, announcementsForRoom, announcementView, cancelAnnouncement, createAnnouncement,
    currentAnnouncements, planSummary, refreshPlanRooms,
} from '../announcements/announcementStore';
import { requireAdmin, type AuthRequest } from '../middlewares/authMiddleware';
import { auditAction } from '../middlewares/auditMiddleware';
import { createRateLimiter, getRequestClientIp } from '../middlewares/securityMiddleware';
import { writeAuditEvent } from '../services/auditLogService';

type Handler = (req: AuthRequest, res: Response) => Promise<void>;

const handle = (handler: Handler) => (req: Request, res: Response, next: NextFunction) => {
    handler(req as AuthRequest, res).catch((error: unknown) => {
        if (error instanceof z.ZodError) {
            res.status(400).json({
                message: 'Nieprawidłowe parametry komunikatu',
                errors: error.issues.map(({ path, message }) => ({ field: path.join('.'), message })),
            });
        } else if (error instanceof AnnouncementError) {
            res.status(error.status).json({ message: error.message, ...(error.details as object | undefined) });
        } else {
            next(error);
        }
    });
};

const clientIp = (req: Request) => normalizeIp(getRequestClientIp(req));
const sourceBody = z.object({
    name: z.string().trim().min(1).max(80),
    address: z.string().trim().max(64).refine((value) => parseAllowedAddress(value) !== null,
        'Podaj adres IP albo zakres CIDR, np. 10.0.0.5 lub 10.0.0.0/24'),
});
const idParam = z.object({ id: z.string().min(1).max(64) });
const displayQuery = z.object({ room: z.string().trim().min(1).max(120) });

/** Lets through only clients whose address is on the list managed in the admin panel. */
const requireAllowedSource = (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
        const ip = clientIp(req);
        const sources = await announcementDb.remoteAnnouncementSource.findMany({ orderBy: { id: 'asc' } });
        const source = sources.find((candidate) => isAddressAllowed(ip, [candidate.address]));
        if (!source) {
            res.status(403).json({ message: 'Adres ' + ip + ' nie ma dostępu do API komunikatów.' });
            return;
        }
        await announcementDb.remoteAnnouncementSource.update({ where: { id: source.id }, data: { lastUsedAt: new Date() } });
        res.locals.announcementSource = { id: source.id, name: source.name };
        next();
    })().catch(next);
};

const remoteRateLimiter = createRateLimiter({ name: 'announcements-remote', windowMs: 60_000, max: 60 });
const displayRateLimiter = createRateLimiter({ name: 'announcements-display', windowMs: 60_000, max: 240 });

const router = express.Router();
router.use(express.urlencoded({ extended: false, limit: '32kb' }));

/** Tablets read the announcements for their room. They are shown on public screens, so no login is needed. */
router.get('/display', displayRateLimiter, handle(async (req, res) => {
    const { room } = displayQuery.parse(req.query);
    const now = new Date();
    res.json((await announcementsForRoom(room, now)).map((announcement) => {
        const { id, title, body, color, priority, startsAt, endsAt } = announcementView(announcement, now);
        return { id, title, body, color, priority, startsAt, endsAt };
    }));
}));

const admin = express.Router();
admin.use(requireAdmin);
admin.get('/', handle(async (req, res) => {
    const [sources, announcements, plan] = await Promise.all([
        announcementDb.remoteAnnouncementSource.findMany({ orderBy: { id: 'asc' } }),
        announcementDb.remoteAnnouncement.findMany({ orderBy: { createdAt: 'desc' }, take: 100 }),
        planSummary(),
    ]);
    const now = new Date();
    res.json({
        clientIp: clientIp(req),
        sources: sources.map((source) => ({
            id: source.id, name: source.name, address: source.address,
            createdAt: source.createdAt.toISOString(), createdBy: source.createdBy,
            lastUsedAt: source.lastUsedAt?.toISOString() ?? null,
        })),
        announcements: announcements.map((announcement) => announcementView(announcement, now)),
        plan,
    });
}));
admin.post('/sources', auditAction('MESSAGES', 'Dodano adres API komunikatów', (req) => req.body?.address),
    handle(async (req, res) => {
        const { name, address } = sourceBody.parse(req.body);
        const parsed = parseAllowedAddress(address)!;
        const normalized = parsed.prefix === null ? parsed.address : `${parsed.address}/${parsed.prefix}`;
        const existing = await announcementDb.remoteAnnouncementSource.findUnique({ where: { address: normalized } });
        if (existing) throw new AnnouncementError(409, 'Ten adres jest już na liście');
        const source = await announcementDb.remoteAnnouncementSource.create({
            data: { name, address: normalized, createdBy: req.user?.login ?? null },
        });
        res.status(201).json({ id: source.id, name: source.name, address: source.address });
    }));
admin.delete('/sources/:id', auditAction('MESSAGES', 'Usunięto adres API komunikatów'), handle(async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const { count } = await announcementDb.remoteAnnouncementSource.deleteMany({ where: { id } });
    if (!count) throw new AnnouncementError(404, 'Adres nie istnieje');
    res.status(204).end();
}));
admin.post('/announcements', auditAction('MESSAGES', 'Wysłano komunikat tekstowy', (req) => req.body?.title),
    handle(async (req, res) => {
        const announcement = await createAnnouncement(announcementInput.parse(req.body),
            { name: req.user!.login, ip: clientIp(req) });
        res.status(201).json(announcementView(announcement));
    }));
admin.delete('/announcements/:id', auditAction('MESSAGES', 'Wycofano komunikat tekstowy'), handle(async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json(announcementView(await cancelAnnouncement(id, req.user!.login)));
}));
admin.post('/plan/refresh', auditAction('MESSAGES', 'Odświeżono sale z planu', () => 'plan'), handle(async (_req, res) => {
    void refreshPlanRooms().catch(() => console.warn('[Announcements] Plan rooms could not be refreshed.'));
    res.status(202).json(await planSummary());
}));
router.use('/admin', admin);

/** The remote API for systems whose address is allowed in the admin panel. */
const remote = express.Router();
remote.use(remoteRateLimiter, requireAllowedSource);
const sourceName = (res: Response) => (res.locals.announcementSource as { name: string }).name;
const auditRemote = (res: Response, action: string, target: string) =>
    writeAuditEvent({ category: 'MESSAGES', action, actor: 'API: ' + sourceName(res), target });

remote.get('/targets', handle(async (_req, res) => {
    const { refreshedAt, faculties } = await planSummary();
    res.json({ refreshedAt, faculties });
}));
remote.get('/', handle(async (_req, res) => {
    const now = new Date();
    res.json((await currentAnnouncements(now)).map((announcement) => announcementView(announcement, now)));
}));
remote.post('/', handle(async (req, res) => {
    const announcement = await createAnnouncement(announcementInput.parse(req.body), { name: sourceName(res), ip: clientIp(req) });
    auditRemote(res, 'Wysłano komunikat tekstowy przez API', announcement.title);
    res.status(201).json(announcementView(announcement));
}));
remote.delete('/:id', handle(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const announcement = await cancelAnnouncement(id, 'API: ' + sourceName(res));
    auditRemote(res, 'Wycofano komunikat tekstowy przez API', announcement.title);
    res.json(announcementView(announcement));
}));
router.use('/', remote);

export default router;
