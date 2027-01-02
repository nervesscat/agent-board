/**
 * The text of a file's bytes, in the encoding it was written in. Most are UTF-8. A file PowerShell wrote is UTF-16 and
 * begins with its mark, and a table saved by a spreadsheet on Windows is often in the older one-byte Windows encoding:
 * read as UTF-8, the first shows a box between every two letters, and the second loses its "ü" and "€".
 */
export function textOf(bytes: ArrayBuffer): string {
  const [a, b] = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength))
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}
