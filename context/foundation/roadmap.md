---
project: DoodleFam
version: 1
status: draft
created: 2026-09-27
updated: 2026-12-28
prd_version: 2
main_goal: speed
top_blocker: external
milestone_id: multi-character-scenes
milestone_seq: 2
milestone_status: open
---

# Roadmap: DoodleFam

> Derived from `context/foundation/prd-v2.md` (v2, brownfield) + auto-researched codebase baseline.
> Edit-in-place; the next milestone continues this file. Archive only when an independent roadmap replaces it.
> Slices below are listed in dependency order. The "At a glance" table is the index.
> Identyfikatory M-2 kontynuują numerację M-1 (F-03, S-06…), żeby nie myliły się z wpisami w `## Done`. `PRD refs` wskazują na `prd-v2.md`.

## Milestone

**M-2: Sceny z wieloma postaciami** — Status: open

- **Intent:** Jedyny użytkownik wybiera od 1 do 5 postaci, opisuje scenę i dostaje obraz zaakceptowany dopiero wtedy, gdy każda postać przejdzie weryfikację wyglądu (w niezmienionym limicie prób); przy okazji aplikacja dostaje spójny, wesoły wygląd, a raport z researchu warstw rozstrzyga kierunek kolejnej roadmapy.
- **Source materials:** `context/foundation/prd-v2.md` (v2)
- **Done when:** every F-NN and S-NN below is `done`.
- **Scope anchors:** FR-001, FR-002, FR-003, FR-004, FR-005, FR-007, FR-008, FR-009, FR-010, FR-011 (konieczne), US-01; FR-006 (opcjonalne) odłożone; Guardrails (istniejące sceny, izolacja, tylko zaakceptowane obrazy + limit prób).

## Vision recap

Najbardziej brakuje możliwości umieszczenia kilku postaci w jednej scenie; obecny wygląd to domyślny szablon, który ma zacząć wyglądać lepiej; a research ma odpowiedzieć, czy da się w miarę łatwo generować sceny z warstwami do ręcznej edycji. Wynik tego researchu zdecyduje, czy kolejna roadmapa pójdzie w ręczną edycję obrazków, czy w większą automatyzację i sprawdzanie jakości. Nie zmienia się główna obietnica produktu: do użytkownika trafia tylko obraz, na którym wygląd postaci przeszedł weryfikację — teraz każdej z wybranych postaci.

## North star

**S-06: Użytkownik wybiera dwie (do pięciu) postacie, opisuje scenę i dostaje obraz zaakceptowany dla każdej z nich** — to wprost główne kryterium sukcesu PRD v2, więc stoi zaraz za jedynym fundamentem, od którego zależy; przy celu „szybkie dowiezienie” wszystko inne idzie za nim albo równolegle.

> „Gwiazda przewodnia” (north star) oznacza tu najmniejszy kawałek od początku do końca, którego dowiezienie udowadnia, że zmiana działa — dlatego stoi tak wcześnie, jak pozwalają jego wymagania wstępne.

## At a glance

| ID   | Change ID                    | Outcome (user can …)                                                                                                     | Prerequisites | PRD refs                              | Status   |
| ---- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------- | ------------------------------------- | -------- |
| F-03 | multi-reference-spike        | (foundation) potwierdzone, ile postaci (2–5) generator utrzymuje spójnie w jednej próbie i jak sędzia ocenia każdą osobno | —             | FR-001, FR-002, Open Questions 1–2    | done |
| S-06 | multi-character-scene        | użytkownik wybiera od 1 do 5 postaci i dostaje obraz zaakceptowany dla każdej z nich                                     | F-03          | US-01, FR-001, FR-002, FR-010         | done        |
| S-07 | multi-character-gallery      | użytkownik widzi w galerii sceny z odwołaniem do wszystkich postaci i zarządza nimi jak dziś                             | S-06          | FR-003, FR-004, FR-008, FR-009        | proposed |
| S-08 | failed-characters-message    | użytkownik po wyczerpaniu prób widzi, które postacie nie przeszły weryfikacji                                            | S-06          | FR-011                                | in-progress |
| S-09 | drawing-look                 | użytkownik widzi na wszystkich stronach spójny, jaśniejszy, wesoły wygląd kojarzący się z rysowaniem                     | —             | FR-005                                | done        |
| S-10 | layers-research              | autor dostaje krótki raport z rekomendacją o scenach z warstwami, oparty na krótkim eksperymencie                       | —             | FR-007                                | ready    |

## Streams

