/** `lib0/buffer` needs `Buffer` wherever there is no `document`, and a phone has neither. */
export function toBase64(bytes: Uint8Array): string {
  let letters = "";
  for (const byte of bytes) letters += String.fromCharCode(byte);
  return btoa(letters);
}

export function fromBase64(encoded: string): Uint8Array<ArrayBuffer> {
  const letters = atob(encoded);
  const bytes = new Uint8Array(letters.length);
  for (let index = 0; index < letters.length; index++) bytes[index] = letters.charCodeAt(index);
  return bytes;
}
