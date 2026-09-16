# Idea Check — generator "dziennika cwaniaczka"

Data rozmowy: 2026-09-15

## Pomysł (opis uczestnika)

Narzędzie do generowania dzienników w formie "dziennika cwaniaczka":

- Tworzenie postaci przez użytkownika.
- Generowanie obrazów, które utrzymują styl konkretnego rysownika oraz wygląd
  danej postaci między kolejnymi generacjami.
- Pętla feedbacku między modelem generującym a modelem weryfikującym, który
  sprawdza: trzymanie się konwencji/stylu, bycie śmiesznym, zachowanie
  wyglądu postaci.
- Cel: działać lepiej niż samodzielne użycie ChatGPT, dzięki tej pętli
  weryfikacji.
- Obrazy referencyjne postaci zapisywane na koncie użytkownika — wystarczy
  podać imię postaci przy opisie sceny, system sam odnajduje jak ma wyglądać.

### Rozszerzenia potwierdzone przez uczestnika w trakcie rozmowy

- Wielu użytkowników (nie tylko projekt prywatny/jednoosobowy).
- Styl rysunkowy ustalany na starcie przez podanie obrazów referencyjnych
  (nie jeden z góry narzucony styl).

## Kontekst uczestnika

- Doświadczenie: ok. 15 lat jako programista; z pracą w środowisku agentowym
  (agentic AI-assisted dev) dopiero od niedawna.
- Dostępny czas: ok. 4h/tydzień.
- Planowany termin oddania: Termin 1 — 4 listopada 2026, 23:59 (założenie:
  strefa Europe/Warsaw — nie potwierdzone w źródle).
- Feasibility check już wykonany przez uczestnika: próba z Gemini — generacja
  z zachowaniem wyglądu postaci działa, ale występuje drift wyglądu i błędy
  logiczne. To właśnie ma rozwiązać planowana pętla generator-weryfikator.

## Ocena

- Pomysł ma realną logikę domenową (pętla weryfikacji, docelowo też
  ekstrakcja/stosowanie stylu z obrazów referencyjnych) — nie jest to pusty
  CRUD.
- Najbardziej ryzykowne założenie (czy da się w ogóle zachować wygląd
  postaci między generacjami) zostało już sprawdzone praktycznie przez
  uczestnika przed rozmową.
- Budżet czasu: ~7 tygodni do 4.11.2026 przy 4h/tydzień ≈ 28h — ciasne, ale
  realne dla wąskiego zakresu przy doświadczeniu programistycznym
  uczestnika. Największe ryzyko: strojenie promptów pod ocenę "czy jest
  śmieszne" jest subiektywne i może pochłonąć nieproporcjonalnie dużo czasu.

## Rekomendacja

**Przejdź do sesji planistycznej (`/10x-shape`).**

Sugerowany (opcjonalny, nieustalony) pierwszy milestone: postać z obrazem
referencyjnym → jedna wygenerowana scena → jeden przebieg weryfikatora
sprawdzający tylko zgodność wyglądu postaci. Pełne MVP (styl rysownika +
humor + retry loop + układ wielopanelowego "dziennika") zostawić na później;
w pierwszej wersji weryfikatora sprawdzać wygląd i styl, ocenę humoru dodać
dopiero po ustabilizowaniu pętli.

To jest sugestia do rozważenia w shapingu, nie ustalony wymóg.

## Dopasowanie do certyfikacji (10xDevs 4.0)

- Naturalna ścieżka do wymogów **10xBuilder**: logowanie/kontrola dostępu
  (wzmocniona przez wielu użytkowników), CRUD na postaciach i obrazach
  referencyjnych, logika biznesowa (pętla weryfikacji, ustalanie stylu),
  dokumenty kontekstowe, test od strony użytkownika.
- **10xArchitect** (moduł 3-4) i **10xChampion** (moduł 5, CI/CD) możliwe
  jako dalsza rozbudowa tego samego projektu — szczegółowe wymagania tych
  bloków nie są jeszcze znane (poznaje się je w odpowiednich lekcjach).
- Zgłoszenie wysyła się raz, z całym gotowym na dany termin zakresem — nie
  da się doklejać Architekta/Championa do wcześniej ocenionego zgłoszenia
  Buildera.
- Wyróżnienie dotyczy wyłącznie zgłoszeń w Terminie 1 (4.11.2026). Same
  odznaki Builder/Architect/Champion można zdobyć nawet w Terminie 3
  (10.01.2027) — wtedy bez wyróżnienia.
- Ostateczną ocenę zgłoszenia robią prowadzący kursu — powyższe to
  wstępna ocena dopasowania, nie gwarancja zaliczenia.

## Otwarte pytania

- Czy uwzględnić wielu użytkowników i konfigurowalny styl (obrazy
  referencyjne na starcie) już w opisie do `/10x-shape`, czy dodać to
  później jako rozszerzenie? (Nie rozstrzygnięte w tej rozmowie.)
- Czy Architect/Champion to realny cel na Termin 1, czy raczej rozważenie
  po ukończeniu Buildera i ocenie faktycznie zużytego czasu? (Nie
  rozstrzygnięte.)

## Następny krok

`/10x-shape` z opisem: narzędzie do tworzenia postaci i generowania obrazów
w stylu wybranym przez użytkownika (ustalanym przez obrazy referencyjne) z
zachowaniem wyglądu postaci, z pętlą feedbacku generator-weryfikator
(sugerowany pierwszy zakres weryfikatora: wygląd + styl, humor jako
rozszerzenie), wielu użytkowników, obrazy referencyjne przypisane do
postaci na koncie użytkownika.
