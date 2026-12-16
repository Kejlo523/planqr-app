const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdir, mkdtemp, readFile, rm } = require('node:fs/promises');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const jwt = require('jsonwebtoken');
const { Client } = require('pg');

const backend = resolve(__dirname, '..');
const fixtures = resolve(backend, '../local');
const processes = new Set();

async function port() {
    const server = createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address().port;
    await new Promise((done) => server.close(done));
    return address;
}

function launch(path, env, cwd = backend, args = []) {
    const child = spawn(process.execPath, [resolve(backend, path), ...args], {
        cwd, env, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'],
    });
    processes.add(child);
    child.once('exit', () => processes.delete(child));
    return child;
}

async function stop(child) {
    if (!processes.has(child)) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
}

function run(args, env) {
    execFileSync(process.execPath, args, { cwd: backend, env, stdio: 'inherit', windowsHide: true });
}

async function waitFor(label, check, timeout = 12_000) {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
        const value = await check().catch(() => undefined);
        if (value) return value;
        await delay(200);
    }
    throw new Error('Timed out waiting for ' + label);
}

/** A lecturer may reopen a list one minute after closing it. */
const reopenCooldown = (closedAt) => delay(Math.max(0, Date.parse(closedAt) + 60_000 + 500 - Date.now()));

function request(path, { json, method, headers } = {}) {
    return fetch(path, {
        method: method ?? (json === undefined ? 'GET' : 'POST'),
        headers: json === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
        body: json === undefined ? undefined : JSON.stringify(json),
        signal: AbortSignal.timeout(4_000),
    });
}

