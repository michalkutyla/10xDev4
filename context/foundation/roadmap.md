---
project: DoodleFam
version: 1
status: draft
created: 2026-09-27
updated: 2026-10-20
prd_version: 1
main_goal: speed
top_blocker: time
milestone_id: first-verified-scene
milestone_seq: 1
milestone_status: done
---

# Roadmap: DoodleFam

> Derived from `context/foundation/prd.md` (v1) + auto-researched codebase baseline.
> Edit-in-place; archive when superseded.
> Slices below are listed in dependency order. The "At a glance" table is the index.

## Milestone

**M-1: Pierwsza zweryfikowana scena** — Status: done

- **Intent:** Zalogowany użytkownik tworzy postać z jednym obrazem referencyjnym, opisuje scenę po imieniu postaci i dostaje obraz, który przeszedł weryfikację zgodności wyglądu (z limitem prób) — przy pełnej izolacji danych między kontami.
- **Source materials:** `context/foundation/prd.md` (v1)
- **Done when:** every F-NN and S-NN below is `done`.
- **Scope anchors:** FR-001, FR-002, FR-004, FR-005, FR-006, FR-007 (wszystkie konieczne), US-01, NFR (izolacja, sygnał postępu), Guardrails (izolacja, kontrola kosztów).

## Vision recap

Twórcy komiksowych „dzienników cwaniaczka” generują dziś obrazy w konsumenckich narzędziach, ale wygląd powracającej postaci dryfuje między generacjami i wymaga ręcznych poprawek. DoodleFam oddziela generowanie od oceny: osobny model-sędzia sprawdza zgodność wyglądu postaci z jej obrazem referencyjnym, zanim wynik trafi do użytkownika — tego pojedyncze zapytanie do chata nie robi.

## North star

**S-02: Użytkownik opisuje scenę po imieniu postaci i dostaje obraz wygenerowany z jej obrazem referencyjnym** — przy celu „szybkie dowiezienie” to najkrótsza droga do pierwszego obrazu ze spójną postacią; sędzia i limit prób (S-03) domykają pętlę zaraz potem.

> „North star” (gwiazda przewodnia) oznacza tu najmniejszy slice end-to-end, którego dowiezienie udowadnia, że rdzeń produktu działa — dlatego stoi tak wcześnie, jak pozwalają jego wymagania wstępne.

## At a glance

| ID   | Issue | Change ID               | Outcome (user can …)                                                                                                           | Prerequisites | PRD refs                                              | Status   |
| ---- | ----- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------- | ----------------------------------------------------- | -------- |
| F-01 | #1    | per-user-data-isolation | (foundation) wzorzec własności danych i prywatnych obrazów + test izolacji między kontami                                      | —             | NFR (izolacja), Guardrails (izolacja), Access Control | done |
| F-02 | #2    | image-provider-spike    | (foundation) wybrany dostawca generacji z referencją i model-sędzia, potwierdzeni jednym wywołaniem z produkcyjnego środowiska | —             | FR-006, FR-007, Guardrails (koszt)                    | done |
| S-01 | #3    | create-character        | użytkownik tworzy postać z imieniem i jednym obrazem referencyjnym i widzi listę swoich postaci                                | F-01          | FR-001, FR-002, FR-004                                | done |
| S-02 | #5    | generate-scene-by-name  | użytkownik opisuje scenę po imieniu postaci i dostaje obraz wygenerowany z jej referencją                                      | S-01, F-02    | US-01, FR-006, NFR (postęp)                           | done |
| S-03 | #6    | judge-verified-scene    | użytkownik dostaje tylko obraz zaakceptowany przez sędziego albo komunikat o wyczerpaniu prób                                  | S-02          | US-01, FR-007, Guardrails (koszt)                     | done |
| S-04 | #7    | scene-gallery           | użytkownik przegląda historię/galerię swoich wygenerowanych scen                                                               | S-02          | FR-004                                                | done |
| S-05 | #4    | edit-delete-character   | użytkownik podmienia obraz referencyjny postaci albo usuwa postać                                                              | S-01          | FR-005                                                | done |

## Streams

Navigation aid — groups items that share a Prerequisites chain. Canonical ordering still lives in the dependency graph below; this table is the proposed reading order across parallel tracks.

