# PlanQR — aplikacja

- `frontend/` zawiera React, Nginx i Dockerfile frontendu.
- `backend/` zawiera API TypeScript, proces Kantech, migracje Prisma i Dockerfile backendu.
- `docker-compose.yml` uruchamia aplikację, a `compose.local.yml` dodaje symulatory i połączenie z lokalną bazą. PostgreSQL i jego Compose są w sąsiednim repozytorium `planqr-db`.

## Uruchomienie lokalne na Windows

Umieść oba repozytoria obok siebie. Uruchom Docker Desktop z WSL 2 i w katalogu `planqr-app` wykonaj w PowerShellu:

```powershell
.\local\start.ps1
```

Skrypt tworzy lokalne sekrety, certyfikat HTTPS, bazę z migracjami i symulatory Kantecha, Planu ZUT oraz LDAP. Przeglądarka może poprosić o zaakceptowanie lokalnego certyfikatu. Otwórz `https://localhost:8443/adminpanel/kantech` i zaloguj się jako `pilot-admin`. Hasło to `LDAP_FIXTURE_PASSWORD` z `.env.local`. Opcja `-Mode observe` uruchamia sam podgląd odbić.

Podgląd dydaktyka pobiera prawdziwy plan z `plan.zut.edu.pl`. Karty i zajęcia przypisane do kont testowych korzystają z lokalnego symulatora, ustawionego przez `ZUT_ATTENDANCE_SCHEDULE_URL`.

W zakładce **Czytniki** wybierz **Dodaj grupę**, dodaj symulowane urządzenie RCP-04 i zapisz konfigurację. Symulator przypisuje mu czytniki `49701` i `49702`. Do zasymulowania odbicia użyj:

```powershell
function Test-Tap($Number, $Reader = '49701') {
    $body = @{ alias = "WISYNC_$Number"; readerId = $Reader } | ConvertTo-Json -Compress
    Invoke-RestMethod 'http://127.0.0.1:18700/test/scans' -Method Post -ContentType 'application/json' -Body $body
}
Test-Tap 1
Test-Tap 2
Test-Tap 3
Start-Sleep -Seconds 3
Test-Tap 1 '49702'
```

Karta `1` należy do prowadzącego, `2` do studenta, `3` do gościa. Domyślne testowe zajęcia mają ID `9001` i zaczynają się pięć minut po starcie symulatora. Pod `/attendance/9001` lista odświeża się automatycznie, a XLSX jest dostępny od otwarcia.

## API Kantech

Obie metody pod `/api/kantech/events` wymagają zalogowania przez LDAP i roli administratora w PlanQR. Zaloguj się przez `POST /api/auth/login`, a potem przekazuj otrzymane cookie `jwt` lub nagłówek `Authorization: Bearer <JWT>`.

| Metoda | Wejście | Odpowiedź |
| --- | --- | --- |
| `GET /api/kantech/events` | Opcjonalne `deviceId`, `readerId`, `search`, `outcome`, `from`, `to` i `limit` od 1 do 100. Daty w formacie `YYYY-MM-DD` obejmują całe dni w strefie Europe/Warsaw. | JSON z trybem, urządzeniami RCP, stanem czytników i zdarzeniami |
| `POST /api/kantech/events` | Odbicie albo paczka z `readerId`, `state` i `events` | `204` po przyjęciu, `400` dla błędnych danych, `401` lub `403` przy braku uprawnień |

Przykładowe pojedyncze odbicie testowe:

```json
{
  "readerId": "49919",
  "alias": "WISYNC_2",
  "occurredAt": "2026-11-18T09:00:00Z",
  "granted": true
}
```

Opcjonalny `key` identyfikuje zdarzenie jako 64 znaki szesnastkowe SHA-256. Przy jego braku backend wylicza klucz z treści odbicia. Tryb `observe` służy do obserwacji. Tryb `attendance` zapisuje kwalifikujące się odbicia od `KANTECH_ACTIVE_FROM`.