Navigation aid — groups items that share a Prerequisites chain. Canonical ordering still lives in the dependency graph below; this table is the proposed reading order across parallel tracks.

| Stream | Theme              | Chain                                 | Note                                                                                   |
| ------ | ------------------ | ------------------------------------- | -------------------------------------------------------------------------------------- |
| A      | Wiele postaci      | `F-03` → `S-06` → `S-07` → `S-08`     | Ścieżka gwiazdy przewodniej; S-07 i S-08 mogą iść równolegle po S-06.                  |
| B      | Wygląd             | `S-09`                                | Niezależny od A; przy „szybkim dowiezieniu” idzie równolegle, nie przed gwiazdą.       |
| C      | Research warstw    | `S-10`                                | Niezależny; jego wynik zasila wybór kolejnego kamienia milowego, nie M-2.              |

## Baseline

What's already in place in the codebase as of `2026-10-23` (auto-researched + user-confirmed).
Foundations below assume these are present and do NOT re-scaffold them.

- **Frontend:** partial — Astro + React + Tailwind + shadcn/ui, ale domyślne tokeny wyglądu (`src/styles/global.css`) i jeden wspólny komponent (`src/components/ui/button.tsx`); strony stylowane ręcznie — brak wspólnego systemu wyglądu pod FR-005.
- **Backend / API:** present — trasy domenowe postaci, scen i galerii (`src/pages/api/characters/*`, `src/pages/api/scenes/*`); pętla generowania i weryfikacji z limitem prób — ale generator i sędzia przyjmują jedną referencję (`src/lib/services/ai/imageGenerator.ts:22`, `src/lib/services/ai/judge.ts:92`).
- **Data:** partial — postacie, sceny i próby z izolacją kont i testem izolacji; scena wskazuje dokładnie jedną postać (`src/lib/services/scenes.ts:87`), więc wiele postaci w scenie wymaga zmiany modelu.
- **Auth:** present — logowanie, middleware chroniący trasy (`src/middleware.ts`).
- **Deploy / infra:** present — Worker, CI (lint, typy, build, test izolacji, smoke) (`.github/workflows/ci.yml`); testy e2e tylko lokalnie.
- **Observability:** partial — logi platformy + `console.error`; brak śledzenia kosztów i błędów generowania.

## Foundations

### F-03: Spike wieloreferencyjny

- **Outcome:** (foundation) jedno wywołanie generatora z 2–5 referencjami i ocena sędziego dla każdej postaci osobno działają z produkcyjnego środowiska; wiadomo, przy ilu postaciach wygląd się utrzymuje i ile kosztuje próba przy N postaciach.
- **Change ID:** multi-reference-spike
- **PRD refs:** FR-001, FR-002, Open Questions 1–2
- **Unlocks:** S-06 (gwiazda przewodnia); rozstrzyga Open Roadmap Questions 1 i 2 (limit 5 postaci, dostawca a kilka referencji)
- **Prerequisites:** —
- **Parallel with:** S-09, S-10
- **Blockers:** —
- **Unknowns:**
  - Jeśli obecny dostawca nie utrzymuje spójności przy kilku referencjach — zmiana dostawcy czy obniżenie limitu? — Owner: user. Block: no.
- **Risk:** Główne ryzyko M-2 jest zewnętrzne (możliwości dostawcy); sprawdzenie go jednym wywołaniem, zanim S-06 zmieni model danych i pętlę, chroni przed przebudową w połowie.
- **Status:** done

## Slices

### S-06: Scena z wieloma postaciami

- **Outcome:** użytkownik wybiera w generatorze od 1 do 5 postaci, opisuje scenę i dostaje obraz zaakceptowany dopiero wtedy, gdy każda z postaci przejdzie weryfikację wyglądu, w niezmienionym limicie prób; istniejące sceny zostają scenami z jedną postacią.
- **Change ID:** multi-character-scene
- **PRD refs:** US-01, FR-001, FR-002, FR-010
- **Prerequisites:** F-03
- **Parallel with:** S-09, S-10
- **Blockers:** —
- **Unknowns:**
  - Ostateczny limit postaci (5 albo mniej) — wynika z F-03. — Owner: user. Block: no.
- **Risk:** Zmienia regułę domenową i model sceny naraz; izolacja kont i „tylko zaakceptowane obrazy” muszą przetrwać zmianę modelu, a stare sceny nie mogą zniknąć.
- **Status:** done

### S-07: Galeria i zarządzanie przy wielu postaciach

