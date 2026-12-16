// One line per event in the plugin log (`paseo plugin logs gpt-voice`), so a
// call can be checked afterwards instead of guessed at. Kinds, sizes and ids
// only, never what was said.
export function trace(event: string, detail: Record<string, unknown> = {}) {
  if (process.env.NODE_TEST_CONTEXT) return;
  console.log("[gpt-voice] " + JSON.stringify({ event, ...detail }));
}

// Who a text given to Voice is from: the name it starts with.
export const source = (text: string) => /^[A-Z][a-z]+(?: [a-z]+)?(?=[:,])/.exec(text)?.[0] ?? "other";