W zakładce **Odczyty na żywo** administrator LDAP może zmienić tryb przez przełącznik **Automatyczny zapis obecności**. `POST /api/kantech/events/mode` przyjmuje `{"mode":"observe"}` lub `{"mode":"attendance"}`. Zmiana zapisana w bazie obowiązuje bez restartu. Po włączeniu zapisu obowiązuje czas przełączenia, a po wyłączeniu kolejne odbicia trafiają do podglądu. Tryb serwera `off` wyłącza całą obsługę odczytu.

W domyślnym trybie `KANTECH_TRANSPORT=http` proces czytnika wysyła ten sam format do wewnętrznego `POST /internal/kantech` z nagłówkiem `Authorization: Bearer <WORKER_SECRET_TOKEN>` i odświeża listę przez `GET /internal/kantech/readers`.

Administrator LDAP w zakładce **Czytniki** pod `/adminpanel/kantech?view=readers` tworzy grupę i wybiera urządzenia ze spisu SmartService. PlanQR pobiera identyfikatory czytników według oznaczenia RCP i adresu urządzenia w etykietach `Doors`. Każdy czytnik w grupie ma rolę wejścia, wyjścia albo obu kierunków. Tylko czytniki przypisane przez urządzenie do grupy mogą otwierać nowe listy obecności. Listy otwarte w dawnej konfiguracji można dokończyć w dotychczasowy sposób.

`GET /api/kantech/readers/groups` zwraca zapisane grupy, urządzenia wykryte w SmartService oraz `readerStatuses`. Jest to mapa ID czytnika na stan `connected` lub `unavailable` z ostatnich 25 sekund. Zakładka **Czytniki** odświeża dane co pięć sekund i pokazuje stan obok roli i ID w grupie RCP.

`POST /api/kantech/readers/groups` zapisuje `name`, listę `devices` z ich `id` oraz `readers: [{ id, role }]`. Role to `ENTRY`, `EXIT` i `BOTH`. Opcjonalne `id` wskazuje edytowaną grupę. `DELETE /api/kantech/readers/groups/:id` usuwa grupę.

`GET /api/kantech/readers` zwraca czytniki z rejestru odczytu. Konfigurację zapisu obecności obsługuje API grup RCP.

Urządzenia wykryte przez SmartService są dostępne przy dodawaniu i edycji grupy. Worker odświeża listę `Doors` co minutę, a stan w spisie odczytuje z `ComponentFullStatus`. Administrator LDAP ma dostęp do ostatniego spisu i czasu odczytu przez `GET /api/kantech/readers/inventory`.

Jawne przypisania aliasów, np. `WISYNC_5`, mają pierwszeństwo przed automatycznym rozpoznaniem. Karta studenta w formacie `s<numer albumu>` jest rozpoznawana bez przypisania, a cyfry po `s` trafiają na listę jako numer albumu. Dla prowadzącego aplikacja korzysta z imienia i nazwiska z pamięci LDAP. Przy braku profilu szuka w Planie ZUT jednoznacznego dopasowania inicjału i nazwiska z loginu. Zajęcia wybiera z planu prowadzącego według godziny odbicia karty.

Odczyt karty z adresem w domenie ZUT jest rozpoznawany po loginie przed `@`. Prowadzący otwiera listę na wejściu. Studenci i pozostali prowadzący mogą dopisać się raz przez dowolny czytnik grupy. Listę zamyka osoba, która ją otworzyła, po odbiciu na wyjściu w tej grupie. Czytnik dwukierunkowy pozwala zamknąć listę po upływie co najmniej 60 sekund od otwarcia. W panelu obecności wyświetlamy login oraz imię i nazwisko z LDAP, gdy profil jest dostępny.

Plan studenta jest sprawdzany po numerze albumu. Gdy plan jednoznacznie wskazuje aktywne zajęcia, odbicie trafia na ich listę. Gdy wskazuje inne lub kilka możliwych zajęć, odbicie pozostaje zapisane jako nierozstrzygnięte zamiast trafiać do aktywnej listy. Niedostępność planu wstrzymuje rozstrzygnięcie i uruchamia ponowną próbę.

