/**
 * What a box holds once the text sent from it is accepted: the text typed after the send stays, and the
 * sent text at its start comes out. A box that no longer starts with what was sent (it was edited meanwhile)
 * keeps all of its text.
 */
export function leftAfterSending(typed: string, sent: string): string {
  if (!sent || !typed.startsWith(sent)) return typed
  return typed.slice(sent.length).replace(/^\s+/, '')
}
