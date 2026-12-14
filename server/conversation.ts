export const initiative = {
  "on-demand":
    "Relay. Answer directly. Relay requested results faithfully. No unsolicited commentary or suggestions.",
  important: "Important. Also announce confirmed failures, blockers and approval requests once.",
  milestones:
    "Milestones. Also announce a meaningful change in the work or a decision the user needs to make.",
  detailed:
    "Companion. Include useful intermediate steps and offer one relevant next step at a natural break. Ask before acting.",
};

export function initiativeInstruction(level: keyof typeof initiative, concise: boolean) {
  return (
    "Speaking preference for this call. " +
    initiative[level] +
    (concise ? " Keep updates to one short sentence." : "") +
    " This changes speech only. Never volunteer work to the agent. Preserve requested details and questions."
  );
}
