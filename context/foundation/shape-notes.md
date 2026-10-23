---
project: "DoodleFam"
context_type: brownfield
created: 2026-10-23
updated: 2026-10-23
product_type: web-app  # no change — existing web-app
target_scale:
  users: small  # no change — jedyny użytkownik
timeline_budget:
  delivery_weeks: 3
  hard_deadline: null
  after_hours_only: true
checkpoint:
  current_phase: 8
  phases_completed: [1, 2, 3, 4, 5, 6, 7]
  gray_areas_resolved:
    - topic: "change category"
      decision: "znacząca funkcja (wiele postaci w scenie) + poprawa wyglądu UI + research/spike (sceny z warstwami) — research bez dostarczania funkcji w v2"
    - topic: "insight"
      decision: "wiele postaci nie jest oczywiste, bo: sędzia musi ocenić każdą postać osobno; generator musi utrzymać kilka referencji naraz; trzeba ustalić wskazanie kilku postaci w opisie sceny"
    - topic: "primary persona scope"
      decision: "jedyny użytkownik — autor aplikacji"
    - topic: "access model"
      decision: "bez zmian — obecne logowanie i płaski model (każde konto widzi tylko swoje dane)"
    - topic: "multi-character acceptance"
      decision: "scena z kilkoma postaciami jest zaakceptowana tylko, gdy każda postać przejdzie sędziego"
    - topic: "attempt budget"
      decision: "ten sam limit prób na scenę i dzienny limit co dziś, niezależnie od liczby postaci"
    - topic: "success criteria roles"
      decision: "główny dowód = scena z dwiema postaciami; ładniejszy UI i odpowiedź z researchu warstw to kryteria dodatkowe"
    - topic: "delivery timeline"
      decision: "ok. 3 tygodnie pracy po godzinach"
    - topic: "characters per scene"
      decision: "od 1 do 5 postaci; scena z jedną postacią dalej możliwa"
    - topic: "FR priorities"
      decision: "FR-005 (spójny, wesoły wygląd) konieczne; FR-006 (czytelność na telefonie) opcjonalne; FR-007 (raport z researchu) konieczne"
    - topic: "business rule"
      decision: "modyfikacja istniejącej reguły: tylko obraz, na którym każda z wybranych postaci przejdzie sędziego, w niezmienionym limicie prób"
    - topic: "existing scenes"
      decision: "istniejące sceny stają się scenami z jedną postacią — nic nie znika"
    - topic: "must preserve"
      decision: "istniejące postacie i sceny dalej widoczne; izolacja danych między kontami; tylko zaakceptowane obrazy + limit prób"
  frs_drafted: 11
  quality_check_status: accepted
---

<!-- v2 shaping session (brownfield). The v1 session is archived at
     context/foundation/archive/shape-notes-2026-10-23-0748.md. -->

## Current System

DoodleFam: zalogowany użytkownik tworzy postacie z jednym obrazem referencyjnym, generuje scenę po imieniu postaci i dostaje tylko obraz zaakceptowany przez model-sędziego (z limitem prób); jest galeria scen oraz edycja i usuwanie postaci. (Opis zaproponowany na podstawie repozytorium, przyjęty przez użytkownika bez poprawek.)

- Użytkownicy dziś: tylko autor aplikacji.
- Wygląd UI: domyślny szablon frameworka.
- Ograniczenia obecnego modelu, które użytkownik akceptuje do zmiany: sędzia sprawdza wygląd jednej postaci; galeria pokazuje przy scenie jedno imię; postaci nie da się usunąć, dopóki ma sceny.

## Vision & Problem Statement

Najbardziej brakuje możliwości dodawania wielu postaci do jednej sceny. Kolejna rzecz: UI to default z frameworka i w tej wersji ma wyglądać już trochę lepiej. Trzeci element to research: czy da się w miarę łatwo dobudować generowanie scenek z warstwami, tak żeby można je było edytować ręcznie — w UI aplikacji albo w oddzielnym programie.

- Research ma na razie pozostać tylko researchem: jego wynik ma rozstrzygnąć, czy kolejna roadmapa pójdzie w stronę manualnej edycji obrazków, czy w stronę większej automatyzacji i sprawdzania jakości.
- Dlaczego wiele postaci nie jest oczywiste: sędzia musi ocenić każdą postać osobno; generator musi utrzymać kilka referencji naraz; trzeba ustalić, jak użytkownik wskazuje kilka postaci w opisie sceny.

## User & Persona

**Primary persona:** autor aplikacji — jedyny użytkownik. Gdyby zmiana coś zepsuła, nikt poza nim by tego nie odczuł.

## Access Control

Logowanie (email + hasło); płaski model uprawnień — każde konto widzi wyłącznie własne postacie i sceny, bez ról. No changes planned — current model preserved.

## Success Criteria

### Primary

