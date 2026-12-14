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
  const question = t.replace(/^[¿¡]/, "").normalize("NFD").replace(/\p{M}/gu, "");
  if (
    /^(?:como (?:va|viene|sigue|avanza)(?: (?:eso|el (?:agente|trabajo|pedido|proceso)|la tarea))?|que esta haciendo(?: el agente)?|(?:ya )?termino(?: el agente)?|(?:ya )?esta list[oa]|sigue (?:en curso|trabajando)|(?:is|has) (?:it|the agent|the work) (?:still (?:running|working)|done|finished)|how(?:'s| is) (?:it|the work|the agent) (?:going|doing))$/.test(
      question,
    )
  )
    return "step";
  if (/^(?:avisame|decime|dime) cuando (?:este|quede) list[oa] para (?:mi )?revision$/.test(question))
    return "watch";
  if (/^(?:cual fue el (?:ultimo )?error|que fallo)$/.test(question)) return "error";
  if (/^(?:que (?:queda|falta|se hizo)|resumi el progreso)$/.test(question)) return "recap";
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

export function permissionReply(text: string, pending = false) {
  const t = words(text);
  const command = t.replace(/^(?:yes|sure|ok(?:ay)?|no|sí|si|vale),? /u, "");
  return (
    (pending &&
      /^(?:yes|sure|no|ok(?:ay)?|go ahead|do it|proceed|sí|si|vale|dale|adelante|de acuerdo|correcto|claro|continúa|hazlo|aprobado|autorizo|denegado|acepto|confirmo)(?:,? (?:please|go ahead|do it|proceed|adelante|hazlo))?$/u.test(
        t,
      )) ||
    /^(?:aprueba|autoriza|permite|rechaza|deniega)(?: (?:ese |esa |este |esta |el |la )?(?:permiso|solicitud|acción|comando))?$/u.test(
      command,
    ) ||
    /^(?:approve|allow|grant|deny|reject)(?: (?:this|the|that))?(?: (?:permission|request|action|tool|command|it))?(?: once| always)?$/.test(
      command,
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
      .replace(/[.,!?¿¡…，、。！？،;:；：]/gu, " ")
      .trim()
      .replace(/\s+/gu, " ");
  const full = clean(speech);
  const part = clean(prompt);
  if (!/[\p{L}\p{N}]/u.test(part)) return false;
  if (full === part) return true;
  // Accept a whole prefix or suffix, never a few letters inside an unrelated word.
  const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
  const boundary = (outside: string, inside: string) =>
    /[\s\p{P}]/u.test(outside) || (part.length >= 2 && unspaced.test(outside) && unspaced.test(inside));
  return (
    (full.startsWith(part) && boundary(full[part.length], part[part.length - 1])) ||
    (full.endsWith(part) && boundary(full[full.length - part.length - 1], part[0]))
  );
}

// Privacy matching may recognize a rephrased late signal. Never use these
// looser comparisons to authorize a live request.
export function blockedSpeech(speech: string, prompt: string, permission: boolean) {
  const request = words(prompt).replace(/^the user (?:wants|asked) you to /, "");
  const answer = words(speech).replace(/,? please$/, "");
  return (
    matchesSpeech(speech, prompt) ||
    matchesSpeech(request, answer) ||
    matchesSpeech(answer, request) ||
    (permission && permissionReply(speech, true))
  );
}
