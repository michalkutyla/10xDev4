---
project: "DoodleFam"
context_type: greenfield
product_type: web-app
target_scale:
  users: small
  qps: low
  data_volume: small
created: 2026-09-15
updated: 2026-09-15
timeline_budget:
  mvp_weeks: 3
  hard_deadline: 2026-11-04
  after_hours_only: true
checkpoint:
  current_phase: 8
  phases_completed: [1, 2, 3, 4, 5, 6, 7]
  gray_areas_resolved:
    - topic: "auth model"
      decision: "login (email+hasło / OAuth), płaski model uprawnień — bez ról admin/member"
    - topic: "MVP first flow timeline"
      decision: "konto → postać + referencje → jedna scena → jeden przebieg weryfikatora (tylko wygląd) mieści się w ~3 tygodniach pracy po godzinach"
    - topic: "pain category"
      decision: "tarcie w istniejącym workflow (da się zrobić w ChatGPT, ale wymaga żmudnych poprawek i powtórzeń)"
    - topic: "insight"
      decision: "weryfikacja jako osobny krok — rozdzielenie generowania od oceny (drugi model jako sędzia) to wzorzec, którego pojedyncze zapytanie do chata nie realizuje"
    - topic: "primary persona scope"
      decision: "hobbyści/twórcy indywidualni w wielu miejscach (multi-user, każdy z własnymi postaciami i stylem)"
  frs_drafted: 9
  quality_check_status: accepted
---

# Shape Notes

## Vision & Problem Statement

Twórcy chcący robić komiksowe "dzienniki cwaniaczka" z powracającymi postaciami w konkretnym stylu rysunkowym dziś generują obrazy w konsumenckich narzędziach (np. ChatGPT, Gemini) — da się to zrobić, ale utrzymanie spójnego wyglądu postaci i stylu między kolejnymi generacjami wymaga żmudnych ręcznych poprawek i powtarzania promptów, albo akceptacji niespójności. Uczestnik potwierdził to praktycznie: test z Gemini pokazał, że zachowanie wyglądu postaci działa częściowo, ale występuje drift wyglądu i błędy logiczne.

Rozdzielenie generowania od oceny — osobny model weryfikujący jako "sędzia" sprawdzający zgodność wyglądu postaci, stylu/konwencji (docelowo też humoru) — to wzorzec, którego pojedyncze zapytanie do chata nie realizuje. To jest insight, na którym opiera się przewaga tego narzędzia nad samodzielnym używaniem ChatGPT.

## User & Persona

Hobbyści/twórcy indywidualni — wielu niezależnych użytkowników, każdy z własnymi postaciami i wybranym stylem rysunkowym (multi-user, nie projekt jednoosobowy). Sięgają po narzędzie, gdy chcą wygenerować kolejną scenę/wpis dziennika z już ustaloną postacią i oczekują, że postać i styl będą wyglądać spójnie jak w poprzednich wpisach.

## Access Control

Login (email+hasło lub OAuth) wymagany do korzystania z aplikacji. Płaski model uprawnień — każdy zalogowany użytkownik zarządza wyłącznie własnymi postaciami, obrazami referencyjnymi i wygenerowanymi wpisami dziennika; brak ról admin/member w MVP. Niezalogowany użytkownik trafiający na chronioną trasę jest kierowany do logowania.

## Success Criteria

### Primary
- Użytkownik zakłada konto, tworzy postać z obrazem(-ami) referencyjnym(i), opisuje scenę po imieniu postaci i otrzymuje wygenerowany obraz, który przeszedł jeden przebieg weryfikatora sprawdzającego zgodność wyglądu postaci.

### Secondary
- (brak dodatkowych kryteriów na tym etapie — uczestnik nie wskazał nic ponad Primary)

### Guardrails
- Dane i obrazy (referencyjne oraz wygenerowane) jednego użytkownika są izolowane od innych użytkowników — brak wycieku między kontami.
- Koszt generacji na jedną scenę pozostaje pod kontrolą — pętla retry przy odrzuceniach przez weryfikator nie generuje niekontrolowanych kosztów API (np. limit liczby prób).

## Functional Requirements

