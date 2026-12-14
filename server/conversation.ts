// The service decides when to propose work. These are vetoes and local
// controls on the user's actual words, never authorization to send a prompt.
function phrase(text: string) {
  return text
    .normalize("NFD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function conversationIntent(text: string) {
  const t = phrase(text);
  // A contact ban wins over any positive instruction or partial delegation.
  // Include "la gente", a frequent transcription of "al agente".
  if (
    /\b(?:dont|do not|never|without|stop|no need to) (?:you |ever |go |please )?(?:ask|tell|consult|contact|involv(?:e|ing)|us(?:e|ing)|delegat(?:e|ing)|send|forward|relay|shar(?:e|ing)|loop|pass|check|talk|speak|reach)(?:ing)?\b(?: \w+){0,7} (?:agent|worker|assistant|anyone|anybody|them|others)\b/.test(
      t,
    ) ||
    /\b(?:no|sin|nunca|deja de) (?:hay que |quiero que |hace falta )?(?:se lo |le |lo |les )?(?:pregunt|consult|deleg|mand|pas|avis|involucr|dig|dec|envi|compart|habl|us)[a-z]*\b(?: \w+){0,7} (?:agente|agentes|gente|nadie|asistente)\b/.test(
      t,
    ) ||
    /\b(?:dont delegate|do not delegate|no delegues|sin delegar|just between us|keep (?:this|it) between us|esto queda entre nosotros|que quede entre nosotros|no lo compartas|no se lo digas|(?:(?:no le (?:preguntes|consultes)|sin (?:consultarle|preguntarle))(?! a \w+))|(?:dont|do not) (?:share|send|forward|relay) (?:it|this|that)$)\b/.test(
      t,
    )
  )
    return "pause";
  if (
    /^(?:please |por favor )?(?:resume (?:handoffs|agent requests)|reanuda (?:los envios|las consultas)|volver al agente|volve al agente)$/.test(
      t,
    )
  )
    return "resume";
  if (
    /^(?:now |okay now |ahora si )(?:ask|tell|consult|preguntale|pedile|pidele|decile|dile|consulta) (?:the |my |al |a mi )?(?:agent|agente|worker) .+/.test(
      t,
    )
  )
    return "resume-request";
  if (
    /^(?:please |can you |could you )?(?:read|repeat|replay|say)(?: back)? (?:the |my |your )?(?:last )?(?:agent s?|agents|worker s?|workers) (?:last )?(?:reply|answer|response|result)(?: again| verbatim| word for word)?$/.test(
      t,
    ) ||
    /^(?:lee|leeme|repeti|repite|repetime|repiteme) (?:la |el )?(?:ultima? |ultimo )?(?:respuesta|resultado|mensaje) del agente(?: literal| palabra por palabra)?$/.test(
      t,
    )
  )
    return "readback";
  // A real handoff can quote a question or include multiple steps.
  if (
    /\b(?:ask|tell|consult|send|relay|pass|pregunta\w*|pedi\w*|pide\w*|deci\w*|dile|consulta\w*|pasa\w*) (?:this to |that to |the |my |al |a mi )?(?:agent|worker|agente)\b/.test(
      t,
    )
  )
    return;
  if (
    /^(?:no no|no se a vos|a vos|you personally|just you|pensalo nomas(?: dale)?(?: preguntame)?|pensalo vos|preguntame a mi|think for yourself|just ask me)$/.test(
      t,
    ) ||
    /^(?:(?:well|so|but|voice|and) )?(?:(?:you )?personally (?:what|how|which|do|would)|what (?:do you personally think|would you personally|is your own opinion)|whats your own (?:take|opinion)|what do you think(?: about (?:this|that))?$)/.test(
      t,
    ) ||
    /^(?:(?:bueno|y|pero|voz|a vos) )?(?:personalmente (?:que|como|cual|vos)|que (?:se te ocurre|opinas vos|pensas vos|harias vos|te parece a vos)|vos que (?:opinas|pensas|harias))\b/.test(
      t,
    ) ||
    /^(?:(?:este|bueno|si|que|please|id prefer|i prefer|just) )*(?:(?:wait for|until) a natural pause|(?:espera|espere|esperes) (?:a |hasta |hasta que haya )?una pausa natural)(?: (?:when|if|while|si|cuando|mientras) .+)?$/.test(
      t,
    )
  )
    return "conversation";
}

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