W **Kantech → Ustawienia** administrator LDAP ustawia, ile minut przed rozpoczęciem zajęć można najwcześniej otworzyć listę (domyślnie 15; zakres 5–60 co 5 minut) oraz ile minut przed końcem automatycznie kończy się zapis obecności (domyślnie 30; zakres 15–75 co 5 minut). Są to niezależne ustawienia, a zmiany dotyczą nowych list. `GET /api/kantech/settings` zwraca obie wartości i ich opcje. `PUT /api/kantech/settings` przyjmuje `attendanceOpenMinutes` oraz `attendanceCutoffMinutes`.

Wartości z `KANTECH_DOOR_IDS` służą do jednorazowego importu czytników do podglądu odbić, jeśli baza nie ma jeszcze zapisanych czytników.

### Połączenie workera z PostgreSQL

Ustaw `KANTECH_TRANSPORT=postgres` i `KANTECH_DATABASE_URL` w prywatnym `.env`. Po migracji i zapisaniu czytników worker pobiera ich konfigurację z PostgreSQL oraz zapisuje odczyty i stan czytników bez połączenia z API PlanQR. Źródłem zdarzeń jest SmartService. Ustawienie z panelu ma pierwszeństwo przed trybem z `.env`. Backend przetwarza kolejkę zgodnie z trybem zapisanym przy odbiorze każdego zdarzenia.

Nadaj osobnemu użytkownikowi workera dostęp do bazy PlanQR i poniższe uprawnienia po migracji. W lokalnym Compose tryb `postgres` domyślnie korzysta z połączenia do bazy testowej.

```sql
GRANT USAGE ON SCHEMA public TO planqr_kantech;
GRANT SELECT (id) ON "AttendanceReader" TO planqr_kantech;
GRANT INSERT ON "KantechEvent" TO planqr_kantech;
GRANT SELECT, INSERT, UPDATE ON "KantechReaderStatus" TO planqr_kantech;
GRANT SELECT, INSERT, UPDATE ON "KantechInventory" TO planqr_kantech;
GRANT SELECT ON "KantechCaptureSettings" TO planqr_kantech;
```

Panel Kantecha i raport odczytują te same dane. Kontu raportowemu wystarczy `USAGE` na schemacie i `SELECT` na widoku `"KantechReadings"`.

```sql
SELECT "occurredAt", "receivedAt", "readerId", alias, granted, outcome
FROM "KantechReadings"
ORDER BY "receivedAt" DESC, id DESC
LIMIT 100;
```

Klucz zdarzenia chroni przed powtórnym zapisem przy ponowieniu wysyłki. Przetworzone surowe odczyty są usuwane po 30 dniach przez backend. Własna historia obecności ma osobne tabele.

## Zdalne komunikaty

Systemy zewnętrzne wysyłają komunikaty tekstowe na tablety całej uczelni, wydziałów, budynków albo sal. Tablet pokazuje na pełnym ekranie aktywny komunikat o najwyższym priorytecie, a przy równym priorytecie najnowszy. Komunikat z priorytetem 10 pojawia się także w trybie nocnym i po zakończeniu zajęć. Ręcznie włączony komunikat graficzny bez harmonogramu ma priorytet 10.

Administrator zarządza funkcją w **Zarządzanie → Zdalne komunikaty** (`/adminpanel/komunikaty-zdalne`). API przyjmuje zapytania tylko z adresów IP i zakresów CIDR dodanych w tej zakładce, bez logowania. Nginx nadpisuje nagłówki `X-Real-IP` i `X-Forwarded-For` adresem klienta, a backend jest osiągalny tylko przez Nginx. W tej samej zakładce administrator może wysłać i wycofać komunikat ręcznie.

Wydziały, budynki i sale pochodzą z wyszukiwarki sal Planu ZUT. Backend odczytuje je raz na dobę, a przycisk **Odśwież** robi to od razu. Wyszukiwarka zwraca najwyżej 15 sal na zapytanie, więc odczyt wysyła ok. 2700 zapytań. Budynek to część nazwy przed `- `, np. `WI WI1` dla `WI WI1- 308` albo `WA` dla `WA- 124`, bo te same kody budynków występują na różnych wydziałach. Dopóki plan nie został odczytany, cele nie są sprawdzane.

