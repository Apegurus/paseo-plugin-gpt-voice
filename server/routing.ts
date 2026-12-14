// Match complete questions about the bound turn. A mention of a file, an
// error, a plan or “status” in a work request is not a local query.
function words(text: string) {
  return text
    .toLowerCase()
    .trim()
    .replace(/’/g, "'")
    .replace(/\s+/g, " ")
    .replace(/^(?:please )?(?:(?:can|could|would) you )?(?:please )?/, "")
    .replace(/[.?!]+$/, "");
}
export function queryKind(text: string) {
  const t = words(text);
  if (
    /^(?:watch for review|(?:tell me|alert me|notify me|let me know) when (?:it's|it is|this is|the (?:work|task|agent) is) ready for (?:my )?review)$/.test(
      t,
    )
  )
    return "watch";
  if (
    /^(?:(?:which|what) files (?:changed|were (?:changed|edited|modified)|did (?:you|the agent) (?:change|edit|modify))|(?:list|show me) (?:the )?changed files)(?: and why)?$/.test(
      t,
    )
  )
    return "files";
  if (t === "what failed") return "error";
  if (
    /^(?:(?:read|show|tell|explain)(?: me)?|what (?:is|was)|what's) (?:the )?(?:latest |last )?(?:error|failure)(?:(?:[.?] | and )(?:why is it retrying|explain the retry))?$/.test(
      t,
    )
  )
    return "error";
  if (
    /^(?:explain|show me|describe|what is|what's) (?:the |your )?(?:proposed )?(?:solution|approach|proposal|plan)(?: before continuing)?$/.test(
      t,
    )
  )
    return "proposal";
  if (
    /^(?:recap(?: (?:the work|completed steps(?: and remaining blockers)?|what's done(?: and what's blocked)?))?|summari[sz]e the work|what(?:'s| is) (?:left|done|blocked)|remaining blockers)$/.test(
      t,
    )
  )
    return "recap";
  if (
    /^(?:what(?:'s| is) (?:it|the agent) doing(?:[.?] how far along is it)?|what are you doing|how far along (?:is it|are you)|(?:show me |what's |what is )?(?:the )?(?:status|progress|current step)|what changed|update me|is (?:it|the work) ready for review)$/.test(
      t,
    )
  )
    return "step";
}
export type Question = ReturnType<typeof queryKind>;

export function permissionReply(text: string) {
  const t = words(text);
  return (
    /^(?:aprueba|autoriza|permite|rechaza|deniega)(?: (?:ese |esa |este |esta |el |la )?(?:permiso|solicitud|acción|comando))?$/u.test(
      t,
    ) ||
    /^(?:approve|allow|grant|deny|reject)(?: (?:this|the|that))?(?: (?:permission|request|action|tool|command|it))?(?: once| always)?$/.test(
      t,
    )
  );
}

// The voice service may emit only the tail of what the user said. Never give
// that fragment independent authority. Relay the entire finalized utterance.
export function matchesSpeech(speech: string, prompt: string) {
  const clean = (text: string) =>
    text
      .normalize("NFC")
      .toLowerCase()
      .trim()
      .replace(/\s+/gu, " ")
      .replace(/[.?!。？！]+$/u, "");
  const full = clean(speech);
  const part = clean(prompt);
  if (!/[\p{L}\p{N}]/u.test(part)) return false;
  if (full === part) return true;
  // Accept a whole prefix or suffix, never a few letters inside an unrelated word.
  const separator = /[\s\p{P}]/u;
  return (
    (full.startsWith(part) && separator.test(full[part.length])) ||
    (full.endsWith(part) && separator.test(full[full.length - part.length - 1]))
  );
}