async function browserSmoke(api, simulator, password, directory, simulatedStudents) {
    const playwright = process.env.PLANQR_TEST_PLAYWRIGHT;
    const executablePath = process.env.PLANQR_TEST_BROWSER;
    if (!playwright || !executablePath) return;
    const frontend = resolve(backend, '../frontend');
    const browserPort = await port();
    const url = 'http://127.0.0.1:' + browserPort;
    const preview = launch(join(frontend, 'node_modules/vite/bin/vite.js'), {
        ...process.env, FRONTEND_PUBLIC_URL: url, FRONTEND_DEV_PORT: String(browserPort),
        FRONTEND_CERTS_DIR: join(directory, 'frontend-certs'),
        BACKEND_PUBLIC_URL: api, ZUT_SCHEDULE_URL: simulator + '/schedule.php',
        ZUT_SCHEDULE_STUDENT_URL: simulator + '/schedule_student.php',
    }, frontend, ['preview', '--host', '127.0.0.1', '--strictPort', '--port', String(browserPort)]);
    await waitFor('frontend preview', async () => (await request(url + '/')).ok);
    const browser = await require(playwright).chromium.launch({ executablePath, headless: true });
    try {
        const context = await browser.newContext({ acceptDownloads: true, colorScheme: 'dark', viewport: { width: 1200, height: 780 } });
        await context.addInitScript((url) => {
            window.__APP_CONFIG__ = { ZUT_PLAN_BASE_URL: url };
        }, simulator);
        const page = await context.newPage();
        let attendanceNotificationPoll = 0;
        const attendanceNotifications = [{
            id: 'opened-notification', outcome: 'opened', message: 'Lista obecności została otwarta.',
            occurredAt: new Date().toISOString(),
        }, {
            id: 'cutoff-notification', outcome: 'attendance_cutoff',
            message: 'Zapis obecności kończy się 25 minut przed końcem zajęć. Nie można już otworzyć listy.',
            occurredAt: new Date().toISOString(),
        }];
        await page.route(/\/api\/attendance\/notifications\?/, (route) => {
            attendanceNotificationPoll += 1;
            return route.fulfill({ json: attendanceNotificationPoll === 1 ? [] : attendanceNotifications });
        });
        await page.goto(url + '/');
        assert.equal(await page.getByLabel('Login uczelniany').getAttribute('placeholder'), null);
        await page.getByLabel('Login uczelniany').fill('pilot-admin@zut.edu.pl');
        await page.getByLabel('Hasło').fill(password);
        const loginResponse = page.waitForResponse((response) => response.url() === url + '/api/auth/login');
        await page.getByRole('button', { name: 'Zaloguj', exact: true }).click();
        const login = await loginResponse;
        assert.equal(login.status(), 200);
        assert.equal((await login.json()).login, 'pilot-admin');
        await page.waitForURL(url + '/lecturerPlan');
        const attendanceToastStack = page.locator('.lecturer-console__toast-stack');
        await attendanceToastStack.getByText('Lista obecności została otwarta.', { exact: true }).waitFor();
        await attendanceToastStack.getByText(/Zapis obecności kończy się 25 minut/).waitFor();
        await page.waitForTimeout(3_100);
        assert.equal(await attendanceToastStack.getByText('Lista obecności została otwarta.', { exact: true }).count(), 1,
            'a scan resolved after the first poll is shown once and is not repeated by later polling');
        assert.equal(await attendanceToastStack.getByText(/Zapis obecności kończy się 25 minut/).count(), 1,
            'a rejected opening displays the configured cutoff exactly once');
        const search = await context.request.get(url + '/schedule.php?kind=teacher&query=Prowadzacy');
        assert.equal(search.status(), 200);
        assert.equal((await search.json())[0].id, 'test-teacher');
        await page.goto(url + '/adminpanel');
        const gridBody = page.locator('.admin-devices-grid .ag-body-viewport');
        await gridBody.waitFor({ state: 'attached' });
        const tabletSelection = page.getByRole('checkbox', { name: /^Zaznacz tablet / });
        for (const width of [3840, 2560, 1920, 1440, 1280, 1024, 390]) {
            await page.setViewportSize({ width, height: 950 });
            assert.ok((await gridBody.boundingBox())?.height >= 64, 'Tablet grid has room for a row at ' + width + 'px');
            await tabletSelection.waitFor();
        }
        const batchActions = page.locator('.admin-devices-view__selection');
        const batchTrigger = batchActions.getByRole('button', { name: /^Operacje zbiorowe/ });
        const batchPanel = batchActions.getByRole('region', { name: 'Operacje zbiorowe' });
        const apply = batchPanel.getByRole('button', { name: 'Ustaw', exact: true }).first();
        const closeBatch = batchPanel.getByRole('button', { name: 'Zwiń operacje zbiorowe' });
        for (const width of [1920, 390]) {
            await page.setViewportSize({ width, height: 950 });
            await tabletSelection.scrollIntoViewIfNeeded();
            const gridY = (await gridBody.boundingBox()).y;
            const scrollY = await page.evaluate(() => window.scrollY);
            await tabletSelection.check();
            await batchPanel.waitFor({ state: 'visible' });
            await batchPanel.getByText('Zaznaczone tablety: 1', { exact: true }).waitFor();
            assert.equal(await batchTrigger.getAttribute('aria-expanded'), 'true');
            assert.ok(await apply.isEnabled());
            assert.ok(Math.abs((await gridBody.boundingBox()).y - gridY) < 1, 'Selection must not move the tablet grid');
            assert.equal(await page.evaluate(() => window.scrollY), scrollY, 'Selection must not scroll the page');
            const panelBox = await batchPanel.boundingBox();
            assert.ok(panelBox.x >= 0 && panelBox.x + panelBox.width <= width + 1, 'Panel fits the viewport');
            await closeBatch.click();
            await batchPanel.waitFor({ state: 'hidden' });
            assert.ok(await tabletSelection.isChecked());
            await tabletSelection.uncheck();
        }

        await page.setViewportSize({ width: 1920, height: 950 });
        await batchTrigger.click();
        assert.ok(await apply.isDisabled());
        await closeBatch.press('Escape');
        await batchPanel.waitFor({ state: 'hidden' });
        const selectAllTablets = page.getByRole('checkbox', { name: 'Zaznacz wszystkie widoczne tablety' });
        await selectAllTablets.check();
        await batchPanel.waitFor({ state: 'visible' });
        assert.ok(await apply.isEnabled());
        await selectAllTablets.uncheck();
        await batchPanel.waitFor({ state: 'hidden' });

        const previewTablets = await Promise.all(Array.from({ length: 9 }, async (_, index) => {
            const created = await context.request.post(url + '/api/devices', {
                data: { deviceId: randomUUID(), deviceClassroom: 'TEST ' + (202 + index) },
            });
            assert.equal(created.status(), 201);
            const { id } = await created.json();
            const paired = await context.request.put(url + '/api/devices/' + id, {
                data: { status: 'ACTIVE', lastSeen: new Date(Date.now() - 3_600_000).toISOString() },
            });
            assert.equal(paired.status(), 204);
            return id;
        }));
        await page.goto(url + '/adminpanel?view=tablet-preview');
        const tabletPicker = page.getByRole('combobox', { name: 'Tablet', exact: true });
        await page.waitForURL((target) => target.searchParams.has('deviceId'));
        await tabletPicker.getByRole('option', { name: /^TEST 210 · / }).waitFor({ state: 'attached' });
        assert.equal(await tabletPicker.getByRole('option').count(), 10);
        const lastTablet = String(previewTablets[8]);
        await tabletPicker.selectOption(lastTablet);
        await page.waitForURL((target) => target.searchParams.get('deviceId') === lastTablet);
        await page.reload();
        await tabletPicker.getByRole('option', { name: /^TEST 210 · / }).waitFor({ state: 'attached' });
        assert.equal(await tabletPicker.inputValue(), lastTablet);
        await page.setViewportSize({ width: 390, height: 780 });
        const anotherTablet = String(previewTablets[0]);
        await tabletPicker.selectOption(anotherTablet);
        await page.waitForURL((target) => target.searchParams.get('deviceId') === anotherTablet);
        await waitFor('another tablet in picker', async () => (await tabletPicker.inputValue()) === anotherTablet);
        console.log('Tablet preview exposes every paired device and keeps the chosen tablet after reload.');

        await page.setViewportSize({ width: 1200, height: 780 });

        const cardId = '04:51:07:da:00:11';
        const scan = await context.request.post(url + '/api/kantech/events', {
            data: { readerId: '49920', alias: cardId, occurredAt: new Date().toISOString(), granted: false },
        });
        assert.equal(scan.status(), 204);
        await page.getByRole('link', { name: 'Kantech', exact: true }).click();
        await page.getByRole('heading', { name: 'Kantech na żywo' }).waitFor();
        await page.getByRole('cell', { name: cardId, exact: true }).waitFor();
        assert.equal(await page.getByRole('region', { name: 'Stan czytników' }).count(), 0);
        await page.setViewportSize({ width: 390, height: 780 });
        const extraFilters = page.getByRole('button', { name: 'Filtry', exact: true });
        await extraFilters.waitFor();
        assert.equal(await page.getByLabel('RCP', { exact: true }).isVisible(), false);
        await extraFilters.click();
        assert.equal(await page.getByLabel('RCP', { exact: true }).isVisible(), true);
        await extraFilters.click();
        await page.setViewportSize({ width: 1200, height: 780 });
        await page.getByRole('cell', { name: 'Zamknięto listę' }).first().waitFor();
        await page.getByLabel('Szukaj odbić').fill(cardId);
        await page.getByLabel('RCP', { exact: true }).selectOption('RCP-22@01.02');
        await page.getByLabel('Czytnik', { exact: true }).selectOption('49920');
        await page.getByLabel('Wynik', { exact: true }).selectOption('access_denied');
        await page.getByLabel('Liczba wyników').selectOption('10');
        const matchingReading = page.getByRole('row').filter({ hasText: cardId });
        await matchingReading.getByRole('cell', { name: 'RCP-22 · 01.02' }).waitFor();
        await matchingReading.getByRole('cell', { name: /49920.*Wejście/ }).waitFor();
        await page.getByText('Wyświetlono 1', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Wyczyść filtry' }).click();
        const screenshots = process.env.PLANQR_TEST_SCREENSHOTS;
        if (screenshots) {
            await page.screenshot({ path: join(screenshots, 'kantech-desktop.png') });
            await page.setViewportSize({ width: 400, height: 780 });
            await page.screenshot({ path: join(screenshots, 'kantech-mobile.png') });
        }
        await page.goto(url + '/attendance/9001');
        await page.getByText('Gość testowy', { exact: true }).waitFor();
        const file = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Pobierz XLSX' }).click();
        const download = await file;
        assert.match(download.suggestedFilename(), /\.xlsx$/);
        const content = await readFile(await download.path());
        assert.equal(content.subarray(0, 2).toString(), 'PK');
        assert.ok(content.includes(Buffer.from('showGridLines="1"')));
        assert.ok(!content.includes(Buffer.from('<mergeCells')));
        assert.ok(content.includes(Buffer.from('xl/worksheets/sheet1.xml')));
        for (const value of ['PlanQR · Lista obecności', 'Przedmiot', 'Fixture 9001', 'Prowadzący', 'Termin zajęć',
            'Sala', 'TEST 201', 'Grupa', 'Liczba wpisów', 'Stan', 'Lista zamknięta',
            'Lp.', 'Imię', 'Nazwisko', 'Numer albumu', 'Godzina odbicia', 'Łucja', 'Żak', '123456']) {
            assert.ok(content.includes(Buffer.from(value)), value);
        }
        assert.ok(!content.includes(Buffer.from('guest-test')));
        await page.goto(url + '/attendance/9003');
        await page.getByText('Lista otwarta', { exact: true }).waitFor();
        const inProgressFile = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Pobierz XLSX' }).click();
        const inProgressContents = await readFile(await (await inProgressFile).path());
        assert.ok(inProgressContents.includes(Buffer.from('Lista otwarta')));
        await page.setViewportSize({ width: 390, height: 720 });
        const manualEntry = page.locator('.lesson-attendance');
        const albumInput = manualEntry.getByLabel('Numer albumu lub karta');
        await albumInput.waitFor({ state: 'hidden' });
        await manualEntry.getByRole('button', { name: 'Dodaj osobę', exact: true }).click();
        await albumInput.fill('012388');
        if (screenshots) await page.screenshot({ path: join(screenshots, 'attendance-mobile-form.png') });
        await page.route(/\/api\/attendance\/sessions\/\d+\/users$/, (route) =>
            route.fulfill({ status: 503, json: { message: 'Temporary fixture failure' } }), { times: 1 });
        await manualEntry.getByRole('button', { name: 'Dodaj do listy' }).click();
        await manualEntry.getByRole('alert').getByText('Nie udało się dodać osoby.', { exact: false }).waitFor();
        assert.equal(await albumInput.inputValue(), '012388');
        await manualEntry.getByRole('button', { name: 'Dodaj do listy' }).click();
        await manualEntry.getByText('s012388', { exact: true }).waitFor();
        await manualEntry.getByText('Zenon Ślęzak', { exact: true }).waitFor();
        await albumInput.waitFor({ state: 'hidden' });
        const manualFile = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Pobierz XLSX' }).click();
        const manualContents = await readFile(await (await manualFile).path());
        for (const value of ['Zenon', 'Ślęzak', '012388']) {
            assert.ok(manualContents.includes(Buffer.from(value)), 'manual entry XLSX ' + value);
        }
        await page.goto(url + '/adminpanel/kantech?=dev');
        await page.getByRole('heading', { name: 'Testy Kantecha' }).waitFor();
        await page.getByLabel('Alias z czytnika').fill('wi_sync77');
        await page.getByLabel('Login lub numer albumu', { exact: true }).fill('123987');
        await page.getByLabel('Etykieta w symulacji (opcjonalna)').fill('Podpis kontrolny');
        await page.getByRole('button', { name: 'Zapisz przypisanie' }).click();
        const savedCard = page.getByRole('listitem').filter({ hasText: 'WISYNC_77' });
        await savedCard.getByText('Etykieta Podpis kontrolny', { exact: true }).waitFor();
        assert.match(await savedCard.textContent(), /→ s123987/);
        await page.getByRole('button', { name: 'Edytuj WISYNC_77' }).click();
        assert.equal(await page.getByLabel('Login lub numer albumu', { exact: true }).inputValue(), 's123987');
        await page.getByLabel('Typ przypisania').selectOption('lecturer');
        await page.getByLabel('Nazwisko w Planie ZUT').fill('Prowadzacy');
        await page.getByRole('button', { name: 'Szukaj w Planie ZUT' }).click();
        await page.getByRole('button', { name: 'Prowadzacy Testowy', exact: true }).click();
        await page.getByRole('heading', { name: 'Teraz', exact: true }).waitFor();
        const simulation = page.getByRole('region', { name: 'Symulacja odbić' });
        const device = simulation.getByLabel('Urządzenie RCP');
        const reader = simulation.getByLabel('Czytnik', { exact: true });
        await device.selectOption('RCP-04@01.04');
        assert.equal(await reader.inputValue(), '49701');
        assert.deepEqual(await reader.locator('option').evaluateAll((options) => options.map((item) => item.value)), ['49701', '49702']);
        await page.getByRole('button', { name: 'WISYNC_1 · Prowadzący' }).click();
        await page.getByText('Otwarto listę', { exact: false }).first().waitFor();
        await reader.selectOption('49702');
        await page.getByRole('button', { name: 'WISYNC_2 · Student' }).click();
        await page.getByText('Dopisano obecność', { exact: false }).first().waitFor();
        await page.getByRole('button', { name: 'WISYNC_1 · Prowadzący' }).click();
        await simulation.getByText('Zamknięto listę', { exact: false }).first().waitFor();
        await device.selectOption('RCP-05@01.05');
        assert.equal(await reader.inputValue(), '49703');
        await page.setViewportSize({ width: 400, height: 720 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.mouse.move(8, 400);
        await page.mouse.wheel(0, 850);
        await page.waitForFunction(() => window.scrollY > 0);
        await page.getByRole('button', { name: 'Otwórz sekcje panelu' }).click();
        await page.getByRole('link', { name: 'Parowanie kodem QR' }).click();
        const pairing = page.getByRole('dialog', { name: 'Tryb parowania' });
        await pairing.getByRole('button', { name: 'Wyjdź z trybu parowania' }).click();
        await pairing.waitFor({ state: 'hidden' });

        await page.setViewportSize({ width: 1560, height: 810 });
        await page.clock.setFixedTime(new Date('2026-11-18T11:00:00+01:00'));
        const lessonTitle = 'Warsztat danych';
        const lessonDate = '2026-11-20';
        await page.route(/\/api\/schedule\?kind=worker/, (route) => {
            const range = new URL(route.request().url()).searchParams;
            const inRange = lessonDate >= range.get('start').slice(0, 10)
                && lessonDate < range.get('end').slice(0, 10);
            return route.fulfill({ json: inRange ? [{
                id: '357162', title: lessonTitle, room: 'WI WI1- 313',
                start: lessonDate + 'T10:15:00+01:00', end: lessonDate + 'T11:45:00+01:00',
            }] : [] });
        });
        await page.route(/\/api\/attendance\/list\?/, (route) =>
            route.fulfill({ status: 404, json: { message: 'Attendance session not found' } }));
        await page.goto(url + '/lecturerPlan?mode=admin-preview&fullName=Prowadzacy+Testowy');
        await page.getByRole('button', { name: /Warsztat danych/ }).click();
        const lessonHeading = page.getByRole('heading', { name: lessonTitle, exact: true });
        await lessonHeading.waitFor();
        await page.getByRole('button', { name: 'Panel obecności', exact: true }).click();
        const attendance = page.locator('.lesson-attendance');
        await attendance.getByText('Dla tych zajęć nie ma jeszcze sesji obecności.').waitFor();
        assert.equal(await page.getByRole('dialog', { name: 'Lista obecności' }).count(), 0);
        if (screenshots) await page.screenshot({ path: join(screenshots, 'calendar-desktop-attendance.png') });
        await page.setViewportSize({ width: 1920, height: 940 });
        await lessonHeading.waitFor();
        await attendance.getByRole('heading', { name: 'Lista obecności' }).waitFor();
        if (screenshots) await page.screenshot({ path: join(screenshots, 'calendar-wide-attendance.png') });
        await page.setViewportSize({ width: 390, height: 720 });
        await page.locator('.lecturer-console__drawer--attendance').getByText('Lista obecności', { exact: true }).waitFor();
        const attendanceSheet = page.getByRole('dialog', { name: 'Lista obecności' });
        const attendanceBox = await attendanceSheet.boundingBox();
        const attendanceClose = await attendance.getByRole('button', { name: 'Zamknij panel obecności' }).boundingBox();
        assert.ok(attendanceBox.height < 720 * .75);
        assert.ok(attendanceClose.x + attendanceClose.width > attendanceBox.x + attendanceBox.width - 18);
        assert.ok(attendanceClose.y < attendanceBox.y + 16);
        if (screenshots) await page.screenshot({ path: join(screenshots, 'calendar-mobile-attendance.png') });
        await page.keyboard.press('Escape');
        await lessonHeading.waitFor();
        const detailsSheet = page.getByRole('dialog', { name: 'Szczegóły zajęć' });
        const detailsBox = await detailsSheet.boundingBox();
        const detailsClose = detailsSheet.getByRole('button', { name: 'Zamknij panel zajęć' });
        const detailsCloseBox = await detailsClose.boundingBox();
        assert.ok(detailsBox.height < 720 * .75);
        assert.ok(detailsCloseBox.x + detailsCloseBox.width > detailsBox.x + detailsBox.width - 18);
        assert.ok(detailsCloseBox.y < detailsBox.y + 16);
        if (screenshots) await page.screenshot({ path: join(screenshots, 'calendar-mobile-details.png') });
        await detailsClose.click();
        await lessonHeading.waitFor({ state: 'hidden' });
        await page.getByRole('combobox', { name: 'Widok kalendarza' }).waitFor();
        assert.equal(await page.getByRole('combobox', { name: 'Szukaj prowadzącego' }).isVisible(), false);
        if (screenshots) await page.screenshot({ path: join(screenshots, 'calendar-mobile-plan.png') });
        await page.getByRole('button', { name: 'Zmień prowadzącego' }).click();
        await page.getByRole('combobox', { name: 'Szukaj prowadzącego' }).waitFor();
        await page.unroute(/\/api\/attendance\/list\?/);
        await page.route(/\/api\/attendance\/list\?/, (route) => route.fulfill({ json: {
            status: 'open', simulated: true, sessionId: null, title: lessonTitle,
            lessonStart: lessonDate + 'T09:15:00.000Z', lessonEnd: lessonDate + 'T10:45:00.000Z',
            room: 'WI WI1- 313', group: 'L7', lecturerDisplayName: 'Prowadzący Testowy',
            generatedAt: new Date().toISOString(), students: simulatedStudents, totalPresent: simulatedStudents.length,
        } }));
        await page.getByRole('button', { name: /Warsztat danych/ }).click();
        await page.getByRole('button', { name: 'Panel obecności', exact: true }).click();
        const previewList = page.getByRole('dialog', { name: 'Lista obecności' });
        await previewList.getByText('Symulacja Kantecha', { exact: true }).waitFor();
        await previewList.getByText('Lista otwarta', { exact: true }).waitFor();
        await previewList.locator('.lesson-attendance__person strong').filter({ hasText: /^Marta Świątek$/ }).waitFor();
        await previewList.getByText('s012345', { exact: true }).waitFor();
        const simulatedFile = page.waitForEvent('download');
        await previewList.getByRole('button', { name: 'Pobierz XLSX' }).click();
        const simulatedDownload = await simulatedFile;
        assert.match(simulatedDownload.suggestedFilename(), /^obecnosci-symulacja-357162-.*\.xlsx$/);
        const simulatedContent = await readFile(await simulatedDownload.path());
        assert.ok(simulatedContent.includes(Buffer.from('Lista otwarta · Symulacja Kantecha')));
        assert.ok(simulatedContent.includes(Buffer.from('Godzina odbicia')));
        assert.ok(simulatedContent.includes(Buffer.from('20 listopada 2026 · 10:15–11:45')));
        assert.ok(simulatedContent.includes(Buffer.from(lessonTitle)));
        assert.ok(simulatedContent.includes(Buffer.from('WI WI1- 313')));
        assert.ok(simulatedContent.includes(Buffer.from('L7')));
        assert.ok(simulatedContent.includes(Buffer.from('Prowadzący Testowy')));
        for (const value of ['Marta', 'Świątek', '012345']) {
            assert.ok(simulatedContent.includes(Buffer.from(value)), 'simulated attendance XLSX ' + value);
        }
        await page.goto(url + '/adminpanel/kantech?view=readers');
        await page.getByRole('link', { name: 'Ustawienia', exact: true }).click();
        await page.getByRole('heading', { name: 'Ustawienia Kantecha' }).waitFor();
        const cutoff = page.getByRole('combobox', { name: 'Czas przed końcem zajęć' });
        const openWindow = page.getByRole('combobox', { name: 'Czas wcześniejszego otwarcia' });
        await cutoff.waitFor();
        await openWindow.waitFor();
        assert.equal(await cutoff.inputValue(), '30');
        assert.equal(await openWindow.inputValue(), '15');
        assert.deepEqual(await openWindow.locator('option').evaluateAll((options) => options.map(({ value }) => Number(value))),
            Array.from({ length: 12 }, (_, index) => 5 + index * 5));
        assert.deepEqual(await cutoff.locator('option').evaluateAll((options) => options.map(({ value }) => Number(value))),
            Array.from({ length: 13 }, (_, index) => 15 + index * 5));
        await openWindow.selectOption('20');
        await page.getByRole('button', { name: 'Zapisz ustawienie' }).click();
        await page.getByRole('status').getByText('Zapisano ustawienie.').waitFor();
        await page.reload();
        await openWindow.waitFor();
        assert.equal(await openWindow.inputValue(), '20');
        assert.equal(await cutoff.inputValue(), '30');
        await openWindow.selectOption('15');
        await page.getByRole('button', { name: 'Zapisz ustawienie' }).click();
        await page.getByRole('status').getByText('Zapisano ustawienie.').waitFor();
        await cutoff.selectOption('25');
        await page.getByRole('button', { name: 'Zapisz ustawienie' }).click();
        await page.getByRole('status').getByText('Zapisano ustawienie.').waitFor();
        await page.reload();
        await cutoff.waitFor();
        assert.equal(await cutoff.inputValue(), '25');
        await cutoff.selectOption('30');
        await page.getByRole('button', { name: 'Zapisz ustawienie' }).click();
        await page.getByRole('status').getByText('Zapisano ustawienie.').waitFor();

        await page.getByRole('link', { name: 'Czytniki', exact: true }).click();
        const rcpGroups = page.getByRole('region', { name: 'Grupy urządzeń RCP' });
        await rcpGroups.getByRole('button', { name: 'Dodaj grupę' }).click();
        await rcpGroups.getByLabel('Nazwa grupy').fill('Konfiguracja testowa');
        await rcpGroups.getByLabel('Urządzenie ze SmartService').selectOption('RCP-04@01.04');
        await rcpGroups.getByRole('button', { name: 'Dodaj urządzenie' }).click();
        assert.equal(await rcpGroups.getByLabel('Rola czytnika 49701').inputValue(), 'ENTRY');
        assert.equal(await rcpGroups.getByLabel('Rola czytnika 49702').inputValue(), 'EXIT');
        assert.equal(await page.getByRole('button', { name: 'Dodaj czytniki', exact: true }).count(), 0);
        assert.equal(await page.getByRole('heading', { name: 'Czytniki poza grupami' }).count(), 0);
        assert.equal(await page.getByRole('heading', { name: 'Czytniki w SmartService' }).count(), 0);
        await rcpGroups.getByRole('button', { name: 'Zapisz grupę' }).click();
        const configuredGroup = rcpGroups.getByRole('listitem').filter({ hasText: 'Konfiguracja testowa' });
        const connected = configuredGroup.getByText('Połączony', { exact: true });
        await connected.nth(1).waitFor();
        await page.setViewportSize({ width: 1440, height: 900 });
        await configuredGroup.getByText('Wejście 49701', { exact: false }).waitFor();
        if (screenshots) await page.screenshot({
            path: join(screenshots, 'kantech-readers-desktop.png'), animations: 'disabled',
        });
        await page.setViewportSize({ width: 390, height: 780 });
        await configuredGroup.getByText('Wyjście 49702', { exact: false }).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        if (screenshots) await page.screenshot({ path: join(screenshots, 'kantech-readers-mobile.png') });
        try {
            assert.ok((await request(simulator + '/test/availability', { json: { reader: false } })).ok);
            await configuredGroup.getByText('Niedostępny', { exact: true }).nth(1).waitFor();
        } finally {
            assert.ok((await request(simulator + '/test/availability', { json: { reader: true } })).ok);
        }
        await connected.nth(1).waitFor();
        page.once('dialog', (dialog) => dialog.accept());
        await configuredGroup.getByRole('button', { name: 'Usuń grupę' }).click();
        await rcpGroups.getByText('Konfiguracja testowa', { exact: true }).waitFor({ state: 'hidden' });

        await page.setViewportSize({ width: 1366, height: 800 });
        await page.getByRole('link', { name: 'Logi', exact: true }).click();
        await page.getByRole('heading', { name: 'Logi', exact: true }).waitFor();
        const audit = '/api/audit?limit=50';
        const beforeSearch = await waitFor('group deletion in audit', async () => {
            const { entries } = await (await page.request.get(url + audit)).json();
            return entries[0]?.action === 'Usunięto grupę urządzeń RCP' && entries[0].id;
        });
        assert.ok((await page.request.get(url + '/schedule.php?kind=teacher&query=Prowadzacy')).ok());
        const afterSearch = await (await page.request.get(url + audit)).json();
        assert.equal(afterSearch.entries[0].id, beforeSearch);
        await page.getByLabel('Wpisy na stronie').selectOption('25');
        await page.getByLabel('Obszar').selectOption('AUTH');
        await page.getByRole('cell', { name: 'Zalogowano się', exact: true }).first().waitFor();
        await page.setViewportSize({ width: 390, height: 720 });
        await page.getByRole('button', { name: 'Rozwiń sekcję Przechowywanie logów' }).click();
        assert.ok(await page.getByLabel('Okres przechowywania w dniach').isVisible());
        await page.getByRole('button', { name: 'Zwiń sekcję Przechowywanie logów' }).click();
        assert.ok(await page.getByRole('table', { name: 'Dziennik działań w PlanQR' }).isVisible());
        const logWrapper = page.locator('.admin-audit .admin-table__wrapper');
        for (const width of [320, 390, 2560, 3840]) {
            await page.setViewportSize({ width, height: width > 1000 ? 1440 : 720 });
            assert.ok(await logWrapper.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
        }
        console.log('Browser monitor, LDAP session, XLSX download and audit filters passed.');

        const browserNow = Date.now();
        const browserLesson = {
            teacher: 'test-teacher', id: 9465, title: 'Ręczne otwarcie listy', room: 'TEST 201',
            start: new Date(browserNow - 120_000).toISOString(),
            end: new Date(browserNow + 3_600_000).toISOString(),
        };
        assert.ok((await request(simulator + '/test/schedule', { json: [browserLesson] })).ok);
        await page.unroute(/\/api\/schedule\?kind=worker/);
        await page.unroute(/\/api\/attendance\/list\?/);
        await page.route(/\/api\/schedule\?kind=worker/, (route) => route.fulfill({ json: [browserLesson] }));
        await page.clock.setFixedTime(new Date(browserNow - 30 * 60_000));
        await page.setViewportSize({ width: 390, height: 720 });
        await page.goto(url + '/lecturerPlan');
        await page.getByRole('button', { name: /Ręczne otwarcie listy/ }).click();
        await page.getByRole('button', { name: 'Panel obecności', exact: true }).click();
        const manualPanel = page.locator('.lesson-attendance');
        const openButton = manualPanel.getByRole('button', { name: 'Otwórz listę', exact: true });
        await manualPanel.getByText(/^Otwarcie od /).waitFor();
        assert.equal(await openButton.count(), 0);

        await page.clock.setFixedTime(new Date(browserNow));
        const groupPicker = manualPanel.getByRole('combobox', { name: 'Grupa RCP' });
        for (const width of [390, 2560, 3840]) {
            await page.setViewportSize({ width, height: width === 390 ? 720 : 1440 });
            await openButton.click();
            await groupPicker.waitFor();
            assert.ok(await manualPanel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
            await manualPanel.getByRole('button', { name: 'Anuluj', exact: true }).click();
        }
        await openButton.click();
        await groupPicker.selectOption('none');
        await openButton.click();
        await manualPanel.getByText('Lista otwarta', { exact: true }).waitFor();
        await manualPanel.getByRole('button', { name: 'Zamknij listę', exact: true }).click();
        await manualPanel.getByText('Lista zamknięta', { exact: true }).waitFor();
        await manualPanel.getByRole('button', { name: 'Pobierz XLSX', exact: true }).waitFor();
        assert.equal(await manualPanel.getByRole('button', { name: 'Wyślij listę', exact: true }).count(), 0);
        const browserClosedAt = new Date().toISOString();
        const reopenButton = manualPanel.getByRole('button', { name: 'Otwórz ponownie', exact: true });
        await manualPanel.getByRole('status').filter({ hasText: /^Ponowne otwarcie od \d\d:\d\d:\d\d$/ }).waitFor();
        assert.ok(await reopenButton.isDisabled());
        await reopenCooldown(browserClosedAt);
        await page.clock.setFixedTime(new Date());
        await waitFor('reopen button after the cooldown', () => reopenButton.isEnabled());
        await reopenButton.click();
        await manualPanel.getByText('Lista otwarta', { exact: true }).waitFor();
        await manualPanel.getByRole('button', { name: 'Zamknij listę', exact: true }).click();
        await manualPanel.getByText('Lista zamknięta', { exact: true }).waitFor();
        console.log('Lecturer opens, closes and reopens their own list from the timetable on mobile and wide screens.');
    } finally {
        await browser.close();
        await stop(preview);
    }
}

async function main() {
    const adminDb = new URL(process.env.PLANQR_TEST_POSTGRES_URL);
    if (!['127.0.0.1', 'localhost'].includes(adminDb.hostname) || adminDb.pathname !== '/postgres' || adminDb.search) {
        throw new Error('PLANQR_TEST_POSTGRES_URL must point to postgres on the local machine');
    }
    const name = 'planqr_test_' + randomBytes(6).toString('hex');
    const workerRole = name + '_kantech';
    const sql = new Client({ connectionString: adminDb.href });
    const directory = await mkdtemp(join(tmpdir(), 'planqr-integration-'));
    let created = false;
    let workerRoleCreated = false;
    await sql.connect();
    try {
        await sql.query('CREATE DATABASE ' + name);
        created = true;
        const database = new URL(adminDb.href);
        database.pathname = '/' + name;
        const [backendPort, simulatorPort, ldapPort] = await Promise.all([port(), port(), port()]);
        const api = 'http://127.0.0.1:' + backendPort;
        const simulator = 'http://127.0.0.1:' + simulatorPort;
        const secret = () => randomBytes(32).toString('hex');
        const now = Math.floor(Date.now() / 1000) * 1000;
        const at = (seconds) => new Date(now + seconds * 1000).toISOString();
        const common = {
            ...process.env,
            NODE_ENV: 'test', PORT: String(backendPort), BACKEND_BIND_IP: '127.0.0.1',
            DISABLE_HTTPS: 'true', DEV_AUTH_BYPASS: 'false',
            KANTECH_TRANSPORT: 'http',
            KANTECH_DEV_TOOLS: 'true',
            KANTECH_DOOR_IDS: '49919,49920',
            BACKEND_PUBLIC_URL: api, CORS_ORIGIN: api, DATABASE_URL: database.href,
            JWT_SECRET: secret(), ROOT_ADMIN_LOGIN: 'local-root', ROOT_ADMIN_PASSWORD: secret(),
            LDAP_URL: 'ldap://127.0.0.1:' + ldapPort, LDAP_DN: 'uid=%s,dc=localhost', LDAP_SYNC_ENABLED: 'false',
            ZUT_SCHEDULE_STUDENT_URL: simulator + '/schedule_student.php',
            WORKER_SECRET_TOKEN: secret(), KANTECH_ACTIVE_FROM: at(-86_400),
        };
        run(['node_modules/prisma/build/index.js', 'migrate', 'deploy'], common);
        await mkdir(join(directory, 'uploads'));

        const seeded = new Client({ connectionString: database.href });
        await seeded.connect();
        try {
            await seeded.query('INSERT INTO admins (id, username, "updatedAt") VALUES ($1, $2, NOW())',
                ['fixture-admin', 'pilot-admin']);
            await seeded.query(`INSERT INTO ldap_users (username, display_name, given_name, surname, title)
                VALUES ($1, $2, $3, $4, 'student')`, ['s123456', 'Żak Łucja', 'Łucja', 'Żak']);
        } finally {
            await seeded.end();
        }
        const ldapPassword = secret();
        launch(join(fixtures, 'simulator.cjs'), {
            ...process.env, PORT: String(simulatorPort), HOST: '127.0.0.1',
            LDAP_FIXTURE_PORT: String(ldapPort), LDAP_FIXTURE_PASSWORD: ldapPassword,
        });
        await waitFor('fixture server', async () =>
            (await request(simulator + '/schedule.php?kind=teacher&query=Prowadzacy')).ok);
        const emit = async (alias, at, readerId = '49919') =>
            assert.equal((await request(simulator + '/test/scans', { json: { alias, at, readerId } })).status, 201);
        const buttons = {
            worker: {
                ...common, KANTECH_URL: simulator + '/SmartService', KANTECH_USER: 'fixture', KANTECH_PASS: secret(),
                KANTECH_POLL_INTERVAL_MS: '500', KANTECH_REPORT_URL: api + '/internal/kantech',
            },
        };
        const startBackend = (mode) => launch('dist/server.js', { ...common, KANTECH_MODE: mode }, directory);
        const authenticate = async (username = 'pilot-admin', password = ldapPassword) => {
            await waitFor('backend health', async () => (await request(api + '/status')).ok);
            const result = await request(api + '/api/auth/login', {
                json: { username, password },
            });
            assert.equal(result.status, 200);
            return { Cookie: result.headers.get('set-cookie').split(';')[0] };
        };
        const credentials = (login, title) => ({
            Authorization: 'Bearer ' + jwt.sign({ sub: login, title, planqrAccessVersion: 2 }, common.JWT_SECRET, {
                issuer: 'PlanQR_Issuer', audience: 'PlanQR_Audience', expiresIn: '1h',
            }),
        });
        const student = credentials('student-test', 'student');
        const lecturer = credentials('lecturer-two', 'teacher');
        let server = startBackend('observe');
        let worker = launch('dist/attendance/worker.js', buttons.worker);
        let headers = await authenticate(' pilot-admin @zut.edu.pl ');
        assert.equal((await request(api + '/api/auth/login', {
            json: { username: '@zut.edu.pl', password: ldapPassword },
        })).status, 400);
        const readersApi = api + '/api/kantech/readers';
        const workerReaders = api + '/internal/kantech/readers';
        const service = { Authorization: 'Bearer ' + common.WORKER_SECRET_TOKEN };
        assert.equal((await request(readersApi)).status, 401);
        assert.equal((await request(readersApi, { headers: lecturer })).status, 403);
        assert.equal((await request(workerReaders)).status, 401);
        assert.deepEqual((await (await request(workerReaders, { headers: service })).json()).readerIds, ['49919', '49920']);
        const imported = (await (await request(readersApi, { headers })).json()).readers;
        assert.equal(imported.length, 2);
        assert.ok(imported.every(({ roomNumber }) => !roomNumber));
        const inventoryApi = readersApi + '/inventory';
        const inventoryIngress = api + '/internal/kantech/inventory';
        assert.equal((await request(inventoryApi)).status, 401);
        assert.equal((await request(inventoryApi, { headers: lecturer })).status, 403);
        assert.equal((await request(inventoryIngress, { headers, json: [] })).status, 401);
        assert.equal((await request(inventoryIngress, { headers: service, json: [{ id: '49888', state: 'locked' }] })).status, 400);
        const inventory = await waitFor('SmartService inventory over HTTP', async () => {
            const response = await request(inventoryApi, { headers });
            const snapshot = response.ok && await response.json();
            return snapshot?.checkedAt && snapshot;
        });
        assert.deepEqual(inventory.readers.find(({ id }) => id === '49888'), {
            id: '49888', label: 'Czytnik zapasowy', state: 'offline',
        });
        run(['dist/attendance/configure.js', join(fixtures, 'assignments.json')], common);
        const live = async () => {
            const response = await request(api + '/api/kantech/events', { headers });
            if (!response.ok) throw new Error('Cannot read monitor');
            return response.json();
        };
        const list = (id, credentials = headers) => request(api + '/api/attendance/list?lesson_id=' + id, { headers: credentials });
        await emit('WISYNC_1', at(-172_800));
        await waitFor('visible observation', async () => (await live()).events.some((event) => event.outcome === 'observed'));
        assert.equal((await list(9001)).status, 404);
        assert.equal((await request(api + '/api/kantech/events')).status, 401);
        assert.equal((await request(api + '/api/kantech/events', { headers: student })).status, 403);
        assert.equal((await request(api + '/api/kantech/events', { json: {} })).status, 401);
        assert.equal((await request(api + '/internal/kantech', { json: {} })).status, 401);
        const root = await authenticate(common.ROOT_ADMIN_LOGIN, common.ROOT_ADMIN_PASSWORD);
        assert.equal((await request(api + '/api/kantech/events', { headers: root })).status, 403);
        assert.equal((await request(api + '/api/kantech/events', { headers: root, json: {} })).status, 403);
        const authenticatedLecturer = await authenticate('lecturer-two');
        assert.equal((await request(api + '/api/kantech/events', { headers: authenticatedLecturer })).status, 403);
        assert.equal((await request(api + '/api/kantech/events', { headers: service, json: {} })).status, 401);
        const newReader = { id: '49999', label: 'Czytnik dodany ręcznie' };
        assert.equal((await request(readersApi, { headers: authenticatedLecturer, json: newReader })).status, 403);
        assert.equal((await request(readersApi, { headers, json: newReader })).status, 404);
        assert.equal((await request(readersApi + '/setup', { headers, json: {} })).status, 404);
        const bearer = { Authorization: 'Bearer ' + headers.Cookie.slice('jwt='.length) };
        assert.equal((await request(api + '/api/kantech/events', {
            headers: bearer, json: { readerId: '49920', alias: 'WISYNC_2', occurredAt: at(-100), granted: true },
        })).status, 204);
        const filtered = await (await request(api + '/api/kantech/events?readerId=49920&limit=1', { headers })).json();
        assert.equal(filtered.events.length, 1);
        assert.equal(filtered.events[0].readerId, '49920');
        const dev = api + '/api/kantech/dev';
        assert.equal((await request(dev)).status, 401);
        assert.equal((await request(dev, { headers: authenticatedLecturer })).status, 403);
        assert.equal((await request(api + '/api/kantech/events', {
            headers, json: { readerId: '49920', alias: 'wi_sync12', occurredAt: at(-95), granted: true },
        })).status, 204);
        const observed = await (await request(dev, { headers })).json();
        assert.ok(observed.observed.some((item) => item.alias === 'wi_sync12' && item.canonicalAlias === 'WISYNC_12'));
        const recentEvents = (await live()).events;
        assert.ok(recentEvents.some((item) => item.label === 'wi_sync12'));
        assert.ok(recentEvents.every((item) => !('sourceAlias' in item)));
        const mapping = await request(dev + '/cards', {
            headers, json: { alias: 'wi_sync12', role: 'participant', target: '654321' },
        });
        assert.equal(mapping.status, 200);
        assert.equal((await mapping.json()).album, '654321');
        const edit = await request(dev + '/cards', {
            headers, json: { alias: 'WISYNC_12', role: 'participant', target: 'fixture-visitor', name: 'Gość testowy' },
        });
        assert.equal(edit.status, 200);
        assert.equal((await edit.json()).name, 'Gość testowy');
        const simulate = async (alias, readerId = '49920') => (await request(dev + '/scans', {
            headers, json: { readerId, alias, source: 'demo' },
        })).json();
        assert.equal((await simulate('WI_SYNC1'))[0].outcome, 'opened');
        const visitor = (await simulate('wi_sync12'))[0];
        assert.equal(visitor.outcome, 'recorded');
        assert.equal(visitor.label, 'Gość testowy');
        assert.equal((await simulate('WISYNC_2'))[0].outcome, 'recorded');
        assert.equal((await simulate('WISYNC_1'))[0].outcome, 'repeat_tap');
        assert.equal((await simulate('WISYNC_1', '49922'))[0].outcome, 'closed');
        assert.equal((await list('demo')).status, 404);
        const plan = await (await request(dev + '/schedule?teacherId=test-teacher', { headers })).json();
        assert.ok([...plan.current, ...plan.upcoming].some((item) => item.id === '9001'));
        assert.equal((await request(dev + '/scans', { headers, method: 'DELETE' })).status, 204);
        assert.equal((await (await request(dev, { headers })).json()).simulated.length, 0);
        const upcoming = [...plan.current, ...plan.upcoming].find(({ id }) => id === '9001');
        const simulatePlan = async (alias, readerId) => (await request(dev + '/scans', {
            headers, json: { readerId, deviceId: 'RCP-04@01.04', alias, source: 'live' },
        })).json();
        const previewUrl = api + '/api/attendance/list?' + new URLSearchParams({
            lesson_id: upcoming.id, from: upcoming.start, teacher: 'Testowy Prowadzący',
        });
        assert.equal((await simulatePlan('WISYNC_1', '49701'))[0].outcome, 'opened');
        const studentMapping = await request(dev + '/cards', {
            headers, json: { alias: 'WISYNC_25', role: 'participant', target: 'z012345', name: 'Inna etykieta' },
        });
        assert.equal(studentMapping.status, 200);
        const studentCard = await studentMapping.json();
        assert.equal(studentCard.login, 's012345');
        assert.equal(studentCard.album, '012345');
        assert.equal((await simulatePlan('z012345@zut.edu.pl', '49702'))[0].outcome, 'recorded');
        assert.equal((await simulatePlan('WISYNC_25', '49702'))[0].outcome, 'repeat_tap');
        const previewList = await (await request(previewUrl, { headers })).json();
        assert.equal(previewList.simulated, true);
        assert.equal(previewList.sessionId, null);
        assert.equal(previewList.lessonStart, upcoming.start);
        assert.equal(previewList.lessonEnd, upcoming.end);
        assert.equal(previewList.status, 'open');
        assert.deepEqual(previewList.students.map(({ username, givenName, surname, albumNumber }) =>
            [username, givenName, surname, albumNumber]), [['s012345', 'Marta', 'Świątek', '012345']]);
        assert.equal((await request(previewUrl + '&session_id=987654', { headers })).status, 404);
        assert.equal((await request(previewUrl, { headers: root })).status, 404);
        assert.equal((await list(9001)).status, 404);
        assert.equal((await simulatePlan('WISYNC_1', '49702'))[0].outcome, 'closed');
        assert.equal((await (await request(previewUrl, { headers })).json()).status, 'closed');
        assert.equal((await request(dev + '/scans', { headers, method: 'DELETE' })).status, 204);
        assert.equal((await request(previewUrl, { headers })).status, 404);
        console.log('Observation mode, real login, admin-only monitor and worker authentication passed.');
        await Promise.all([stop(server), stop(worker)]);

        const event = (id, start, end, roomNumber = '201', students) => ({
            teacher: 'test-teacher', id, title: 'Fixture ' + id, room: 'TEST ' + roomNumber,
            _building_id: 'TEST', _room_number: roomNumber, start: at(start), end: at(end), students,
        });
        assert.ok((await request(simulator + '/test/schedule', {
            json: [event(9000, -10_800, -8_100, '201', ['123456', '654321']),
                event(9001, -600, 2_100, '201', ['123456']), event(9002, 300, 2_400, '202', ['654321']),
                event(9003, 600, 2_700, '202', ['654321'])],
        })).ok);
        const studentSchedule = await request(simulator + '/schedule_student.php?number=123456');
        assert.deepEqual((await studentSchedule.json()).filter((item) => item?.id).map(({ id }) => id), [9000, 9001]);
        const otherStudentSchedule = await request(simulator + '/schedule_student.php?number=654321');
        assert.deepEqual((await otherStudentSchedule.json()).filter((item) => item?.id).map(({ id }) => id), [9000, 9002, 9003]);
        await request(simulator + '/test/availability', { json: { schedule: false } });
        server = startBackend('attendance');
        worker = launch('dist/attendance/worker.js', buttons.worker);
        headers = await authenticate();
        const settingsUrl = api + '/api/kantech/settings';
        assert.equal((await (await request(settingsUrl, { headers })).json()).attendanceOpenMinutes, 15);
        assert.equal((await request(settingsUrl, {
            headers, method: 'PUT', json: { attendanceOpenMinutes: 30 },
        })).status, 200);
        await emit('WISYNC_1', at(-2_402));
        await waitFor('ungrouped entry cannot start a list', async () => (await live()).events.some(
            ({ readerId, occurredAt, outcome }) => readerId === '49919' && occurredAt === at(-2_402) && outcome === 'reader_without_group'));
        assert.equal((await list(9001)).status, 404);
        const groupsUrl = readersApi + '/groups';
        const fixturePairs = [['49919', '49921'], ['49920', '49922']];
        const fixtureDevices = fixturePairs.map((ids, index) => ({
            id: 'RCP-' + (21 + index) + '@01.0' + (index + 1),
            readers: ids.map((id, port) => ({ id, role: port === 0 ? 'ENTRY' : 'EXIT' })),
        }));
        const supplementalDoors = fixturePairs.flatMap((ids, index) => ids.map((id, port) => ({
            id, label: `(01.0${index + 1}.${port + 1}) RCP${index + 21}-Test${port === 1 ? ' - Exit' : ''}`,
            state: 'online',
        })));
        assert.equal((await request(inventoryIngress, {
            headers: service, json: [
                ...inventory.readers.filter(({ id }) => !fixturePairs.flat().includes(id)),
                ...supplementalDoors,
            ],
        })).status, 204);
        const fixtureGroups = [];
        for (const device of fixtureDevices) {
            const response = await request(groupsUrl, { headers, json: { name: device.id, devices: [device] } });
            assert.equal(response.status, 201);
            fixtureGroups.push((await response.json()).id);
        }
        await emit('WISYNC_1', at(-2_401));
        await emit('WISYNC_1', at(-2_400));
        await emit('WISYNC_2', at(-400));
        await emit('WISYNC_2', at(-400));
        await emit('WISYNC_3', at(-60));
        await emit('WISYNC_2', at(-1_900), '49920');
        await emit('WISYNC_999', at(-50));
        await waitFor('queued lookup', async () => (await live()).events.some((item) => item.outcome === 'pending'));
        assert.equal((await list(9001)).status, 404);
        await request(simulator + '/test/availability', { json: { schedule: true } });
        const opened = await waitFor('recovered schedule and membership', async () => {
            const response = await list(9001);
            if (!response.ok) return;
            const value = await response.json();
            return value.totalPresent === 2 ? value : undefined;
        }, 25_000);
        assert.equal(opened.status, 'open');
        assert.equal(opened.openedAt, at(-2_400));
        assert.equal(opened.totalScans, 2);
        assert.equal((await list(9001, lecturer)).status, 404);
        assert.equal((await list(9001, student)).status, 403);
        assert.equal((await request(api + '/api/attendance/sessions/' + opened.sessionId + '/close', {
            json: {}, headers: lecturer,
        })).status, 404);
        assert.ok((await live()).events.some((item) => item.outcome === 'unknown_card' && item.label === 'WISYNC_999'));
        console.log('30-minute boundary, recovery after schedule failure, isolation by reader, deduplication and owner access passed.');

        await emit('WISYNC_1', at(-120));
        await emit('WISYNC_1', at(-110), '49922');
        await emit('WISYNC_2', at(-100), '49921');
        await waitFor('repeated student tap on the exit does not duplicate attendance', async () => (await live()).events.some(
            (item) => item.readerId === '49921' && item.label === 'WISYNC_2' && item.outcome === 'repeat_tap'));
        assert.equal((await (await list(9001)).json()).status, 'open');
        await emit('WISYNC_1', at(-90), '49921');
        await waitFor('late closing tap corrects membership', async () => {
            const value = await (await list(9001)).json();
            return value.status === 'closed' && value.totalPresent === 1;
        });
        await emit('WISYNC_3', at(-200));
        await waitFor('late participant restored within window', async () => {
            const value = await (await list(9001)).json();
            return value.status === 'closed' && value.totalPresent === 2 && value.students.some((member) => member.username === 'guest-test');
        });
        await emit('WISYNC_1', at(-10_790));
        await emit('WISYNC_2', at(-10_775));
        await emit('WISYNC_1', at(-10_000), '49921');
        const historical = await waitFor('closed historical occurrence', async () => {
            const response = await list(9000);
            if (response.ok) {
                const value = await response.json();
                if (value.status === 'closed' && value.totalPresent === 1) return value;
            }
        });
        assert.equal(historical.status, 'closed');
        assert.equal(historical.closedAt, at(-10_000));
        assert.equal(historical.totalPresent, 1);
        assert.equal((await (await list(9001)).json()).sessionId, opened.sessionId);
        await stop(worker);
        worker = launch('dist/attendance/worker.js', buttons.worker);
        await delay(1_600);
        assert.equal((await (await list(9001)).json()).totalScans, 2);
        console.log('Late scans, paired-reader close, separate history and worker restart passed.');

        assert.ok((await request(simulator + '/test/schedule', {
            json: [event(9002, 300, 2_400, '202'), event(9003, 600, 2_700, '202')],
        })).ok);
        await emit('WISYNC_1', at(-70), '49920');
        await emit('WISYNC_3', at(-40), '49920');
        const pending = await waitFor('ambiguous choices', async () => {
            const values = await (await request(api + '/api/attendance/pending', { headers })).json();
            return values.find((item) => item.choices.length === 2);
        });
        const key = pending.choices.find((item) => item.id === '9003').key;
        const choose = '/api/attendance/pending/' + pending.id + '/choose';
        assert.equal((await request(api + choose, { headers: lecturer, json: { key } })).status, 404);
        const choice = await request(api + choose, { headers, json: { key } });
        assert.equal(choice.status, 200);
        assert.equal((await choice.json()).outcome, 'opened');
        const chosen = await (await list(9003)).json();
        assert.equal(chosen.totalPresent, 1);
        assert.equal((await list(9002)).status, 404);
        console.log('Lecturer choice and replay of buffered participants passed.');

        const tablet = await request(api + '/api/devices', {
            headers, json: { deviceId: randomUUID(), deviceClassroom: 'TEST 201' },
        });
        assert.equal(tablet.status, 201);
        const { id: tabletId } = await tablet.json();
        assert.equal((await request(api + '/api/devices/' + tabletId, {
            headers, method: 'PUT', json: { status: 'ACTIVE' },
        })).status, 204);
        assert.equal((await request(settingsUrl, {
            headers, method: 'PUT', json: { attendanceOpenMinutes: 15 },
        })).status, 200);
        await browserSmoke(api, simulator, ldapPassword, directory, previewList.students);
        await emit('WISYNC_1', at(-25), '49922');
        await waitFor('close chosen lesson through its exit', async () => (await (await list(9003)).json()).status === 'closed');
        const count = await (await request(api + '/status')).json();
        assert.ok(count.total >= 1);
        const upload = await request(api + '/api/devices/priority-messages/upload', {
            headers, json: {
                fileName: 'fixture.png', mimeType: 'image/png',
                contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
            },
        });
        assert.equal(upload.status, 201);
        const file = await upload.json();
        assert.ok((await request(api + file.imageUrl)).ok);
        console.log('Tablet and upload regression checks passed.');

        const audit = api + '/api/audit';
        const retention = audit + '/retention';
        const events = async (query = '') => {
            const response = await request(audit + query, { headers });
            assert.equal(response.status, 200);
            return response.json();
        };
        assert.equal((await request(audit)).status, 401);
        assert.equal((await request(audit, { headers: authenticatedLecturer })).status, 403);
        assert.equal((await request(retention, { method: 'PUT', json: { days: 7 }, headers: authenticatedLecturer })).status, 403);
        assert.equal((await request(audit + '?limit=201', { headers })).status, 400);
        assert.equal((await request(retention, { method: 'PUT', json: { days: 0 }, headers })).status, 400);
        await waitFor('tablet creation in audit', async () => (await events('?category=TABLETS')).entries.some(
            ({ actor, action, target }) => actor === 'pilot-admin' && action === 'Dodano tablet' && target === 'TEST 201'));
        const first = await events('?limit=1');
        assert.equal(first.retentionDays, 30);
        assert.equal(first.entries.length, 1);
        assert.equal(first.nextBefore, first.entries[0].id);
        const older = await events('?limit=1&before=' + first.nextBefore);
        assert.ok(older.entries[0].id < first.entries[0].id);
        assert.ok((await events('?category=AUTH&query=PILOT-ADMIN')).entries.some(({ action }) => action === 'Zalogowano się'));
        assert.deepEqual((await events('?query=%25')).entries, []);

        assert.equal((await request(api + '/api/auth/logout', { method: 'POST', headers: authenticatedLecturer })).status, 200);
        const beforeScan = await waitFor('logout in audit', async () => {
            const { entries } = await events('?limit=1');
            return entries[0]?.actor === 'lecturer-two' && entries[0].action === 'Wylogowano się' && entries[0].id;
        });
        await emit('WISYNC_2', at(-172_799), '49920');
        await waitFor('test card scan in Kantech only', async () => (await live()).events.some(
            ({ readerId, occurredAt }) => readerId === '49920' && new Date(occurredAt).toISOString() === at(-172_799)));
        assert.equal((await events('?limit=1')).entries[0].id, beforeScan);

        const auditSql = new Client({ connectionString: database.href });
        await auditSql.connect();
        try {
            await auditSql.query(`INSERT INTO "AuditEvent" ("occurredAt", category, actor, action)
                VALUES (NOW() - INTERVAL '10 days', 'ADMIN', 'fixture', 'aged fixture')`);
            assert.equal((await events('?query=aged+fixture')).entries.length, 1);
            const saved = await request(retention, { method: 'PUT', headers, json: { days: 7 } });
            assert.equal(saved.status, 200);
            assert.deepEqual(await saved.json(), { retentionDays: 7, removed: 1 });
            const retained = await auditSql.query('SELECT id FROM "AuditEvent" WHERE actor = $1', ['fixture']);
            assert.equal(retained.rowCount, 0);
            assert.ok((await events('?category=ADMIN')).entries.some(({ action, target }) =>
                action === 'Zmieniono okres przechowywania logów' && target === '30 → 7 dni'));
        } finally {
            await auditSql.end();
        }
        console.log('Audit access, useful events, pagination, scan exclusion and automatic retention passed.');

        await Promise.all([stop(server), stop(worker)]);
        const workerPassword = secret();
        // The role name and password contain only generated hexadecimal characters and fixed prefixes.
        await sql.query(`CREATE ROLE ${workerRole} LOGIN PASSWORD '${workerPassword}'`);
        workerRoleCreated = true;
        const directUrl = new URL(database.href);
        directUrl.username = workerRole;
        directUrl.password = workerPassword;
        const readingsSql = new Client({ connectionString: database.href });
        await readingsSql.connect();
        try {
            await readingsSql.query(`
                GRANT USAGE ON SCHEMA public TO ${workerRole};
                GRANT SELECT (id) ON "AttendanceReader" TO ${workerRole};
                GRANT INSERT ON "KantechEvent" TO ${workerRole};
                GRANT SELECT, INSERT, UPDATE ON "KantechReaderStatus" TO ${workerRole};
                GRANT SELECT, INSERT, UPDATE ON "KantechInventory" TO ${workerRole};
                GRANT SELECT ON "KantechCaptureSettings" TO ${workerRole};
            `);
            await readingsSql.query('DELETE FROM "KantechInventory"');
            await readingsSql.query(`INSERT INTO ldap_users (username, display_name, given_name, surname, title)
                VALUES ($1, $2, $3, $4, 'teacher')`, ['alandz', 'Łądź Alicja', 'Alicja', 'Łądź']);
            assert.ok((await request(simulator + '/test/schedule', {
                json: [
                    { ...event(9100, -30, 2_100, '201', ['054321']), teacher: 'test-accented', group_name: 'L7' },
                    { ...event(9200, -20, 2_100, '202', ['23465']), teacher: 'Żółć Jan', imie: 'Jan', nazwisko: 'Żółć' },
                ],
            })).ok);
            await emit('alandz@zut.edu.pl', at(-12));
            await emit('s054321', at(-10));
            await emit('S054321', at(-5));
            await emit('n54321', at(-4));
            await emit('jzolc@wi.zut.edu.pl', at(-11), '49920');
            await emit('s23465', at(-9), '49920');
            const unassignedAlias = 'WISYNC_8722';
            await emit(unassignedAlias, at(-8));
            const launchDirectWorker = () => launch('dist/attendance/worker.js', {
                ...buttons.worker, KANTECH_TRANSPORT: 'postgres', KANTECH_MODE: 'attendance',
                KANTECH_DATABASE_URL: directUrl.href, KANTECH_REPORT_URL: '', WORKER_SECRET_TOKEN: '', DATABASE_URL: '',
            });
            const rawReadings = () => readingsSql.query('SELECT id, outcome, "captureMode" FROM "KantechReadings" WHERE alias = $1',
                [unassignedAlias]);
            worker = launchDirectWorker();
            const directInventory = await waitFor('SmartService inventory over SQL with PlanQR API stopped', async () => {
                const { rows } = await readingsSql.query('SELECT readers FROM "KantechInventory" WHERE id = 1');
                return rows[0]?.readers;
            });
            assert.ok(directInventory.some(({ id, state }) => id === '49888' && state === 'offline'));
            const raw = await waitFor('raw SQL reading with PlanQR API stopped', async () => (await rawReadings()).rows[0]);
            assert.equal(raw.outcome, 'received');
            assert.equal(raw.captureMode, 'attendance');
            const checked = await readingsSql.query('SELECT "checkedAt" FROM "KantechReaderStatus" WHERE "readerId" = $1', ['49919']);
            const beforeWorkerRestart = checked.rows[0].checkedAt;
            await stop(worker);
            worker = launchDirectWorker();
            await waitFor('DB worker replay and new heartbeat', async () => {
                const { rows } = await readingsSql.query('SELECT "checkedAt" FROM "KantechReaderStatus" WHERE "readerId" = $1', ['49919']);
                return rows[0]?.checkedAt > beforeWorkerRestart;
            });
            assert.equal((await rawReadings()).rowCount, 1);

            server = startBackend('attendance');
            headers = await authenticate();
            const ownerHeaders = credentials('alandz', 'teacher');
            const session = await waitFor('queued attendance for accented lecturer after backend restart', async () => {
                const response = await list(9100, ownerHeaders);
                if (!response.ok) return;
                const value = await response.json();
                if (value.totalPresent === 1) return value;
            });
            assert.equal(session.group, 'L7');
            assert.equal(session.room, 'TEST 201');
            assert.equal(session.lecturerDisplayName, 'Łądź Alicja');
            assert.equal(session.students[0].username, 's054321');
            assert.equal(session.students[0].albumNumber, '054321');
            assert.equal(session.students[0].givenName, 'Óla');
            assert.equal(session.students[0].surname, 'Kęsik');
            assert.equal(session.totalScans, 1);
            const preview = api + '/api/attendance/list?lesson_id=9100&teacher=' + encodeURIComponent('Łądź Alicja');
            assert.equal((await request(preview, { headers })).status, 200);
            assert.equal((await request(preview, { headers: lecturer })).status, 403);
            assert.equal((await request(groupsUrl + '/' + fixtureGroups[0], { method: 'DELETE', headers })).status, 409);
            const fallbackHeaders = credentials('jzolc', 'teacher');
            const fallback = await waitFor('Plan ZUT directory resolves Żółć without a cached LDAP profile', async () => {
                const response = await list(9200, fallbackHeaders);
                if (!response.ok) return;
                const value = await response.json();
                if (value.totalPresent === 1) return value;
            });
            assert.equal(fallback.lecturerDisplayName, 'Żółć Jan');
            assert.equal(fallback.students[0].username, 's23465');
            await emit('alandz', at(-3), '49921');
            await emit('jzolc', at(-2), '49922');
            await waitFor('lecturer login closes the list at its paired exit', async () =>
                (await (await list(9100, ownerHeaders)).json()).status === 'closed');
            await waitFor('close the second paired room', async () =>
                (await (await list(9200, fallbackHeaders)).json()).status === 'closed');
            const classified = (await rawReadings()).rows[0];
            assert.equal(classified.outcome, 'unknown_card');
            assert.ok((await live()).events.some(({ key, label, outcome }) =>
                key === raw.id && label === unassignedAlias && outcome === classified.outcome));
            assert.ok((await live()).events.some(({ label, outcome }) => label === 'n54321' && outcome === 'unknown_card'));
        } finally {
            await readingsSql.end();
        }
        console.log('Restricted PostgreSQL worker, SQL readings during API downtime, deduplication and attendance recovery passed.');

        const singleReader = { id: '49701' };
        const single = await request(groupsUrl, { headers, json: { name: 'Czytnik dwukierunkowy w grupie', devices: [{
            id: 'RCP-04@01.04', readers: [{ id: singleReader.id, role: 'BOTH' }, { id: '49702', role: 'EXIT' }],
        }] } });
        assert.equal(single.status, 201);
        const singleGroup = await single.json();
        assert.ok((await request(simulator + '/test/schedule', { json: [event(9300, -300, 2_100, '403', ['012388'])] })).ok);
        await emit('WISYNC_1', at(-100), singleReader.id);
        await emit('s012388', at(-95), singleReader.id);
        await emit('WISYNC_1', at(-41), singleReader.id);
        await waitFor('single reader refuses to close after 59 seconds', async () =>
            (await live()).events.some(({ readerId, outcome }) => readerId === singleReader.id && outcome === 'close_too_soon'));
        const singleList = await waitFor('student timetable resolves for the bidirectional reader', async () => {
            const value = await (await list(9300)).json();
            return value.totalPresent === 1 && value;
        });
        assert.equal(singleList.status, 'open');
        assert.equal(singleList.exitReaderId, singleReader.id);
        await emit('WISYNC_1', at(-40), singleReader.id);
        const singleClosed = await waitFor('single reader closes at 60 seconds', async () => {
            const snapshot = await (await list(9300)).json();
            return snapshot.status === 'closed' ? snapshot : undefined;
        });
        assert.equal(singleClosed.closedAt, at(-40));
        assert.equal(singleClosed.students[0].username, 's012388');
        assert.equal(singleClosed.students[0].albumNumber, '012388');
        assert.equal((await request(groupsUrl + '/' + singleGroup.id, { method: 'DELETE', headers })).status, 204);
        console.log('Group configuration and bidirectional reader closing threshold passed.');

        assert.equal((await request(groupsUrl)).status, 401);
        assert.equal((await request(groupsUrl, { headers: lecturer })).status, 403);
        const groupSnapshot = await (await request(groupsUrl, { headers })).json();
        const devices = groupSnapshot.devices.map(({ id, readers }) => ({
            id, readers: readers.map(({ id, label }) => ({ id, role: /Exit$/.test(label) ? 'EXIT' : 'ENTRY' })),
        }));
        assert.deepEqual(devices.map(({ id }) => id), ['RCP-04@01.04', 'RCP-05@01.05']);
        const nameOfGroup = 'Sala testowa RCP';
        const group = await request(groupsUrl, { headers, json: { name: nameOfGroup, devices: devices.slice(0, 1) } });
        assert.equal(group.status, 201);
        const { id: groupId } = await group.json();
        assert.equal((await request(groupsUrl, { headers, json: { id: groupId, name: nameOfGroup, devices } })).status, 200);
        assert.equal((await request(groupsUrl, { headers, json: { name: 'Duplikat', devices: devices.slice(1) } })).status, 409);
        assert.equal((await request(readersApi + '/49701', { method: 'DELETE', headers })).status, 404);

        assert.ok((await request(simulator + '/test/schedule', { json: [event(9450, -650, 2_100, '201', ['123456'])] })).ok);
        await emit('WISYNC_1', at(-500), '49701');
        await emit('s123456', at(-490), '49702');
        await emit('WISYNC_2', at(-485), '49703');
        await emit('WISYNC_4', at(-480), '49704');
        const groupList = await waitFor('two RCP units share a list and a lecturer can join through an exit', async () => {
            const response = await list(9450);
            if (!response.ok) return;
            const value = await response.json();
            return value.totalPresent === 2 && value;
        });
        assert.equal(groupList.readerGroup, true);
        assert.equal(groupList.status, 'open');
        assert.equal(groupList.doorId, '49701');
        assert.deepEqual(groupList.students.map(({ username, givenName, surname, albumNumber }) =>
            [username, givenName, surname, albumNumber]), [['s123456', 'Łucja', 'Żak', '123456'], ['lecturer-two', 'Testowy', 'Drugi', '']]);
        assert.equal((await request(groupsUrl + '/' + groupId, { method: 'DELETE', headers })).status, 409);
        await emit('WISYNC_1', at(-460), '49703');
        await emit('WISYNC_1', at(-450), '49704');
        const groupClosed = await waitFor('opening lecturer closes at the other RCP exit', async () => {
            const value = await (await list(9450)).json();
            return value.status === 'closed' && value;
        });
        assert.equal(groupClosed.closedAt, at(-450));
        assert.equal(groupClosed.totalPresent, 2);
        const campusDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw', dateStyle: 'short' })
            .format(new Date(at(-490)));
        const eventFilters = new URLSearchParams({
            deviceId: 'RCP-04@01.04', readerId: '49702', search: 'S123456',
            from: campusDay, to: campusDay, outcome: 'recorded', limit: '1',
        });
        const eventUrl = api + '/api/kantech/events?';
        const filteredReadings = await (await request(eventUrl + eventFilters, { headers })).json();
        assert.deepEqual(filteredReadings.events.map(({ label, deviceId, readerId, role }) =>
            [label, deviceId, readerId, role]), [['s123456', 'RCP-04@01.04', '49702', 'EXIT']]);
        eventFilters.set('deviceId', 'RCP-05@01.05');
        assert.deepEqual((await (await request(eventUrl + eventFilters, { headers })).json()).events, []);
        assert.equal((await request(eventUrl + 'from=2026-03-30&to=2026-03-29', { headers })).status, 400);

        assert.ok((await request(simulator + '/test/schedule', { json: [event(9451, -360, 1_690, '201', ['50001'])] })).ok);
        await emit('WISYNC_1', at(-350), '49703');
        await emit('s50001', at(-111), '49704');
        await emit('s22222', at(-110), '49701');
        await emit('WISYNC_1', at(-95), '49701');
        const expired = await waitFor('attendance stops at the automatic deadline', async () => {
            const response = await list(9451);
            if (!response.ok) return;
            const value = await response.json();
            return value.status === 'closed' && value.totalPresent === 1 && value;
        });
        assert.equal(expired.closedAt, at(-110));
        assert.deepEqual(expired.students.map(({ username }) => username), ['s50001']);
        assert.ok((await live()).events.some(({ label, outcome }) => label === 's22222' && outcome === 'no_session'));

        const saveCutoff = (attendanceCutoffMinutes, authorized = headers) =>
            request(settingsUrl, { method: 'PUT', json: { attendanceCutoffMinutes }, headers: authorized });
        assert.equal((await request(settingsUrl)).status, 401);
        assert.equal((await request(settingsUrl, { headers: lecturer })).status, 403);
        assert.equal((await saveCutoff(25, {})).status, 401);
        assert.equal((await saveCutoff(25, lecturer)).status, 403);
        for (const invalid of [10, 26, 80, '25']) assert.equal((await saveCutoff(invalid)).status, 400);
        assert.equal((await saveCutoff(25)).status, 200);
        assert.ok((await request(simulator + '/test/schedule', { json: [event(9452, -200, 1_480, '201', ['50002'])] })).ok);
        await emit('WISYNC_1', at(-80), '49703');
        await waitFor('lecturer opens in the new five-minute window', async () => (await list(9452)).ok);
        assert.equal((await saveCutoff(75)).status, 200);
        await emit('s50002', at(-40), '49704');
        await emit('s22222', at(-20), '49701');
        const previousDeadline = await waitFor('changing the limit preserves the earlier session deadline', async () => {
            const value = await (await list(9452)).json();
            return value.status === 'closed' && value.totalPresent === 1 && value;
        });
        assert.equal(previousDeadline.closedAt, at(-20));
        assert.deepEqual(previousDeadline.students.map(({ username }) => username), ['s50002']);
        await waitFor('tap at the configured deadline is excluded', async () =>
            (await live()).events.some(({ label, outcome, occurredAt }) =>
                label === 's22222' && outcome === 'no_session' && occurredAt === at(-20)));

        const manualNow = Date.now();
        const manualLesson = (id, beginsInMinutes, endsInMinutes, students = []) => ({
            ...event(id, 0, 0, '201', students),
            start: new Date(manualNow + beginsInMinutes * 60_000).toISOString(),
            end: new Date(manualNow + endsInMinutes * 60_000).toISOString(),
        });
        const manual = manualLesson(9460, 2, 120, ['68001']);
        const tooEarly = manualLesson(9461, 25, 135);
        const afterCutoff = manualLesson(9462, -60, 30);
        const competing = manualLesson(9463, 5, 120);
        assert.ok((await request(simulator + '/test/schedule', { json: [manual, tooEarly, afterCutoff, competing] })).ok);
        const openingOptions = api + '/api/attendance/opening-options';
        assert.equal((await request(openingOptions)).status, 401);
        assert.equal((await request(openingOptions, { headers: student })).status, 403);
        const ownOptions = await (await request(openingOptions, { headers: lecturer })).json();
        assert.equal(ownOptions.attendanceCutoffMinutes, 75);
        assert.ok(ownOptions.readerGroups.some(({ id }) => id === groupId));
        const sessionsUrl = api + '/api/attendance/sessions';
        const openManual = (lesson, authorized = headers, selectedGroup = groupId) => request(sessionsUrl, {
            headers: authorized, json: { lessonId: String(lesson.id), lessonStart: lesson.start, readerGroupId: selectedGroup },
        });
        assert.equal((await openManual(manual, {})).status, 401);
        assert.equal((await openManual(manual, student)).status, 403);
        assert.equal((await openManual(manual, lecturer)).status, 404);
        assert.equal((await openManual(tooEarly)).status, 409);
        assert.equal((await openManual(afterCutoff)).status, 409);
        const attempts = await Promise.all([openManual(manual), openManual(manual)]);
        assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 201]);
        const manualList = await attempts[0].json();
        assert.equal((await attempts[1].json()).sessionId, manualList.sessionId);
        assert.equal(manualList.readerGroup, true);
        const groupOffline = (options) => options.readerGroups.find(({ id }) => id === groupId).readersOffline;
        assert.equal(groupOffline(ownOptions), false);
        await waitFor('open list reports connected readers', async () => (await (await list(9460)).json()).readersOffline === false);
        const displays = api + '/api/kantech/displays';
        const createdDisplay = await request(displays, { headers, json: { name: 'Wyświetlacz testowy', readerIds: ['49701'] } });
        assert.equal(createdDisplay.status, 201);
        const { display: readerDisplay, token: displayToken } = await createdDisplay.json();
        const displayFeed = async () => (await request(api + '/api/reader-displays/feed', {
            headers: { Authorization: 'Bearer ' + displayToken },
        })).json();
        assert.equal((await displayFeed()).warning, null);
        try {
            assert.ok((await request(simulator + '/test/availability', { json: { reader: false } })).ok);
            await waitFor('open list warns while SmartService is down', async () =>
                (await (await list(9460)).json()).readersOffline === true, 30_000);
            assert.equal(groupOffline(await (await request(openingOptions, { headers: lecturer })).json()), true);
            assert.match((await displayFeed()).warning, /nie łączy się z systemem obecności/);
            assert.match((await (await request(displays + '/' + readerDisplay.id + '/feed', { headers })).json()).warning,
                /nie łączy się z systemem obecności/);
        } finally {
            assert.ok((await request(simulator + '/test/availability', { json: { reader: true } })).ok);
        }
        await waitFor('reader warning clears once SmartService answers again', async () =>
            (await (await list(9460)).json()).readersOffline === false && (await displayFeed()).warning === null, 30_000);
        assert.ok((await request(displays + '/' + readerDisplay.id, { headers, method: 'DELETE' })).ok);
        assert.equal((await openManual(competing)).status, 409);
        const scanNow = () => new Date(Math.ceil(Date.now() / 1000) * 1000).toISOString();
        await emit('z68001', scanNow(), '49704');
        await waitFor('student card joins the list opened from the lecturer panel', async () => {
            const value = await (await list(9460)).json();
            return value.students.some(({ username }) => username === 's68001');
        });
        await emit('s68001', scanNow(), '49701');
        await waitFor('s and z card logins are deduplicated across readers', async () =>
            (await live()).events.some(({ label, outcome }) => label === 's68001' && outcome === 'repeat_tap'));
        const closeManual = (authorized) => request(sessionsUrl + '/' + manualList.sessionId + '/close', {
            headers: authorized, method: 'POST',
        });
        assert.equal((await closeManual(lecturer)).status, 404);
        const closedManually = await (await closeManual(headers)).json();
        assert.equal(closedManually.status, 'closed');
        assert.deepEqual(closedManually.students.map(({ username }) => username), ['s68001']);
        const previewParams = new URLSearchParams({ lesson_id: '9460', from: manual.start, teacher: 'Prowa' });
        const previewAttendance = api + '/api/attendance/list?' + previewParams;
        const shortNamePreview = await request(previewAttendance, { headers });
        assert.equal(shortNamePreview.status, 200);
        assert.equal((await shortNamePreview.json()).sessionId, manualList.sessionId);
        assert.equal((await request(previewAttendance, { headers: lecturer })).status, 403);

        const oldSentList = new Client({ connectionString: database.href });
        await oldSentList.connect();
        try {
            await oldSentList.query('UPDATE "AttendanceSession" SET "sentAt" = now() WHERE id = $1', [manualList.sessionId]);
        } finally {
            await oldSentList.end();
        }
        assert.equal((await (await list(9460)).json()).status, 'closed');
        const tooSoon = await openManual(manual, headers, null);
        assert.equal(tooSoon.status, 409);
        assert.equal((await tooSoon.json()).message, 'Listę można ponownie otworzyć minutę po jej zamknięciu.');
        await reopenCooldown(closedManually.closedAt);
        const reopened = await (await openManual(manual, headers, null)).json();
        assert.equal(reopened.sessionId, manualList.sessionId);
        assert.equal(reopened.status, 'open');
        assert.equal(reopened.readerGroup, true);
        assert.deepEqual(reopened.students.map(({ username }) => username), ['s68001']);
        const closedAgain = await (await closeManual(headers)).json();
        assert.equal(closedAgain.status, 'closed');
        assert.ok((await request(simulator + '/test/schedule', { json: [manual] })).ok);
        // SmartService reports whole seconds, so the simulated tap must be later than the panel action.
        await emit('WISYNC_1', scanNow(), '49703');
        await waitFor('lecturer card is refused within a minute of closing', async () =>
            (await live()).events.some(({ readerId, outcome }) => readerId === '49703' && outcome === 'reopen_too_soon'));
        await reopenCooldown(closedAgain.closedAt);
        const cardReopenedAt = scanNow();
        await emit('WISYNC_1', cardReopenedAt, '49703');
        await waitFor('lecturer card reopens the list closed from the panel', async () => {
            const value = await (await list(9460)).json();
            return value.status === 'open' && value.sessionId === manualList.sessionId && value.totalPresent === 1;
        });
        assert.ok((await request(simulator + '/test/availability', { json: { studentAlbumFilter: false } })).ok);
        await emit('s68002', scanNow(), '49701');
        await waitFor('student card is recorded even after the album timetable filter is retired', async () => {
            const value = await (await list(9460)).json();
            return value.students.some(({ username }) => username === 's68002');
        });
        await emit('WISYNC_1', new Date(Math.max(Date.parse(cardReopenedAt) + 1_000, Date.parse(scanNow()))).toISOString(), '49704');
        await waitFor('lecturer card closes the reopened list', async () =>
            (await (await list(9460)).json()).status === 'closed');
        assert.ok((await request(simulator + '/test/availability', { json: { studentAlbumFilter: true } })).ok);
        console.log('Panel and cards reopen and close the same list while retaining attendance; panel and displays warn while SmartService is down.');

        assert.equal((await request(groupsUrl + '/' + groupId, { method: 'DELETE', headers })).status, 204);
        console.log('RCP discovery and configuration, shared attendance, LDAP names, owner-only close and automatic deadline passed.');

        await stop(server);
        server = startBackend('observe');
        headers = await authenticate();
        assert.equal((await (await request(settingsUrl, { headers })).json()).attendanceCutoffMinutes, 75);
        assert.equal((await saveCutoff(30)).status, 200);
        const modeUrl = api + '/api/kantech/events/mode';
        const changeMode = (mode, authorized = headers) => request(modeUrl, { headers: authorized, json: { mode } });
        assert.equal((await live()).mode, 'observe');
        assert.equal((await changeMode('attendance', {})).status, 401);
        assert.equal((await changeMode('attendance', lecturer)).status, 403);
        assert.equal((await changeMode('off')).status, 400);
        const enabled = await changeMode('attendance');
        assert.equal(enabled.status, 200);
        const { activeFrom } = await enabled.json();
        assert.equal((await (await changeMode('attendance')).json()).activeFrom, activeFrom);
        assert.equal((await live()).mode, 'attendance');
        const cutover = Date.parse(activeFrom);
        const aroundSwitch = (offset) => new Date(cutover + offset).toISOString();
        const fixtureRoom = {
            ...event(9400, -300, 3_600, '129'), start: aroundSwitch(-60_000), end: aroundSwitch(3_600_000),
            _building_id: 'WI_WI2', _room_number: '306', room: 'WI WI2- 306', students: ['94002'],
        };
        assert.ok((await request(simulator + '/test/schedule', {
            json: [fixtureRoom,
                { ...fixtureRoom, id: 9401, teacher: 'test-teacher-2', students: ['94004'] },
                { ...fixtureRoom, id: 9402, teacher: 'Nowak Jan', imie: 'Jan', nazwisko: 'Nowak', students: [] }],
        })).ok);
        await emit('s94001', aroundSwitch(-2_000));
        await emit('dnowak@zut.edu.pl', aroundSwitch(1_000));
        await emit('WISYNC_1', aroundSwitch(2_000));
        await emit('s94002', aroundSwitch(3_000));
        await emit('WISYNC_4', aroundSwitch(2_000), '49920');
        await emit('s94004', aroundSwitch(3_000), '49920');
        const moved = await waitFor('a lesson in a different building opens through PostgreSQL', async () => {
            const response = await list(9400);
            if (!response.ok) return;
            const value = await response.json();
            return value.students.some(({ username }) => username === 's94002') && value;
        });
        assert.equal(moved.room, 'WI WI2- 306');
        const other = await waitFor('second entry with identical location has its own attendance', async () => {
            const response = await list(9401, lecturer);
            if (!response.ok) return;
            const value = await response.json();
            return value.students.some(({ username }) => username === 's94004') && value;
        });
        assert.deepEqual(moved.students.map(({ username }) => username), ['s94002']);
        assert.deepEqual(other.students.map(({ username }) => username), ['s94004']);
        assert.ok((await live()).events.some(({ label, outcome }) => label === 's94001' && outcome === 'outside_cutover'));
        await waitFor('campus login does not match another lecturer with the same surname', async () =>
            (await live()).events.some(({ label, outcome }) => label === 'dnowak@zut.edu.pl' && outcome === 'no_match'));
        const submitReport = (alias, offset, readerId) => request(api + '/internal/kantech', {
            headers: service, json: { alias, readerId, granted: true, occurredAt: aroundSwitch(offset) },
        });
        const legacyDb = new Client({ connectionString: database.href });
        const legacyScope = JSON.stringify(['W1', '129']);
        await legacyDb.connect();
        try {
            await legacyDb.query('BEGIN');
            await legacyDb.query('UPDATE "AttendanceScan" SET "roomKey" = $1, "exitReaderId" = $4 WHERE "roomKey" = $2 AND "occurredAt" >= $3',
                [legacyScope, 'group:' + fixtureGroups[0], activeFrom, '49921']);
            await legacyDb.query(`UPDATE "AttendanceSession" SET "roomKey" = $1, key = $2, "exitReaderId" = '49921' WHERE id = $3`,
                [legacyScope, JSON.stringify([legacyScope, 'pilot-admin', JSON.stringify(['9400', fixtureRoom.start])]), moved.sessionId]);
            await legacyDb.query(`UPDATE "AttendanceReader" SET "groupId" = NULL, "deviceId" = NULL,
                "exitReaderId" = CASE WHEN id = '49919' THEN '49921' END WHERE "groupId" = $1`, [fixtureGroups[0]]);
            await legacyDb.query('COMMIT');
        } finally {
            await legacyDb.end();
        }
        assert.equal((await submitReport('WISYNC_1', 4_000, '49921')).status, 204);
        await waitFor('exit tap closes the already open legacy list', async () => {
            const value = await (await list(9400)).json();
            return value.sessionId === moved.sessionId && value.status === 'closed';
        });
        assert.equal((await (await list(9401, lecturer)).json()).status, 'open');
        assert.equal((await submitReport('WISYNC_4', 4_000, '49922')).status, 204);
        await waitFor('other list closes through its own exit', async () => (await (await list(9401, lecturer)).json()).status === 'closed');
        assert.deepEqual(await (await changeMode('observe')).json(), { mode: 'observe', activeFrom: null });
        assert.equal((await submitReport('s94003', 5_000, '49919')).status, 204);
        await waitFor('readings return to observation', async () =>
            (await live()).events.some(({ label, outcome }) => label === 's94003' && outcome === 'observed'));
        assert.equal((await live()).mode, 'observe');
        console.log('LDAP mode switch, capture cutover, and HTTP and PostgreSQL reports passed without a restart.');

        for (const id of fixtureGroups) {
            assert.equal((await request(groupsUrl + '/' + id, { headers, method: 'DELETE' })).status, 204);
        }
        await stop(server);
        server = startBackend('attendance');
        headers = await authenticate();
        assert.equal((await live()).mode, 'observe');
        assert.deepEqual((await (await request(groupsUrl, { headers })).json()).groups, []);
        assert.equal((await list(9001)).status, 200);
        assert.equal((await events('?limit=1')).retentionDays, 7);
        console.log('Group deletions survive restart and attendance history remains available.');

        const announcements = api + '/api/announcements';
        const adminAnnouncements = announcements + '/admin';
        const fromIp = (ip) => ({ 'X-Real-IP': ip });
        assert.equal((await request(adminAnnouncements, { headers: lecturer })).status, 403);
        assert.equal((await request(adminAnnouncements + '/sources', { headers: lecturer, json: { name: 'x', address: '10.9.0.1' } })).status, 403);
        assert.equal((await request(announcements, { headers: fromIp('10.9.0.1'), json: { title: 'x', scope: 'university' } })).status, 403);
        assert.equal((await request(adminAnnouncements + '/plan/refresh', { headers, method: 'POST' })).status, 202);
        const planRooms = await waitFor('plan rooms read from the simulated plan', async () => {
            const value = await (await request(adminAnnouncements, { headers })).json();
            return !value.plan.refreshing && value.plan.rooms === 34 && value.plan;
        }, 30_000);
        assert.deepEqual(planRooms.faculties.map(({ code }) => code), ['IiJM', 'SWFiS', 'WA', 'WE', 'WI']);
        assert.deepEqual(planRooms.faculties.find(({ code }) => code === 'WI').buildings.map(({ code }) => code), ['WI WI1', 'WI WI2']);
        assert.equal((await request(adminAnnouncements + '/sources', { headers, json: { name: 'Zły', address: '10.9.0.0/40' } })).status, 400);
        const source = await request(adminAnnouncements + '/sources', { headers, json: { name: 'System alarmowy', address: '10.9.0.0/24' } });
        assert.equal(source.status, 201);
        const { id: sourceId } = await source.json();
        assert.equal((await request(adminAnnouncements + '/sources', { headers, json: { name: 'Ten sam', address: '10.9.0.0/24' } })).status, 409);
        assert.equal((await request(announcements, { headers: fromIp('10.9.1.1'), json: { title: 'x', scope: 'university' } })).status, 403);
        const targets = await (await request(announcements + '/targets', { headers: fromIp('10.9.0.7') })).json();
        assert.ok(targets.faculties.some(({ code }) => code === 'WA'));
        const invalid = await request(announcements, { headers: fromIp('10.9.0.7'), json: { title: '', scope: 'faculty', priority: 12 } });
        assert.equal(invalid.status, 400);
        assert.ok((await invalid.json()).errors.length >= 2);
        const unknown = await request(announcements, { headers: fromIp('10.9.0.7'), json: { title: 'x', scope: 'building', targets: ['WI WI9'] } });
        assert.equal(unknown.status, 400);
        assert.deepEqual((await unknown.json()).unknownTargets, ['WI WI9']);
        const display = async (room) => (await request(announcements + '/display?' + new URLSearchParams({ room }))).json();
        const building = await request(announcements, {
            headers: fromIp('10.9.0.7'),
            json: { title: 'Ewakuacja', body: 'Opuść budynek.', color: 'red', priority: 10, scope: 'building', targets: 'wi wi1' },
        });
        assert.equal(building.status, 201);
        const evacuation = await building.json();
        assert.deepEqual([evacuation.color, evacuation.targets, evacuation.source, evacuation.status], ['#c62828', ['WI WI1'], 'System alarmowy', 'active']);
        const faculty = await (await request(adminAnnouncements + '/announcements', {
            headers, json: { title: 'Dzień rektorski', color: '#2e7d32', priority: 3, scope: 'faculty', targets: ['WI', 'WA'] },
        })).json();
        assert.equal(faculty.source, 'pilot-admin');
        const scheduled = await (await request(announcements, { headers: fromIp('10.9.0.7'), json: {
            title: 'Jutro', scope: 'university', startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        } })).json();
        assert.equal(scheduled.status, 'scheduled');
        assert.deepEqual((await display('WI WI1- 100')).map(({ title }) => title), ['Ewakuacja', 'Dzień rektorski']);
        assert.deepEqual((await display('WI WI2- 126')).map(({ title }) => title), ['Dzień rektorski']);
        assert.deepEqual((await display('WA- 124')).map(({ title }) => title), ['Dzień rektorski']);
        assert.deepEqual(await display('WE WEA- 117'), []);
        assert.equal((await request(announcements + '/display')).status, 400);
        const current = await (await request(announcements, { headers: fromIp('10.9.0.7') })).json();
        assert.deepEqual(current.map(({ title }) => title).sort(), ['Dzień rektorski', 'Ewakuacja', 'Jutro']);
        const cancelled = await request(announcements + '/' + evacuation.id, { headers: fromIp('10.9.0.7'), method: 'DELETE' });
        assert.equal(cancelled.status, 200);
        assert.equal((await cancelled.json()).status, 'cancelled');
        assert.deepEqual((await display('WI WI1- 100')).map(({ title }) => title), ['Dzień rektorski']);
        assert.equal((await request(adminAnnouncements + '/announcements/' + faculty.id, { headers, method: 'DELETE' })).status, 200);
        assert.deepEqual(await display('WA- 124'), []);
        const overview = await (await request(adminAnnouncements, { headers })).json();
        assert.deepEqual(overview.announcements.map(({ title, status }) => [title, status]),
            [['Jutro', 'scheduled'], ['Dzień rektorski', 'cancelled'], ['Ewakuacja', 'cancelled']]);
        assert.ok(overview.sources[0].lastUsedAt);
        await waitFor('remote announcements in audit', async () => (await events('?category=MESSAGES')).entries.some(
            ({ actor, action }) => actor === 'API: System alarmowy' && action === 'Wysłano komunikat tekstowy przez API'));
        assert.equal((await request(adminAnnouncements + '/sources/' + sourceId, { headers, method: 'DELETE' })).status, 204);
        assert.equal((await request(announcements, { headers: fromIp('10.9.0.7') })).status, 403);
        console.log('Remote announcements: IP access, plan targets, tablet display, cancellation and audit passed.');
    } finally {
        await Promise.all([...processes].map(stop));
        if (created) await sql.query('DROP DATABASE ' + name + ' WITH (FORCE)');
        if (workerRoleCreated) await sql.query('DROP ROLE ' + workerRole);
        await sql.end();
        await rm(directory, { recursive: true, force: true });
    }
}

main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
