// Cost guard for E2E specs that generate scenes (S-03 exhaustion review F1). With reuseExistingServer, a preview
// that was not pointed at the OpenRouter mock would call the real provider. A spec reads the mock's call log
// before and after its generation and asserts the mock answered the calls.
import { expect, type APIRequestContext } from "@playwright/test";

const MOCK_URL = `http://localhost:${process.env.E2E_OPENROUTER_MOCK_PORT ?? "3199"}`;

export interface MockCalls {
  generate: number;
  judge: number;
}

/** How many generate and judge calls the mock (tests/e2e/mocks/openrouter-mock.mjs) has answered so far. */
export async function readMockCalls(request: APIRequestContext): Promise<MockCalls> {
  const res = await request.get(`${MOCK_URL}/__e2e/calls`);
  expect(res.ok(), "the OpenRouter mock is not reachable").toBe(true);
  const body = (await res.json()) as Partial<MockCalls>;
  expect(body.generate, "the server on the mock port has no call log, so it is not the E2E mock").toEqual(
    expect.any(Number),
  );
  expect(body.judge).toEqual(expect.any(Number));
  return { generate: body.generate ?? 0, judge: body.judge ?? 0 };
}

/**
 * Asserts the mock answered at least `generate` generate calls and `judge` judge calls since `before`.
 * Specs run in parallel against one mock, so the count can only be checked as a lower bound.
 */
export async function expectMockAnswered(
  request: APIRequestContext,
  before: MockCalls,
  expected: { generate: number; judge: number },
): Promise<void> {
  const after = await readMockCalls(request);
  expect(after.generate - before.generate, "generate calls went somewhere other than the mock").toBeGreaterThanOrEqual(
    expected.generate,
  );
  expect(after.judge - before.judge, "judge calls went somewhere other than the mock").toBeGreaterThanOrEqual(
    expected.judge,
  );
}