| Stream | Theme               | Chain                             | Note                                                                               |
| ------ | ------------------- | --------------------------------- | ---------------------------------------------------------------------------------- |
| A      | Postacie i izolacja | `F-01` → `S-01` → `S-05`          | Daje dane wejściowe dla generacji; S-05 może iść równolegle z całym strumieniem B. |
| B      | Pętla generowania   | `F-02` → `S-02` → `S-03` → `S-04` | Dołącza do strumienia A w `S-01`; S-03 i S-04 mogą iść równolegle.                 |

## Baseline

What's already in place in the codebase as of `2026-09-27` (auto-researched + user-confirmed).
Foundations below assume these are present and do NOT re-scaffold them.

- **Frontend:** present — Astro + React + Tailwind + shadcn/ui, layout i strona startowa (`src/layouts/Layout.astro`).
- **Backend / API:** partial — trasy API tylko dla auth (`src/pages/api/auth/*`); brak endpointów domenowych i integracji z modelem AI.
- **Data:** partial — klient bazy jest (`src/lib/supabase.ts`); brak migracji, tabel domenowych, polityk dostępu i magazynu obrazów.
- **Auth:** present — rejestracja/logowanie/wylogowanie, middleware chroniący trasy (`src/middleware.ts`).
- **Deploy / infra:** present — Worker `doodle-fam` wdrożony (`wrangler.jsonc`, `context/deployment/deploy-plan.md`), CI z lintem, typecheckiem, buildem i smoke testem (`.github/workflows/ci.yml`).
- **Observability:** partial — włączona obserwowalność platformy (`wrangler.jsonc`) i `wrangler tail`; brak śledzenia błędów i kosztów generacji.

## Foundations

### F-01: Izolacja danych i obrazów per użytkownik

- **Outcome:** (foundation) istnieje minimalny wzorzec własności rekordów i prywatnych plików obrazów (każdy rekord/plik należy do jednego użytkownika i jest dostępny tylko dla niego) oraz automatyczny test weryfikujący, że drugie konto nie widzi danych pierwszego.
- **Change ID:** per-user-data-isolation
- **PRD refs:** NFR (izolacja), Guardrails (izolacja), Access Control
- **Unlocks:** S-01 (pierwszy zapis postaci i obrazu), S-02 i S-04 (sceny dziedziczą ten sam wzorzec); ścieżka weryfikacji „brak wycieku między kontami” dla każdego kolejnego slice'a
- **Prerequisites:** —
- **Parallel with:** F-02
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Stoi pierwszy, bo izolacja to guardrail z PRD — dopisywana po fakcie łatwo zostawia dziurę; zakres to wzorzec + test, NIE kompletny model danych (tabele postaci/scen powstają w S-01/S-02).
- **Status:** done

### F-02: Spike dostawcy generacji obrazu i modelu-sędziego