- **Outcome:** użytkownik widzi w galerii przy scenie z kilkoma postaciami to, co teraz, z odwołaniem do wszystkich postaci; tworzenie, edycja i usuwanie postaci oraz usuwanie scen działają jak dziś, a postaci nie da się usunąć, dopóki występuje w jakiejkolwiek scenie.
- **Change ID:** multi-character-gallery
- **PRD refs:** FR-003, FR-004, FR-008, FR-009
- **Prerequisites:** S-06
- **Parallel with:** S-08, S-09, S-10
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Głównie ochrona zachowanego zachowania (blokada usuwania, zmiana nazwy widoczna przy starych scenach) po zmianie modelu z S-06.
- **Status:** proposed

### S-08: Komunikat o postaciach, które nie przeszły

- **Outcome:** użytkownik po wyczerpaniu limitu prób dostaje czytelny komunikat zamiast obrazu, który przy scenie z kilkoma postaciami wskazuje, które postacie nie przeszły weryfikacji.
- **Change ID:** failed-characters-message
- **PRD refs:** FR-011
- **Prerequisites:** S-06
- **Parallel with:** S-07, S-09, S-10
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Przy 4–5 postaciach wyczerpanie prób będzie częste (świadomie zaakceptowane w PRD), więc komunikat jest tym, co użytkownik zobaczy najczęściej przy dużych scenach.
- **Status:** in-progress

### S-09: Wygląd kojarzący się z rysowaniem

- **Outcome:** użytkownik widzi na wszystkich stronach spójny wygląd — jaśniejszy, bardziej wesoły, kojarzący się z rysowaniem — zamiast domyślnego szablonu.
- **Change ID:** drawing-look
- **PRD refs:** FR-005
- **Prerequisites:** —
- **Parallel with:** F-03, S-06, S-07, S-08, S-10
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Dotyka wszystkich stron, w tym tych, które zmieniają S-06/S-07; robiony równolegle może wymagać drobnego dopasowania zmienionych stron (Open Roadmap Question 4).
- **Status:** done

### S-10: Raport o scenach z warstwami

- **Outcome:** autor dostaje krótki raport z rekomendacją, czy da się w miarę łatwo dobudować generowanie scen z warstwami do ręcznej edycji (w UI aplikacji albo w osobnym programie), oparty na krótkim eksperymencie.
- **Change ID:** layers-research
- **PRD refs:** FR-007
- **Prerequisites:** —
- **Parallel with:** F-03, S-06, S-07, S-08, S-09
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Research bez granic może zjeść czas na gwiazdę przewodnią; PRD wyklucza dostarczanie funkcji warstw w v2, więc wynikiem jest tylko raport.
- **Status:** ready

## Backlog Handoff

| Roadmap ID | Change ID                 | Suggested issue title                                         | Ready for `/10x-plan` | Notes                                  |
| ---------- | ------------------------- | ------------------------------------------------------------- | --------------------- | -------------------------------------- |
| F-03       | multi-reference-spike     | Spike: generator i sędzia z 2–5 referencjami                  | yes                   | Run `/10x-plan multi-reference-spike`  |
| S-06       | multi-character-scene     | Scena z wieloma postaciami (każda musi przejść sędziego)      | no                    | Czeka na F-03                          |
| S-07       | multi-character-gallery   | Galeria i zarządzanie postaciami przy scenach wielopostaciowych | no                  | Czeka na S-06                          |
| S-08       | failed-characters-message | Komunikat wskazujący postacie, które nie przeszły weryfikacji | no                    | Czeka na S-06                          |
| S-09       | drawing-look              | Spójny, wesoły wygląd wszystkich stron                        | yes                   | Run `/10x-plan drawing-look`           |
| S-10       | layers-research           | Research: sceny z warstwami do ręcznej edycji — raport        | yes                   | Run `/10x-plan layers-research`        |

## Open Roadmap Questions

1. **Czy limit 5 postaci w scenie się utrzyma?** — Owner: user. Block: no (FR-001 zakłada max 5; do korekty po pierwszych próbach, jeśli spójność wyglądu spada). Rozstrzyga F-03.
2. **Czy obecny dostawca generowania obrazów przyjmuje do 5 obrazów referencyjnych w jednej próbie?** — Owner: user. Block: no (warunek FR-001/FR-002; do potwierdzenia przed planowaniem). Rozstrzyga F-03.
3. **Jaka jest kluczowa architektura i stack obecnego systemu?** — Owner: user. Block: no (sesja v2 nie opisała stacku; wymagane w Current System Overview). Częściowo odpowiedziane w `## Baseline` i `context/foundation/tech-stack.md`.
4. **Czy nowy wygląd (S-09) robić przed, równolegle czy po zmianach stron generatora i galerii (S-06/S-07)?** — Owner: user. Block: no (S-09 nie zależy od nich; równolegle grozi drobnym dopasowaniem zmienionych stron, po — opóźnia FR-005).
5. **Co z trwającą generacją, gdy użytkownik zamknie kartę?** Pętla żyje tylko tak długo jak połączenie, a dostawca AI nalicza koszt dalej (`infrastructure.md`). — Owner: user. Block: no (przeniesione z M-1; przy kilku postaciach generacja trwa dłużej — dotyczy S-06).

