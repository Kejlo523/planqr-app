import { Prisma } from '@prisma/client';
import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { auditAction } from '../middlewares/auditMiddleware';
import { requireLdapAdmin } from '../middlewares/authMiddleware';
import { createRateLimiter } from '../middlewares/securityMiddleware';
import {
    authenticateDisplay, createDisplay, deleteDisplay, displayId, displayInput, DisplayConfigurationError,
    displayReaderIds, listDisplays, readDisplayFeed, rotateDisplayToken, updateDisplay,
} from '../attendance/readerDisplays';
import { attendanceDb } from '../attendance/store';
import { READERS_OFFLINE_WARNING, readersOffline } from '../attendance/readerHealth';

/** Feed read by the displays next to the readers with their own bearer token. */
export const readerDisplayFeed = Router();
/** Display management in the Kantech admin panel. */
export const kantechDisplays = Router();

const feedRateLimiter = createRateLimiter({ name: 'reader-display-feed', windowMs: 60 * 1000, max: 600 });
const bearer = /^Bearer ([A-Za-z0-9_-]{20,128})$/;

/** A standing warning while the display's readers do not reach PlanQR, e.g. when SmartService is down. */
const displayWarning = async (readerIds: string[], now: Date) =>
    await readersOffline(attendanceDb, readerIds, now) ? READERS_OFFLINE_WARNING : null;

const noStore = (_req: Request, res: Response, next: () => void) => {
    res.set('Cache-Control', 'no-store');
    next();
};

/**
 * @swagger
 * /api/reader-displays/feed:
 *   get:
 *     summary: Read messages for the reader display that owns the bearer token
 *     description: Poll about once per second. Each message has the scan id, so show every id once.
 *     tags: [Kantech]
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Display name, server time, a warning while its readers are offline, and messages from the last minute, newest first }
 *       401: { description: Missing or revoked display token }
 */
readerDisplayFeed.get('/feed', feedRateLimiter, noStore, async (req, res) => {
    const token = bearer.exec(req.get('authorization') ?? '')?.[1];
    try {
        const display = token ? await authenticateDisplay(token) : null;
        if (!display) {
            res.status(401).json({ message: 'Nieprawidłowy token wyświetlacza.' });
            return;
        }
        const now = new Date();
        res.json({
            display: { id: display.id, name: display.name },
            serverTime: now.toISOString(),
            warning: await displayWarning(display.readerIds, now),
            messages: await readDisplayFeed(display.readerIds, now),
        });
    } catch {
        res.status(503).json({ message: 'Nie udało się pobrać komunikatów.' });
    }
});

kantechDisplays.use(requireLdapAdmin, noStore);

const isMissing = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError
    && (error.code === 'P2025' || error.code === 'P2003');

function fail(res: Response, error: unknown, fallback: string) {
    if (error instanceof z.ZodError) res.status(400).json({ message: 'Podaj nazwę i co najmniej jeden czytnik.' });
    else if (error instanceof DisplayConfigurationError) res.status(400).json({ message: error.message });
    else if (isMissing(error)) res.status(404).json({ message: 'Nie znaleziono wyświetlacza.' });
    else res.status(503).json({ message: fallback });
}

/**
 * @swagger
 * /api/kantech/displays:
 *   get:
 *     summary: List reader displays as an LDAP administrator
 *     tags: [Kantech]
 *     responses:
 *       200: { description: Displays with their readers and last contact }
 *       403: { description: LDAP administrator required }
 *   post:
 *     summary: Add a reader display and return its token once
 *     tags: [Kantech]
 *     responses:
 *       201: { description: The display and its token }
 */
kantechDisplays.get('/', async (_req, res) => {
    try {
        res.json({ displays: await listDisplays() });
    } catch (error) {
        fail(res, error, 'Nie udało się pobrać wyświetlaczy.');
    }
});

kantechDisplays.post('/', auditAction('KANTECH', 'Dodano wyświetlacz czytnika', (req) => req.body?.name), async (req, res) => {
    try {
        res.status(201).json(await createDisplay(displayInput.parse(req.body)));
    } catch (error) {
        fail(res, error, 'Nie udało się dodać wyświetlacza.');
    }
});

kantechDisplays.patch('/:id', auditAction('KANTECH', 'Edytowano wyświetlacz czytnika'), async (req, res) => {
    try {
        res.json({ display: await updateDisplay(displayId.parse(req.params.id), displayInput.parse(req.body)) });
    } catch (error) {
        fail(res, error, 'Nie udało się zapisać wyświetlacza.');
    }
});

kantechDisplays.post('/:id/token', auditAction('KANTECH', 'Wygenerowano nowy token wyświetlacza'), async (req, res) => {
    try {
        res.json(await rotateDisplayToken(displayId.parse(req.params.id)));
    } catch (error) {
        fail(res, error, 'Nie udało się wygenerować tokenu.');
    }
});

kantechDisplays.delete('/:id', auditAction('KANTECH', 'Usunięto wyświetlacz czytnika'), async (req, res) => {
    try {
        await deleteDisplay(displayId.parse(req.params.id));
        res.sendStatus(204);
    } catch (error) {
        fail(res, error, 'Nie udało się usunąć wyświetlacza.');
    }
});

/** Same feed as the display sees, for the preview in the admin panel. */
kantechDisplays.get('/:id/feed', async (req, res) => {
    try {
        const readerIds = await displayReaderIds(displayId.parse(req.params.id));
        if (!readerIds) {
            res.status(404).json({ message: 'Nie znaleziono wyświetlacza.' });
            return;
        }
        const now = new Date();
        res.json({
            serverTime: now.toISOString(),
            warning: await displayWarning(readerIds, now),
            messages: await readDisplayFeed(readerIds, now),
        });
    } catch (error) {
        fail(res, error, 'Nie udało się pobrać komunikatów.');
    }
});