- **Outcome:** (foundation) wybrany jest dostawca generacji obrazu przyjmujący obraz referencyjny oraz model-sędzia oceniający zgodność wyglądu; jedno wywołanie każdego z nich działa z produkcyjnego środowiska uruchomieniowego w granicach jego limitów (czas, pamięć), a koszt pojedynczej próby jest znany.
- **Change ID:** image-provider-spike
- **PRD refs:** FR-006, FR-007, Guardrails (koszt)
- **Unlocks:** S-02, S-03; redukuje niewiadomą „który dostawca zachowuje wygląd postaci z jednej referencji” oraz ryzyko limitu pamięci przy kilku obrazach naraz (`infrastructure.md`)
- **Prerequisites:** —
- **Parallel with:** F-01, S-01, S-05
- **Blockers:** —
- **Unknowns:**
  - Który dostawca generacji i który model-sędzia? — Owner: user. Block: no (rozstrzygnięcie to cel tego spike'a).
  - Czy limit pamięci środowiska wystarcza na referencję + wygenerowany obraz w jednym żądaniu? — Owner: user. Block: no.
- **Risk:** Integracja AI to największa niewiadoma przy celu „szybkie dowiezienie”; spike równolegle z F-01/S-01 zdejmuje ją zanim S-02 zostanie zaplanowany na złym założeniu.
- **Status:** done

## Slices

### S-01: Tworzenie postaci z obrazem referencyjnym

- **Outcome:** użytkownik tworzy postać z imieniem i dokładnie jednym obrazem referencyjnym wyglądu i widzi listę swoich postaci
- **Change ID:** create-character
- **PRD refs:** FR-001, FR-002, FR-004
- **Prerequisites:** F-01
- **Parallel with:** F-02
- **Blockers:** —
- **Unknowns:**
  - Limit rozmiaru/formatu obrazu referencyjnego (wpływa na pamięć przy generacji)? — Owner: user. Block: no.
- **Risk:** Konto (FR-001) już działa w baseline — slice tylko chroni nowe strony postaci logowaniem; lista postaci to minimalna część FR-004, galeria scen idzie w S-04.
- **Status:** done

### S-02: Generowanie sceny po imieniu postaci

- **Outcome:** użytkownik opisuje scenę po imieniu postaci i dostaje obraz wygenerowany z jej automatycznie dociągniętym obrazem referencyjnym, widząc ciągły sygnał postępu
- **Change ID:** generate-scene-by-name
- **PRD refs:** US-01, FR-006, NFR (postęp)
- **Prerequisites:** S-01, F-02
- **Parallel with:** S-05
- **Blockers:** —
- **Unknowns:**
  - Kolizja imion postaci (Open Roadmap Question 1) — Owner: user. Block: no.
- **Risk:** Najwcześniejszy dowód wartości produktu; świadomie bez sędziego (decyzja z wywiadu), więc do czasu S-03 wynik nie spełnia jeszcze pełnego kryterium sukcesu.
- **Status:** done

### S-03: Weryfikacja sędzią z limitem prób

- **Outcome:** użytkownik dostaje tylko obraz zaakceptowany przez model-sędziego (po ewentualnych ponownych próbach), a po wyczerpaniu limitu prób — czytelny komunikat o niepowodzeniu
- **Change ID:** judge-verified-scene
- **PRD refs:** US-01, FR-007, Guardrails (koszt)
- **Prerequisites:** S-02
- **Parallel with:** S-04, S-05
- **Blockers:** —
- **Unknowns:**
  - Ile prób na scenę i jaki próg akceptacji sędziego? — Owner: user. Block: no.
- **Risk:** Domyka główne kryterium sukcesu; limit prób musi być egzekwowany po stronie serwera, inaczej odświeżenie strony resetuje budżet i koszty wymykają się spod kontroli.
- **Status:** done

### S-04: Galeria wygenerowanych scen

- **Outcome:** użytkownik przegląda historię/galerię swoich wygenerowanych scen
- **Change ID:** scene-gallery
- **PRD refs:** FR-004
- **Prerequisites:** S-02
- **Parallel with:** S-03, S-05
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Wymaga zapisanych scen z S-02; niezależny od sędziego, więc może iść równolegle z S-03.
- **Status:** done

### S-05: Edycja i usuwanie postaci

- **Outcome:** użytkownik podmienia obraz referencyjny postaci albo usuwa postać
- **Change ID:** edit-delete-character
- **PRD refs:** FR-005
- **Prerequisites:** S-01
- **Parallel with:** F-02, S-02, S-03, S-04
- **Blockers:** —
- **Unknowns:**
  - Co dzieje się z wygenerowanymi scenami po usunięciu postaci (zostają / znikają)? — Owner: user. Block: no.
- **Risk:** Konieczne, ale poza ścieżką pierwszej sceny — idzie równolegle, żeby nie opóźniać S-02/S-03.
- **Status:** done

## Backlog Handoff

| Roadmap ID | Issue | Change ID               | Suggested issue title                                       | Ready for `/10x-plan` | Notes                                   |
| ---------- | ----- | ----------------------- | ----------------------------------------------------------- | --------------------- | --------------------------------------- |
| F-01       | #1    | per-user-data-isolation | Wzorzec izolacji danych i obrazów + test międzykontowy      | yes                   | Run `/10x-plan per-user-data-isolation` |
| F-02       | #2    | image-provider-spike    | Spike: dostawca generacji z referencją i model-sędzia       | yes                   | Run `/10x-plan image-provider-spike`    |
| S-01       | #3    | create-character        | Tworzenie postaci z jednym obrazem referencyjnym + lista    | no                    | Czeka na F-01                           |
| S-02       | #5    | generate-scene-by-name  | Generowanie sceny po imieniu postaci ze wskaźnikiem postępu | no                    | Czeka na S-01, F-02                     |
| S-03       | #6    | judge-verified-scene    | Weryfikacja sędzią z serwerowym limitem prób                | no                    | Czeka na S-02                           |
| S-04       | #7    | scene-gallery           | Galeria/historia wygenerowanych scen                        | no                    | Czeka na S-02                           |
| S-05       | #4    | edit-delete-character   | Edycja obrazu referencyjnego i usuwanie postaci             | no                    | Czeka na S-01                           |

## Open Roadmap Questions

1. **Jak system rozstrzyga dopasowanie postaci do imienia, gdy użytkownik ma więcej niż jedną postać o tej samej nazwie?** — Owner: user. Block: no (dotyczy S-02; nie blokuje pierwszego przebiegu, dopóki użytkownik unika duplikatów nazw).
2. **Co z trwającą generacją, gdy użytkownik zamknie kartę?** Pętla żyje tylko tak długo jak połączenie, a dostawca AI nalicza koszt dalej (`infrastructure.md`). — Owner: user. Block: no (dotyczy S-02, S-03).
3. **Jaki jest akceptowalny koszt jednej sceny (a więc górny limit prób)?** — Owner: user. Block: no (dotyczy S-03; F-02 dostarcza koszt pojedynczej próby).

## Parked

- **Weryfikacja stylu rysunkowego (FR-008)** — Why parked: PRD §Non-Goals.
- **Weryfikacja humoru/konwencji „cwaniaczka” (FR-009)** — Why parked: PRD §Non-Goals; ryzyko nieproporcjonalnego strojenia promptu.
- **Konfigurowalny styl per użytkownik (FR-003)** — Why parked: PRD §Non-Goals; MVP działa z jednym domyślnym stylem.
- **Publiczne udostępnianie/eksport dziennika** — Why parked: PRD §Non-Goals.
- **Wiele obrazów referencyjnych na postać** — Why parked: PRD FR-002 — rozszerzenie po pierwszym kamieniu milowym.
- **Generowanie w tle (poza żądaniem użytkownika)** — Why parked: tech-stack zakłada synchroniczną pętlę w MVP; wraca, jeśli Open Roadmap Question 2 okaże się krytyczne; cel „szybkie dowiezienie” + ryzyko „czas”.

## Milestone History

- **M-1: Pierwsza zweryfikowana scena** (`first-verified-scene`) — closed 2026-10-20. Zalogowany użytkownik tworzy postać, generuje scenę po imieniu postaci zweryfikowaną przez sędziego (z limitem prób), przegląda galerię scen oraz edytuje i usuwa postaci i sceny — przy izolacji danych między kontami (F-01, F-02, S-01–S-05).

## Done

- **F-01: (foundation) istnieje minimalny wzorzec własności rekordów i prywatnych plików obrazów (każdy rekord/plik należy do jednego użytkownika i jest dostępny tylko dla niego) oraz automatyczny test weryfikujący, że drugie konto nie widzi danych pierwszego.** — Archived 2026-09-29 → `context/archive/2026-09-27-per-user-data-isolation/`. Lesson: —.
- **F-02: (foundation) wybrany jest dostawca generacji obrazu przyjmujący obraz referencyjny oraz model-sędzia oceniający zgodność wyglądu; jedno wywołanie każdego z nich działa z produkcyjnego środowiska uruchomieniowego w granicach jego limitów (czas, pamięć), a koszt pojedynczej próby jest znany.** — Archived 2026-10-03 → `context/archive/2026-10-01-image-provider-spike/`. Lesson: —.
- **S-01: użytkownik tworzy postać z imieniem i dokładnie jednym obrazem referencyjnym wyglądu i widzi listę swoich postaci** — Archived 2026-10-03 → `context/archive/2026-10-03-create-character/`. Lesson: —.
- **S-02: użytkownik opisuje scenę po imieniu postaci i dostaje obraz wygenerowany z jej automatycznie dociągniętym obrazem referencyjnym, widząc ciągły sygnał postępu** — Archived 2026-10-09 → `context/archive/2026-10-03-generate-scene-by-name/`. Lesson: —.
- **S-03: użytkownik dostaje tylko obraz zaakceptowany przez model-sędziego (po ewentualnych ponownych próbach), a po wyczerpaniu limitu prób — czytelny komunikat o niepowodzeniu** — Archived 2026-10-11 → `context/archive/2026-10-10-judge-verified-scene/`. Lesson: —.
- **S-04: użytkownik przegląda historię/galerię swoich wygenerowanych scen** — Archived 2026-10-18 → `context/archive/2026-10-18-scene-gallery/`. Lesson: —.
- **S-05: użytkownik podmienia obraz referencyjny postaci albo usuwa postać** — Archived 2026-10-20 → `context/archive/2026-10-18-edit-delete-character/`. Lesson: —.