```bash
curl -X POST https://planqr1.wi.zut.edu.pl/api/announcements \
  -H "Content-Type: application/json" \
  -d '{"title":"Ewakuacja","body":"Opuść budynek.","color":"red","priority":10,"scope":"building","targets":["WI WI1"]}'
```

| Metoda | Działanie |
| --- | --- |
| `POST /api/announcements` | Wysyła komunikat i zwraca go z `id` i `status` |
| `GET /api/announcements` | Aktywne i zaplanowane komunikaty |
| `DELETE /api/announcements/:id` | Wycofuje komunikat |
| `GET /api/announcements/targets` | Wydziały, budynki i sale z planu |
| `GET /api/announcements/display?room=<sala>` | Aktywne komunikaty sali, używane przez tablety |

| Parametr | Opis |
| --- | --- |
| `title` | Napis, do 120 znaków, wymagany |
| `body` | Treść, do 2000 znaków |
| `color` | `#rrggbb` albo `red`, `orange`, `yellow`, `green`, `blue`, `purple`, `gray`, `black`. Domyślnie `blue` |
| `priority` | 1–10, domyślnie 5 |
| `scope` | `university`, `faculty`, `building` albo `room` |
| `targets` | Tablica albo tekst rozdzielony przecinkami. Pusta dla `university` |
| `startsAt`, `endsAt` | Opcjonalne daty ISO 8601 z ofsetem. Bez `endsAt` komunikat trwa do wycofania |

API przyjmuje też parametry formularza (`application/x-www-form-urlencoded`). Błędne parametry zwracają `400` z listą `errors`, nieznane cele `400` z `unknownTargets`, a niedozwolony adres `403`. Wysłanie i wycofanie trafiają do logów jako `API: <nazwa systemu>`.

## Wyświetlacze przy czytnikach

Wyświetlacz przy czytniku, np. Raspberry Pi, pokazuje komunikat po odbiciu karty. Student, który odbija kartę w sali bez swojej listy, widzi, gdzie ma teraz zajęcia, np. „Cześć, Jan | masz zajęcia w WI1- 215 · Programowanie (10:15)”. Gdy zajęcia są w tej sali, a lista nie jest jeszcze otwarta, widzi „prowadzący nie otworzył jeszcze listy”. Gdy plan nie zawiera teraz zajęć, widzi „nie masz teraz zajęć”. Wyświetlacz potwierdza też zapisaną obecność, a prowadzącemu otwarcie i zamknięcie listy. Imię pochodzi z LDAP. Bez profilu wyświetlacz pokazuje samo „Cześć”.

Administrator LDAP dodaje wyświetlacz w **Kantech → Wyświetlacze** (`/adminpanel/kantech?view=displays`). Podaje nazwę i wybiera czytniki. Token urządzenia pojawia się tylko raz, a **Nowy token** unieważnia poprzedni. **Podgląd** pokazuje komunikaty tak, jak zobaczy je urządzenie. Komunikaty pochodzą z odbić zapisanych w trybie `attendance` na czytnikach z grupą RCP. Wyniki tymczasowej symulacji z trybu testowego nie trafiają na wyświetlacz.

Urządzenie odpytuje serwer mniej więcej co sekundę:

```bash
curl -H "Authorization: Bearer <token>" https://planqr1.wi.zut.edu.pl/api/reader-displays/feed
```

Odpowiedź zawiera `display`, `serverTime`, `warning` i `messages` z ostatniej minuty, od najnowszych. Każdy komunikat ma `id` odbicia, `readerId`, `tone` (`success`, `info` albo `warning`), `greeting`, `text` i `occurredAt`. Urządzenie pokazuje każde `id` jeden raz. Błędny albo unieważniony token zwraca `401`.

Gdy czytnik wyświetlacza nie przesłał poprawnego raportu przez 45 sekund, np. przy awarii SmartService, `warning` zawiera stały komunikat dla studentów, a w innym przypadku ma wartość `null`. Ten sam stan widzi prowadzący w panelu otwartej listy i przy wyborze grupy RCP. Krótka przerwa uzupełnia się po przywróceniu połączenia, bo SmartService zwraca kilka ostatnich odbić czytnika. Odbić sprzed tego okna nie da się odtworzyć.

