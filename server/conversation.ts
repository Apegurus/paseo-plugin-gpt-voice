import { queryKind } from "./routing";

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

export function conversationIntent(text: string, hasWork = false) {
  const t = phrase(text);
  // Match a refusal to contact the agent. "No, preguntale" is an
  // affirmative correction. "Don't send it" can limit the agent's work.
  const recipient =
    /\b(?:ask|tell|consult|send|relay|pass|pregunta\w*|pedi\w*|pide\w*|deci\w*|dile|consulta\w*|manda\w*|pasa\w*) (?:this to |that to |the |my |al |a mi )?(?:agent|worker|agente)\b/.exec(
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
      // The recipient already has a task. Don't confuse a constraint on
      // involving a second agent with a ban on contacting the first one.
      if (
        recipient &&
        match.index > recipient.index &&
        (/^ (?:to |a )?(?:another|a second|other|otro|otros) (?:agent|agente|agentes|worker)\b/.test(after) ||
          (match[0] === "stop using" &&
            /\bto $/.test(t.slice(0, match.index)) &&
            /^ the worker\b/.test(after)))
      )
        continue;
      if (/^(?:dont delegate|do not delegate|no delegues|sin delegar)$/.test(match[0])) return "pause";
      // A direct refusal wins. "Anyone" or "la gente" can also refer
      // to the agent in conversation, but not inside a delegated task.
      if (
        /^(?: \w+){0,7} (?:agent|agente|agentes)\b/.test(after) ||
        /^ (?:the |my |your |al )?(?:worker|assistant|asistente)\b/.test(after) ||
        (!recipient &&
          /^(?: \w+){0,7} (?:worker|assistant|anyone|anybody|them|others|gente|nadie|asistente)\b/.test(
            after,
          ))
      )
        return "pause";
    }
  }
  if (
    /\b(?:just between us|keep (?:this|it) between us|esto queda entre nosotros|que quede entre nosotros)\b/.test(
      t,
    ) ||
    (!recipient &&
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
  if (recipient || queryKind(text)) return;
  if (
    /^(?:no no|no se a vos|a vos|you personally|just you|pensalo nomas(?: dale)?(?: preguntame)?|pensalo vos|preguntame a mi|think for yourself|just ask me)$/.test(
      t,
    ) ||
    /^(?:(?:este|bueno|si|que|please|id prefer|i prefer|just) )*(?:(?:wait for|until) a natural pause|(?:espera|espere|esperes) (?:a |hasta |hasta que haya )?una pausa natural)(?: (?:when|if|while|si|cuando|mientras) .+)?$/.test(
      t,
    )
  )
    return "conversation";
  return routeQuestion(text, t, hasWork);
}

// The service sees the full conversation and decides whether to propose
// work. Only override it on positive evidence in the user's own words.
// A question word or punctuation alone cannot distinguish general knowledge
// from a lookup of a specific record, decision or result.
function routeQuestion(text: string, normalized: string, hasWork: boolean) {
  const q = normalized.replace(
    /^(?:(?:um|uh|well|so|hey|este|eh|bueno|a ver|voz|voice|please|por favor) )+/,
    "",
  );
  const action = q.replace(
    /^(?:(?:can|could|would|will) you (?:please )?|(?:me )?(?:podes|puedes|podrias) (?:por favor )?)/,
    "",
  );
  const reference =
    /^(?:handle (?:that|it)|take care of (?:that|it)|do (?:that|it)|hacer eso|encargarte de eso|what about (?:that|it)|y eso)$/.test(
      action,
    );
  const choice =
    /^(?:(?:and|what about|which is|which was|how about|y|que tal|cual es|cual fue) )?(?:(?:the )?(?:first|second|third|other|next|last)(?: one| option| result)?|(?:el|la) (?:primer[oa]|segund[oa]|tercer[oa]|otr[oa]|siguiente)(?: opcion| resultado)?)$/.test(
      q,
    );
  if (reference || choice) return hasWork ? undefined : "clarify";

  // Preserve a separate action even if the user opens with an opinion
  // question. Keep "How do I check ...?" distinct from "Can you check ...?".
  const instruction =
    /^(?:(?:then|please|por favor|despues|can you|could you|podes|podrias) )*(?:check|verify|confirm|look up|send|prepare|run|fix|draft|create|propose|guide me|guiame|revisa|verifica|comproba|busca|manda|envia|prepara|crea)\b/;
  if (
    instruction.test(action) ||
    text
      .split(/[?？]/u)
      .slice(1)
      .some((part) => instruction.test(phrase(part))) ||
    q
      .split(/\b(?:and|then|also|y|despues|luego|please|por favor) /)
      .slice(1)
      .some((part) => instruction.test(part))
  )
    return;

  // An explicit reference to the agent's work can turn an otherwise
  // general question into a follow-up. Don't infer relevance from activity.
  if (
    /\b(?:(?:the|my) agent|(?:el|mi) agente|(?:you|we) (?:found|chose|selected|discussed|agreed|decided|wrote|sent)|encontraste|elegiste|acordamos|decidimos)\b/.test(
      q,
    )
  )
    return;

  // Direct requests for Voice's advice can still arrive while the agent
  // is working on something unrelated.
  const advice =
    /^(?:recommend|suggest|give me (?:advice|ideas|your opinion)|help me (?:choose|decide|understand)|recomendar(?:me)?|recomendame|sugerir(?:me)?|sugerime|dame tu opinion|darme (?:ideas|tu opinion))\b/.test(
      action,
    );
  const opinion =
    /^(?:(?:and|but|y|pero|a vos) )?(?:personally|you personally|what(?:s| is) your (?:own )?(?:take|opinion|advice)|what do you (?:personally )?think|(?:which|what) (?:\w+ ){0,5}(?:do you (?:recommend|suggest|prefer)|would you (?:personally|pick|choose|recommend|prefer|do))|personalmente|(?:vos )?(?:que|cual) (?:\w+ ){0,6}(?:pensas|opinas|consideras|harias|recomendas|sugeris|elegirias|te parece|se te ocurre))\b/.test(
      q,
    );
  if (advice || opinion) return "conversation";

  const howTo =
    /^(?:how (?:do|can|should|would) i|what should (?:i|we) (?:consider|look for|know)|what(?:s| is) the best way to|como (?:puedo|hago para|se (?:hace|elige|prepara))|que (?:hay que|tenemos que|deberia) (?:considerar|tener en cuenta))\b/.test(
      q,
    );
  const knowledge =
    /^(?:what(?:s| is) (?:an? |the (?:(?:first|second|third) \w+est |capital of ))|how (?:many|much) .+ in an? |que es (?:un|una) |cuant[oa]s? .+ en (?:un|una) )/.test(
      q,
    );
  // Advice about a concrete record can need verification, even if it
  // starts with "How do I ...?". Preserve the service's proposed lookup.
  const grounded =
    /\b(?:my|our|this|these|your|mi|mis|nuestro|nuestra|este|esta|estos|estas)\b/.test(q) ||
    /(?:\w\.\w|[/\\]\w)/u.test(text);
  if (!grounded && (howTo || knowledge)) return "conversation";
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
