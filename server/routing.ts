// Spoken approval can never resolve a Paseo permission. While one is
// pending, a request that is only an approval phrase stays with Voice.
function words(text: string) {
  return text
    .toLowerCase()
    .trim()
    .replace(/’/g, "'")
    .replace(/\s+/g, " ")
    .replace(/^(?:please )?(?:(?:can|could|would) you )?(?:please )?/, "")
    .replace(/[.?!]+$/, "");
}
export function permissionReply(text: string) {
  const t = words(text);
  const command = t.replace(/^(?:yes|sure|ok(?:ay)?|no|sí|si|vale),? /u, "");
  return (
    /^(?:yes|sure|no|ok(?:ay)?|go ahead|do it|proceed|sí|si|vale|dale|adelante|de acuerdo|correcto|claro|continúa|hazlo|aprobado|autorizo|denegado|acepto|confirmo)(?:,? (?:please|go ahead|do it|proceed|adelante|hazlo))?$/u.test(
      t,
    ) ||
    /^(?:aprueba|autoriza|permite|rechaza|deniega)(?: (?:ese |esa |este |esta |el |la )?(?:permiso|solicitud|acción|comando))?$/u.test(
      command,
    ) ||
    /^(?:approve|allow|grant|deny|reject)(?: (?:this|the|that))?(?: (?:permission|request|action|tool|command|it))?(?: once| always)?$/.test(
      command,
    )
  );
}
