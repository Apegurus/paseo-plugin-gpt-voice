export const initiative = {
  "on-demand":
    "Relay. Answer directly. Relay requested results faithfully. No unsolicited commentary or suggestions.",
  important: "Important. Also announce confirmed failures, blockers and approval requests once.",
  milestones:
    "Milestones. Also pass on an agent step or a decision the user needs to make, once the agent or Paseo has given it to you.",
  detailed:
    "Companion. Include useful intermediate steps and offer one relevant next step at a natural break. Ask before acting.",
};

// The level a call starts at, with the rule that goes with any level.
export function initiativeInstruction(level: keyof typeof initiative, concise: boolean) {
  return (
    "Spoken updates: " +
    initiative[level] +
    (concise ? " Keep updates to one short sentence." : "") +
    " This setting changes what you say unprompted, nothing else. Never volunteer work to the agent. Preserve requested details and questions."
  );
}

// A change of level during the call.
export function initiativeChange(level: keyof typeof initiative, concise: boolean) {
  return (
    "Paseo: Spoken updates are now " +
    initiative[level] +
    (concise ? " Keep updates to one short sentence." : "")
  );
}
