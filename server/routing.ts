import { scrubVoiceText } from "./context";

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

export function permissionReply(text: string, pending: number) {
  const t = words(text);
  return (
    /^(?:approve|allow|grant|deny|reject)(?: (?:this|the|that))?(?: (?:permission|request|action|tool|command|it))?(?: once| always)?$/.test(
      t,
    ) ||
    (!!pending &&
      /^(?:yes|sure|no|ok(?:ay)?|go ahead|do it|proceed)(?:,? (?:please|go ahead|do it|proceed))?$/.test(t))
  );
}

const directAction =
  /^(?:run|test|fix|check|read|explain|show|update|change|edit|add|use|open|deploy|start|find|create|write|implement|switch|stop|review|continue|task|build|refactor|remove|rename|debug|investigate|inspect|lint|format|summari[sz]e|look at)\b/;

export function draftIntent(text: string) {
  const t = words(text);
  return /^(?:draft|plan|(?:make|create|prepare|write|give me) (?:a |an )?(?:draft|plan|instruction))\b|\b(?:multi[- ]step|before continuing|first .+ then)\b/.test(
    t,
  );
}

// Hold a spoken sequence even if the model splits it into single commands.
// A compound delegation by itself is one draft, independent of earlier work.
export function spokenSequence(text: string) {
  const t = words(text);
  return (
    directAction.test(t) &&
    t
      .split(/(?:\b(?:and|then|also|next)\b|[,;.!?])\s+/)
      .slice(1)
      .map(words)
      .some((part) => directAction.test(part) || /^(?:commit|push|publish|install)\b/.test(part))
  );
}

// A post-switch match is evidence of fresh intent only. Exact outbound
// ranges and the stricter check during a native permission stay unchanged.
export function sameInstruction(speech: string, request: string) {
  const normalize = (text: string) =>
    text
      .trim()
      .replace(/^[A-Z]/, (c) => c.toLowerCase())
      .replace(/[.]$/, "");
  return normalize(speech) === normalize(request);
}

export function reviewReason(prompt: string) {
  if (scrubVoiceText(prompt) !== prompt) return "Check sensitive text before sending.";
  const text = prompt.trim();
  const polite = /^(?:please )?(?:can|could|would) you /i.test(text);
  const action = words(text);
  if (/\b(?:approve|allow|grant|deny|reject|commit|push|publish|comment on|post to)\b/.test(action))
    return "Review the requested action and its target.";
  const steps = text.replace(/, please[.!?]?$/i, "").replace(/^check if /i, "check ");
  if (/[\n;,&|]|\b(?:and|or|if|then|after|before|also|next|first|steps)\b|[.!?]\s+\w/i.test(steps))
    return "Check the steps together before sending.";
  if (
    /\b(?:plan|brainstorm|permission|authorization|earlier|history|previous|older)\b/.test(action) ||
    (text.includes("?") && (!polite || text.slice(0, -1).includes("?"))) ||
    /^(?:explain|show|read|check) .*\b(?:progress|status|approach|propos\w*|failed|failure|error|solution)\b/.test(
      action,
    )
  )
    return "Check whether this question needs an agent request.";
  // Only an explicit single action can take the direct path. Unrecognized
  // phrasing is recoverable and never authorizes a submission.
  if (!directAction.test(action)) return "Confirm the intended action before sending.";
}
