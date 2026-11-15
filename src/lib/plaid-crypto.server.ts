const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decode = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
async function tokenKey(secret: string) {
  const material = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function encryptPlaidToken(token: string, secret: string, householdId: string, itemId: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(`${householdId}:${itemId}:v1`);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData, tagLength: 128 }, await tokenKey(secret), new TextEncoder().encode(token)));
  return JSON.stringify({ v: 1, kid: "PLAID_TOKEN_KEY:v1", iv: encode(iv), ciphertext: encode(encrypted.slice(0, -16)), tag: encode(encrypted.slice(-16)) });
}
export async function decryptPlaidToken(envelope: string, secret: string, householdId: string, itemId: string) {
  const value = JSON.parse(envelope);
  if (value.v !== 1 || value.kid !== "PLAID_TOKEN_KEY:v1") throw new Error("Unsupported bank token key version");
  const ciphertext = decode(value.ciphertext);
  const tag = decode(value.tag);
  const iv = decode(value.iv);
  if (iv.length !== 12 || tag.length !== 16) throw new Error("Invalid bank token envelope");
  const encrypted = new Uint8Array(ciphertext.length + tag.length);
  encrypted.set(ciphertext); encrypted.set(tag, ciphertext.length);
  const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv, tagLength: 128, additionalData: new TextEncoder().encode(`${householdId}:${itemId}:v1`) }, await tokenKey(secret), encrypted);
  return new TextDecoder().decode(bytes);
}