| Metoda (administrator LDAP) | Działanie |
| --- | --- |
| `GET /api/kantech/displays` | Lista wyświetlaczy z czytnikami, `lastSeenAt` i `online` |
| `POST /api/kantech/displays` | `{ "name", "readerIds" }`, zwraca wyświetlacz i jednorazowy `token` |
| `PATCH /api/kantech/displays/:id` | Zmiana nazwy i czytników |
| `POST /api/kantech/displays/:id/token` | Nowy token |
| `DELETE /api/kantech/displays/:id` | Usunięcie wyświetlacza |
| `GET /api/kantech/displays/:id/feed` | Ten sam feed na sesji administratora |

## Tryb testowy Kantecha

Administrator LDAP może otworzyć `/adminpanel/kantech?dev=1` albo `/adminpanel/kantech?=dev`. Lokalny Compose włącza tryb testowy. W innych środowiskach służy do tego oddzielne ustawienie `KANTECH_DEV_TOOLS=true`.

Wybierz ostatnio odczytany alias lub wpisz go ręcznie. `WI_SYNC1`, `wi-sync-1` i `WISYNC_1` oznaczają to samo przypisanie. Uczestnika można zapisać według nazwy, loginu lub numeru albumu. Dla prowadzącego wybierz osobę z Planu ZUT i podaj jej login w PlanQR. Podgląd pokazuje bieżące i najbliższe zajęcia, a zapisane przypisania można edytować.

W symulacji wybierz urządzenie RCP i jego czytnik. Własny alias domyślnie sprawdza bieżące zajęcia prowadzącego w Planie ZUT. Lista z symulacji jest oznaczona w podglądzie tych zajęć tego samego administratora. Wybór **Przykładowe zajęcia** służy do testowania na fikcyjnym planie. Urządzenie ze spisu SmartService może działać w symulacji przed przypisaniem do grupy. Wyniki symulacji są tymczasowe.

## Migracje i testy

- Na pustej bazie uruchom `npm run migrate` przed startem backendu.
- Na odtworzonej bazie sprzed tej zmiany sprawdź schemat względem `202611180001_baseline`. Oznacz ją jako zastosowaną przez `npx prisma migrate resolve --applied 202611180001_baseline` i wykonaj `npm run migrate`. Tabele `tbldydaktyk` i `tbluser` przechowują historyczne dane.
- `npm test` w `backend/` sprawdza rozliczanie odbić, parsowanie XML i strefę czasową. `npm run test:integration` używa `PLANQR_TEST_POSTGRES_URL` do lokalnej bazy `postgres` z prawem tworzenia tymczasowych baz. Test tworzy osobną bazę, uruchamia symulatory LDAP i Kantecha i usuwa po sobie bazę testową.
- Test przeglądarkowy włączają `PLANQR_TEST_PLAYWRIGHT` ze ścieżką do `playwright-core` i `PLANQR_TEST_BROWSER` ze ścieżką do Chrome lub Edge. Wcześniej zbuduj frontend przez `npm run build`.

## Pilotaż fizyczny

1. Po przygotowaniu bazy i migracji ustaw w prywatnym `.env` serwera `KANTECH_MODE=observe`, adres SmartService, dane konta z uprawnieniem do odczytu i odrębny `WORKER_SECRET_TOKEN`. Zbuduj obrazy poleceniem `docker compose build backend frontend` i uruchom `docker compose --profile kantech up -d`.
2. Zaloguj się jako administrator przez LDAP i otwórz `/adminpanel/kantech`. W zakładce **Czytniki** utwórz grupę, wybierz urządzenie RCP ze spisu SmartService i ustaw role jego czytników.
3. W **Odczytach na żywo** potwierdź odbicia karty prowadzącego, uczestnika i karty nieprzypisanej. W razie potrzeby przypisz aliasy kart w zakładce **Testy i przypisania**. Włącz automatyczny zapis obecności i sprawdź otwarcie listy, dopisanie uczestnika, zamknięcie i XLSX.