### Uwierzytelnianie
- FR-001: Użytkownik może założyć konto i zalogować się (email+hasło lub OAuth). Priority: must-have
  > Socrates: Counter-argument considered: "konto zwiększa tarcie na wejściu — każdy
  > dodatkowy krok przed pierwszą wartością zmniejsza szansę, że nowy użytkownik w
  > ogóle zobaczy wygenerowaną scenę." Resolution: kept as must-have — guardrail
  > izolacji danych między użytkownikami (multi-user) wymaga tożsamości; tarcie
  > akceptowane jako koszt.

### Postacie
- FR-002: Użytkownik może utworzyć postać z nazwą i dokładnie jednym obrazem referencyjnym wyglądu. Priority: must-have
  > Socrates: Counter-argument considered: "jeden obraz referencyjny to za mało dla
  > rzetelnej weryfikacji wyglądu przez model-sędziego." Resolution: kept jako
  > dokładnie jeden obraz w MVP — najmniejszy zakres; wsparcie wielu obrazów
  > referencyjnych per postać to rozszerzenie po pierwszym milestone.
- FR-003: Użytkownik może ustalić styl rysunkowy przez podanie obrazów referencyjnych stylu. Priority: nice-to-have
  > Socrates: Counter-argument considered: "to rozszerza zakres MVP ponad ustalony
  > pierwszy milestone (który mówił tylko o weryfikacji wyglądu)." Resolution:
  > zdegradowane do nice-to-have — MVP działa z jednym domyślnym stylem;
  > konfigurowalny styl per użytkownik dochodzi w kolejnej iteracji.
- FR-004: Użytkownik może przeglądać listę własnych postaci oraz historię/galerię wygenerowanych scen. Priority: must-have
  > Socrates: Counter-argument considered: brak realnej alternatywy — bez tego
  > użytkownik nie może zweryfikować, że cokolwiek powstało. Resolution: kept jako
  > must-have, bez zmian.
- FR-005: Użytkownik może edytować obrazy referencyjne postaci lub usunąć postać. Priority: must-have
  > Socrates: Counter-argument considered: "bez usuwania/edycji użytkownik nie może
  > naprawić złego obrazu referencyjnego i utknie z niespójną postacią."
  > Resolution: podniesione z nice-to-have do must-have — kontrargument uznany za
  > silniejszy niż koszt dodatkowej pracy.

### Generowanie i weryfikacja
- FR-006: Użytkownik może opisać scenę i podać imię postaci; system automatycznie dociąga jej obrazy referencyjne przy generowaniu. Priority: must-have
  > Socrates: Counter-argument considered: "dopasowanie po samym imieniu jest
  > niejednoznaczne, jeśli użytkownik ma więcej niż jedną postać o tej samej
  > nazwie." Resolution: kept jako must-have — to sedno przewagi nad ręcznym
  > wklejaniem referencji w ChatGPT; kolizja nazw pozostaje otwartym pytaniem
  > implementacyjnym (patrz Open Questions).
- FR-007: System weryfikuje zgodność wyglądu wygenerowanej postaci względem jej obrazów referencyjnych przez osobny model-sędzię; przy odrzuceniu generuje ponownie do limitu prób. Priority: must-have
  > Socrates: Counter-argument considered: "model-sędzia może być równie zawodny
  > jak generator, dając fałszywe poczucie bezpieczeństwa zamiast realnej
  > poprawy." Resolution: kept jako must-have — to cały sens produktu względem
  > gotowego ChatGPT; ryzyko zawodności weryfikatora zostaje jako coś do
  > zweryfikowania podczas budowy, nie powód do usunięcia FR.
- FR-008: System weryfikuje zgodność stylu rysunkowego wygenerowanego obrazu względem obrazów referencyjnych stylu. Priority: nice-to-have
  > Socrates: Counter-argument considered: brak silnego kontrargumentu — spójne z
  > decyzją o FR-003 (styl w ogóle nie jest konfigurowalny w MVP, więc nie ma
  > jeszcze czego weryfikować). Resolution: kept jako nice-to-have.