## Parked

- **Czytelność na telefonie (FR-006, opcjonalne)** — Why parked: cel „szybkie dowiezienie” odkłada to, co niekonieczne; wraca po S-09 (spójny wygląd może ją przynieść niemal za darmo; NFR: ok. 400 px bez przewijania w bok).
- **Edycja warstw / ręczna edycja obrazów** — Why parked: PRD v2 §Non-Goals; v2 daje tylko raport (S-10).
- **Weryfikacja stylu i humoru** — Why parked: PRD v2 §Non-Goals.
- **Wiele referencji na postać** — Why parked: PRD v2 §Non-Goals.
- **Usuwanie hurtowe / nowe zasady usuwania** — Why parked: PRD v2 §Non-Goals.
- **Publiczne udostępnianie/eksport dziennika** — Why parked: PRD v1 §Non-Goals, nadal poza zakresem.
- **Generowanie w tle (poza żądaniem użytkownika)** — Why parked: synchroniczna pętla zostaje; wraca, jeśli Open Roadmap Question 5 okaże się krytyczne.
- **Generowanie postaci z opisu** (pomysł 2026-12-27) — użytkownik tworzy postać bez własnego obrazu: opisuje wygląd, aplikacja generuje obraz referencyjny do akceptacji i zapisuje go jak dziś wgrany. Why parked: poza zakresem PRD v2 (FR dotyczą postaci z wgranym obrazem); kandydat na M-3.
- **Status generacji z opiniami sędziego i ostatnia próba przy porażce** (pomysł 2026-12-27) — w trakcie generowania użytkownik widzi, która to próba i co sędzia zakwestionował (per postać), a po wyczerpaniu limitu dostaje ostatni odrzucony obraz z uzasadnieniem zamiast samego komunikatu. Why parked: wykracza poza S-08 (S-08 wskazuje tylko, które postacie nie przeszły) i łamie dzisiejszą zasadę „do użytkownika trafia tylko zaakceptowany obraz” — wymaga decyzji produktowej (np. wyraźnie oznaczony podgląd odrzuconej próby, bez zapisu w galerii). Dane już są: `scene_attempts.reasons` i `character_results` (S-06). Kandydat na M-3; część „które postacie i dlaczego” może wejść do S-08, jeśli zdecydujesz przy jego planowaniu.
- **Parametry postaci (np. wzrost, wiek/rozmiar)** (pomysł 2026-12-27) — postać dostaje opcjonalne cechy liczbowe/opisowe, które generator dostaje w prompcie, a sędzia porównuje względnie między postaciami, żeby przy kilku postaciach zachować proporcje. Why parked: nowe pola modelu danych spoza PRD v2; kandydat na M-3. Motywacja: S-06 faza 1 pokazała, że ani Haiku, ani Sonnet nie wyłapują błędów skali z samego obrazu (`context/archive/2026-12-25-multi-character-scene/change.md`).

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
- **S-09: użytkownik widzi na wszystkich stronach spójny wygląd — jaśniejszy, bardziej wesoły, kojarzący się z rysowaniem — zamiast domyślnego szablonu.** — Archived 2026-11-13 → `context/archive/2026-11-13-drawing-look/`. Lesson: —.
- **F-03: (foundation) jedno wywołanie generatora z 2–5 referencjami i ocena sędziego dla każdej postaci osobno działają z produkcyjnego środowiska; wiadomo, przy ilu postaciach wygląd się utrzymuje i ile kosztuje próba przy N postaciach.** — Archived 2026-12-25 → `context/archive/2026-10-23-multi-reference-spike/`. Lesson: —.
- **S-06: użytkownik wybiera w generatorze od 1 do 5 postaci, opisuje scenę i dostaje obraz zaakceptowany dopiero wtedy, gdy każda z postaci przejdzie weryfikację wyglądu, w niezmienionym limicie prób; istniejące sceny zostają scenami z jedną postacią.** — Archived 2026-12-26 → `context/archive/2026-12-25-multi-character-scene/`. Lesson: —.