Otwieram generator, wybieram dwie postacie, opisuję scenę i dostaję obraz z obiema — zaakceptowany dopiero wtedy, gdy każda z postaci przejdzie weryfikację zgodności wyglądu z jej referencją.

### Secondary

- UI nie wygląda już jak domyślny szablon frameworka — wygląda „już trochę lepiej”.
- Research odpowiada, czy da się w miarę łatwo dobudować generowanie scen z warstwami do ręcznej edycji (w UI aplikacji albo w osobnym programie) — na tyle, żeby wybrać kierunek kolejnej roadmapy: manualna edycja obrazków vs większa automatyzacja i sprawdzanie jakości.

### Guardrails

- Istniejące postacie i sceny dalej widoczne po wdrożeniu v2.
- Izolacja danych między kontami zachowana.
- Użytkownik dostaje wyłącznie obrazy zaakceptowane przez sędziego; limit prób na scenę i dzienny limit bez zmian — także dla scen z kilkoma postaciami.

## Functional Requirements

### Sceny z wieloma postaciami

- FR-001: Użytkownik może w generatorze wybrać od 1 do 5 postaci do jednej sceny. Priority: must-have. Change: modified
  > Socrates: Counter-argument considered: "limit 5 trzeba potwierdzić testem — nie wiadomo, ile postaci dostawca utrzymuje spójnie." Resolution: kept; 5 zostaje, do korekty po pierwszych próbach (otwarte pytanie).
- FR-002: Użytkownik dostaje scenę z wybranymi postaciami tylko wtedy, gdy każda z nich przejdzie weryfikację zgodności wyglądu z jej referencją; limit prób na scenę i dzienny limit jak dziś. Priority: must-have. Change: modified
  > Socrates: Counter-argument considered: "przy 4–5 postaciach limit prób się skończy — szansa, że wszystkie przejdą naraz, maleje." Resolution: kept; akceptuję więcej odrzuceń (częściej komunikat o wyczerpaniu prób).
- FR-003: Galeria przy scenie z kilkoma postaciami pokazuje to, co teraz — z odwołaniem do wszystkich postaci sceny zamiast jednej. Priority: must-have. Change: modified
  > Socrates: Counter-argument considered: "5 imion zatłoczy kartę sceny, zwłaszcza na telefonie." Resolution: kept; jak zmieścić imiona na karcie rozstrzyga się przy pracy nad wyglądem.
- FR-004: Użytkownik nie może usunąć postaci, dopóki istnieje przynajmniej jedna scena z nią (także scena z kilkoma postaciami). Priority: must-have. Change: preserved
  > Socrates: Counter-argument considered: "scena z 5 postaciami blokuje usunięcie każdej z nich." Resolution: kept świadomie; żadna scena nie znika jako skutek uboczny usunięcia postaci.

### Wygląd

- FR-005: Wszystkie strony mają spójny wygląd — jaśniejszy, bardziej wesoły, kojarzący się z rysowaniem. Priority: must-have. Change: modified
  > Socrates: Counter-argument considered: brak — zaproponowane kontry ("wesoły" niemierzalny; ryzyko dla terminu) odrzucone. Resolution: kept as written.
- FR-006: Aplikacja jest czytelna na telefonie. Priority: nice-to-have. Change: modified
  > Socrates: Counter-argument considered: "generowanie robisz przy komputerze, z telefonu najwyżej przeglądasz." Resolution: kept jako nice-to-have.

### Research

- FR-007: Autor dostaje krótki raport z rekomendacją, czy da się w miarę łatwo dobudować generowanie scen z warstwami do ręcznej edycji (w UI aplikacji albo w osobnym programie) — oparty na krótkim eksperymencie, nie tylko na lekturze. Priority: must-have. Change: new
  > Socrates: Counter-argument considered: "raport bez próby jest teorią — odpowiedź łatwo/trudno jest wiarygodna dopiero po realnej próbie." Resolution: kept, doprecyzowane — raport opiera się na krótkim eksperymencie.

### Zachowane i powiązane możliwości

- FR-008: Użytkownik może tworzyć postacie i edytować je (obraz referencyjny, nazwa) jak dziś. Priority: must-have. Change: preserved
  > Socrates: Counter-argument considered: brak — zaproponowane kontry (podmiana obrazu a stare sceny; rename a opis sceny) odrzucone. Resolution: kept as written.
- FR-009: Użytkownik może usunąć scenę w galerii (z potwierdzeniem) jak dziś. Priority: must-have. Change: preserved
  > Socrates: Counter-argument considered: "usunięcie sceny z kilkoma postaciami usuwa ją w całości, dla wszystkich postaci." Resolution: kept; scena to jeden obraz.
