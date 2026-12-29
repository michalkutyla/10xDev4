# Requirements: AI code review w CI/CD

> Zadanie M5L3 #1. Kryteria wyprowadzone z reguł w `CLAUDE.md` przez agenta; właściciel projektu zatwierdził je w tym brzmieniu.

## Overall concept

- Workflow GitHub Actions uruchamiany dla każdego pull requesta do `main` (+ `workflow_dispatch` do testów ręcznych).
- Samo review w composite action w `.github/actions/ai-reviewer/`, żeby główny workflow był czytelny.
- Agent jako niezależny pakiet w repo (`packages/code-reviewer/`), z własnym `package.json`, niezależny od kodu aplikacji.
- SDK: Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`), gotowy agent w trybie wąskim: bez narzędzi, bez `CLAUDE.md` (`settingSources: []`), ze structured output. Decyzja właściciela 2026-12-28 (wcześniej: Vercel AI SDK + OpenRouter).
- Uwierzytelnienie w CI: sekret repozytorium `CLAUDE_CODE_OAUTH_TOKEN` (ustawia właściciel ręcznie, nigdy w pliku); `ANTHROPIC_API_KEY` nie jest ustawiany w workflow, bo SDK przedkłada go nad token. Lokalnie bez klucza SDK używa loginu Claude Code (warunki konsumenckie).

## Input parameters

- tytuł PR
- opis PR (świadomy kompromis kosztowy — krótki, więc bierzemy)
- `git diff origin/main...HEAD` (checkout z `fetch-depth: 0`), z limitem rozmiaru — przy przekroczeniu diff jest obcinany, a fakt obcięcia trafia do komentarza

## Code Review Criteria

Każde kryterium w skali 1–10 (1 = najgorzej, 10 = najlepiej). Opis kotwiczy oba końce skali.

1. **Poprawność** — czy zmiana robi to, co deklaruje tytuł/opis, bez oczywistych błędów logicznych, nieobsłużonych błędów i przypadków brzegowych (null, pusta lista, limit prób). 1: widoczny bug na głównej ścieżce. 10: brak zastrzeżeń.
2. **Bezpieczeństwo i izolacja danych** — nowe tabele mają RLS z politykami per operacja kluczowanymi `owner_id`, pliki idą do prywatnego bucketu `images/<user_id>/…`, brak `service_role` w kodzie aplikacji, brak sekretów w kodzie, walidacja wejścia w API. 1: wyciek danych między kontami lub sekret w diffie. 10: wszystkie reguły izolacji zachowane.
3. **Testy i pokrycie ryzyka** — zmiana zachowania ma test; nowy zasób/rodzaj pliku ma przypadki cross-account w `tests/isolation.test.ts`; testy E2E bez `waitForTimeout` i selektorów CSS. 1: istotna zmiana logiki bez testu. 10: ryzyko pokryte testem na właściwym poziomie.
4. **Zgodność z konwencjami projektu** — Astro dla statyki, React tylko dla interakcji; `cn()` do klas; zod w API; `export const prerender = false` w API; serwisy w `src/lib/services/`, typy w `src/types.ts`; nazwy migracji. 1: łamie kilka konwencji. 10: wygląda jak reszta repo.
5. **Prostota i czytelność** — brak zbędnej złożoności, duplikacji i martwego kodu; nazwy mówią, co robią; zmiana ma jeden cel (bez niezwiązanych zmian). 1: trudno zrozumieć, co i po co. 10: czyta się bez wysiłku.
6. **Dokumentacja i ślad decyzji** — zmiana zachowania/kontraktu ma odbicie w `context/` (plan, roadmap), `README` lub `docs/reference/contract-surfaces.md`; opis PR wyjaśnia „dlaczego”. 1: zmiana kontraktu bez śladu. 10: recenzent nie musi zgadywać intencji.

Werdykt: `passed`, gdy żadne kryterium < 5 i średnia ≥ 7. Liczy go kod z ocen (`ruleVerdict`); werdykt modelu jest tylko pokazywany w komentarzu.

## Parked for later

- dopasowanie biznesowe (wymaga PRD/roadmapy jako kontekstu)
- dopasowanie architektoniczne (wymaga szerszego kontekstu niż diff)
- plan zmiany (`context/changes/<id>/plan.md`) jako wejście do review

## Expected side-effects

- komentarz w PR z oceną per kryterium, uzasadnieniem i werdyktem (aktualizowany, nie dublowany przy kolejnych przebiegach)
- etykiety `ai-cr:passed` (zielona) ALBO `ai-cr:failed` (czerwona)
- output akcji `verdict`

## Expected behavior

- ponowne review na żądanie po dodaniu etykiety `ai-cr:review`
- structured output (schemat zod): ocena + uzasadnienie per kryterium, werdykt ogólny
- review nie blokuje merge'a w MVP (status informacyjny); bramkę można włączyć później
- promptfoo (2–3 modele na tych samych diffach: pass/fail, koszt, czas, jako bramka regresji promptu) — przeniesione do osobnej zmiany (np. `code-review-evals`)
