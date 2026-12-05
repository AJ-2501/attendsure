/**
 * Short, non-reversible preview of a 3DES envelope ("v1.…") for admin screens that must not show
 * plaintext: enough to tell records apart and match them against an export, never the value itself.
 */
export function envelopePreview(envelope: string | null | undefined): string {
  if (!envelope) return "Encrypted";
  return envelope.length <= 20 ? envelope : `${envelope.slice(0, 12)}…${envelope.slice(-6)}`;
}