- FR-010: Każde konto widzi wyłącznie własne postacie i sceny. Priority: must-have. Change: preserved
  > Socrates: Counter-argument considered: "autor jest jedynym użytkownikiem — nikt nie sprawdzi izolacji." Resolution: kept; tani bezpiecznik na wypadek wpuszczenia kogoś jeszcze.
- FR-011: Gdy limit prób się wyczerpie, użytkownik dostaje czytelny komunikat zamiast obrazu — przy scenie z kilkoma postaciami komunikat wskazuje, które postacie nie przeszły weryfikacji. Priority: must-have. Change: modified
  > Socrates: Counter-argument considered: "przy kilku postaciach ogólny komunikat nie mówi, która postać zawiodła." Resolution: revised — komunikat wskazuje postacie, które nie przeszły weryfikacji (preserved → modified).

## User Stories

### US-01: Użytkownik generuje scenę z dwiema postaciami

- **Given** jestem zalogowany i mam co najmniej dwie postacie z obrazami referencyjnymi
- **When** otwieram generator, wybieram dwie postacie i opisuję scenę
- **Then** dostaję obraz z obiema postaciami, zaakceptowany dopiero wtedy, gdy każda z nich przejdzie weryfikację wyglądu; scena trafia do galerii z odwołaniem do obu postaci
- Wcześniej: dało się wybrać tylko jedną postać, a sędzia sprawdzał wygląd jednej postaci.

## Business Logic

Do użytkownika trafia tylko obraz, na którym wygląd każdej z wybranych postaci jest zgodny z jej referencją według osobnego sędziego, w ramach niezmienionego limitu prób.

Dziś reguła obejmuje jedną postać: system generuje obraz z jej referencją, sędzia ocenia zgodność wyglądu, a przy odrzuceniu próba się powtarza do limitu. Ta zmiana modyfikuje regułę tak, że obejmuje od 1 do 5 postaci wybranych do sceny.

Wejście to wybrane postacie (każda z własnym obrazem referencyjnym) i opis sceny. Wynik to jeden zaakceptowany obraz albo — po wyczerpaniu limitu — komunikat wskazujący, które postacie nie przeszły weryfikacji. Użytkownik spotyka regułę w generatorze scen, a jej skutek w galerii.

## Constraints & Preserved Behavior

- Istniejące sceny (wszystkie mają dziś jedną postać) stają się scenami z jedną postacią — nic nie znika, są widoczne w galerii i blokują usunięcie swojej postaci jak dziś.
- Obecny dostawca generowania obrazów musi przyjąć kilka obrazów referencyjnych (do 5) w jednej próbie — do potwierdzenia przed planowaniem.
- Istniejące automatyczne kontrole (lint, typy, build, testy izolacji, testy e2e) dalej przechodzą po każdej zmianie; poza tym brak szczególnych ograniczeń — krótka przerwa przy wdrożeniu jest akceptowalna (jedyny użytkownik).
- Zachowane bez zmian: izolacja danych między kontami; tylko zaakceptowane obrazy; limit prób na scenę i dzienny limit; blokada usuwania postaci, dopóki ma choć jedną scenę.

## Non-Functional Requirements

- Ciągły, widoczny sygnał postępu przy każdym generowaniu dłuższym niż kilka sekund — także przy scenach z kilkoma postaciami, które mogą trwać dłużej.
- Strony czytelne na wąskim ekranie (ok. 400 px) bez przewijania w bok (mierzalna wersja FR-006, które jest opcjonalne).

## Non-Goals

- **Edycja warstw / ręczna edycja obrazów** — v2 daje tylko raport z rekomendacją (FR-007); żadnej funkcji warstw ani edycji, nawet jeśli research wyjdzie pozytywnie.
- **Weryfikacja stylu i humoru** — sędzia dalej sprawdza wyłącznie wygląd postaci, nie styl rysunku ani „śmieszność”.
- **Wiele referencji na postać** — każda postać dalej ma dokładnie jeden obraz referencyjny; v2 to wiele postaci w scenie, nie wiele obrazów na postać.
- **Usuwanie hurtowe / nowe zasady usuwania** — usuwanie scen i postaci zostaje jak dziś (FR-004, FR-009): bez usuwania wielu naraz i bez automatycznego znikania powiązanych scen przy usuwaniu postaci.

## Open Questions

1. **Czy limit 5 postaci w scenie się utrzyma?** — Owner: user. Block: no (FR-001 zakłada max 5; do korekty po pierwszych próbach, jeśli spójność wyglądu spada).
2. **Czy obecny dostawca generowania obrazów przyjmuje do 5 obrazów referencyjnych w jednej próbie?** — Owner: user. Block: no (warunek FR-001/FR-002; do potwierdzenia przed planowaniem).

## Quality cross-check

Wszystkie elementy obecne (Access Control, Business Logic, Project artifacts, Timeline-cost ack, Non-Goals, Preserved behavior) — status: accepted, bez luk.
