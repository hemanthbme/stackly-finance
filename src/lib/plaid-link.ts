type LinkError = { display_message?: string; error_code?: string };
type LinkHandler = { open: () => void; destroy: () => void };
type PlaidWindow = Window & { Plaid?: { create: (options: { token: string; onSuccess: (token: string) => void; onExit: (error: LinkError | null) => void }) => LinkHandler } };
let scriptPromise: Promise<void> | undefined;
export async function openPlaidLink(token: string): Promise<string | null> {
  const browser = window as PlaidWindow;
  if (!browser.Plaid) {
    scriptPromise ??= new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
      script.onload = () => resolve();
      script.onerror = () => { scriptPromise = undefined; reject(new Error("Could not load Plaid Link. Please try again.")); };
      document.head.appendChild(script);
    });
    await scriptPromise;
  }
  const plaid = browser.Plaid;
  if (!plaid) throw new Error("Plaid Link is unavailable");
  return new Promise((resolve, reject) => {
    const handler = plaid.create({ token, onSuccess: (publicToken) => { resolve(publicToken); handler.destroy(); }, onExit: (error) => {
      if (error) reject(new Error(error.display_message || error.error_code || "Connection could not be completed"));
      else resolve(null);
      handler.destroy();
    } });
    handler.open();
  });
}