- FR-009: System weryfikuje, czy wygenerowana scena jest śmieszna / zgodna z konwencją "dziennika cwaniaczka". Priority: nice-to-have
  > Socrates: Counter-argument considered: "ocena `czy jest śmieszne` jest
  > subiektywna i może pochłonąć nieproporcjonalnie dużo czasu na strojenie
  > promptu" (ryzyko nazwane już w rozmowie idea-check). Resolution: kept jako
  > nice-to-have, świadomie odsunięte na po ustabilizowaniu pętli wyglądu.

## Business Logic

System automatycznie ocenia każdy wygenerowany obraz pod kątem zgodności z zapisanym wyglądem postaci i odrzuca/ponawia generację, dopóki wynik nie spełni tego warunku (w granicach limitu prób).

Reguła konsumuje jako input: obraz referencyjny wyglądu przypisany do nazwanej postaci oraz opis sceny podany przez użytkownika. Jej wynikiem jest pojedynczy obraz sceny, który — w odróżnieniu od surowego wyniku generatora — został sprawdzony pod kątem zgodności wyglądu postaci, zanim trafił do użytkownika.

Użytkownik spotyka tę regułę niebezpośrednio: nie widzi procesu oceny ani ewentualnych odrzuconych prób pośrednich (chyba że limit prób zostanie wyczerpany, patrz US-01) — widzi wyłącznie końcowy, zaakceptowany obraz albo komunikat o niepowodzeniu po wyczerpaniu prób.

## Non-Functional Requirements

- Użytkownik widzi ciągły, widoczny sygnał postępu przez cały czas trwania pętli generowania+weryfikacji (w tym podczas ewentualnych ponownych prób), zamiast długiej ciszy bez informacji zwrotnej.
- Postacie, obrazy referencyjne i wygenerowane sceny jednego użytkownika nigdy nie są widoczne ani dostępne dla innego użytkownika.
- Produkt jest używalny na typowych, aktualnych przeglądarkach/urządzeniach bez dodatkowych wymagań sprzętowych po stronie użytkownika.

## Non-Goals

- **Weryfikacja stylu rysunkowego** — sprawdzana zgodność w MVP obejmuje tylko wygląd postaci, nie styl (FR-008 poza zakresem MVP).
- **Weryfikacja humoru/konwencji "cwaniaczka"** — ocena "czy jest śmieszne" celowo odsunięta na po ustabilizowaniu pętli wyglądu; ryzyko: subiektywna ocena może pochłonąć nieproporcjonalnie dużo czasu na strojenie promptu (FR-009 poza zakresem MVP).
- **Konfigurowalny styl per użytkownik** — MVP działa z jednym domyślnym stylem; wielość stylów per użytkownik to rozszerzenie po pierwszym milestone (FR-003 poza zakresem MVP jako nice-to-have).
- **Publiczne udostępnianie/eksport dziennika** — brak linków publicznych, eksportu do PDF czy udostępniania w social media; MVP to wyłącznie podgląd we własnym koncie.

## Quality cross-check

Wszystkie elementy obecne — brak luk do zapisania.

- Access Control: present
- Business Logic: present
- Project artifacts: present
- Timeline-cost ack: present (3-tygodniowy MVP, poniżej progu wymagającego dodatkowej zgody)
- Non-Goals: present

## User Stories

### US-01: Użytkownik generuje scenę ze spójną postacią

- **Given** zalogowany użytkownik, który utworzył postać z obrazem referencyjnym wyglądu
- **When** wpisuje opis sceny wraz z imieniem tej postaci i uruchamia generowanie
- **Then** otrzymuje obraz sceny, który przeszedł weryfikację zgodności wyglądu postaci (a jeśli weryfikator odrzucił wynik — system spróbował ponownie w granicach limitu prób)

#### Acceptance Criteria
- System sam odnajduje obrazy referencyjne postaci po podanym imieniu — użytkownik nie wkleja ich ręcznie przy opisie sceny
- Obraz zwrócony użytkownikowi przeszedł co najmniej jeden przebieg weryfikatora zgodności wyglądu
- Po wyczerpaniu limitu prób retry system komunikuje użytkownikowi, że nie udało się uzyskać zgodnego wyniku (zamiast cicho zwrócić niespójny obraz)
