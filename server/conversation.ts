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
  // Match a refusal to contact the agent. "No, preguntale" is an
  // affirmative correction. "Don't send it" can limit the agent's work.
  const agentRequest =
    /\b(?:ask|tell|consult|send|relay|pass|pregunta\w*|pedi\w*|pide\w*|deci\w*|dile|consulta\w*|manda\w*|pasa\w*) (?:this to |that to |the |my |al |a mi )?(?:agent|worker|agente)\b/.test(
      t,
    );
  const negative = [
    /\b(?:dont|do not|never|no need to) (?:you |ever |go |please )?(?:ask|tell|consult|contact|involve|use|delegate|send|forward|relay|share|loop|pass|check|talk|speak|reach)\b/g,
    /\b(?:without|stop) (?:asking|telling|consulting|contacting|involving|using|delegating|sending|forwarding|relaying|sharing|looping|passing|checking|talking|speaking|reaching)\b/g,
    /\b(?:no|nunca|no quiero que) (?:se lo |le |lo |les )?(?:preguntes|consultes|delegues|mandes|pases|avises|involucres|digas|pidas|envies|compartas|hables|uses)\b/g,
    /\b(?:sin|no(?: quiero| hay que| hace falta)?|deja de) (?:preguntar|consultar|delegar|mandar|pasar|avisar|involucrar|decir|pedir|enviar|compartir|hablar|usar)(?:le|les|lo|selo)?\b/g,
  ];
  for (const verb of negative) {
    for (const match of t.matchAll(verb)) {
      const after = t.slice(match.index + match[0].length);
      // A direct refusal wins. "Anyone" or "la gente" can also refer
      // to the agent in conversation, but not inside a delegated task.
      if (
        /^(?: \w+){0,7} (?:agent|agente|agentes)\b/.test(after) ||
        /^ (?:the |my |your |al )?(?:worker|assistant|asistente)\b/.test(after) ||
        (!agentRequest &&
          /^(?: \w+){0,7} (?:worker|assistant|anyone|anybody|them|others|gente|nadie|asistente)\b/.test(
            after,
          ))
      )
        return "pause";
    }
  }
  if (
    /\b(?:dont delegate|do not delegate|no delegues|sin delegar|just between us|keep (?:this|it) between us|esto queda entre nosotros|que quede entre nosotros)\b/.test(
      t,
    ) ||
    (!agentRequest &&
      /\b(?:no lo compartas|no se lo digas|no le preguntes|no le consultes|sin consultarle|sin preguntarle|(?:dont|do not) (?:share|send|forward|relay) (?:it|this|that)$)\b/.test(
        t,
      ))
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
  if (agentRequest) return;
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
