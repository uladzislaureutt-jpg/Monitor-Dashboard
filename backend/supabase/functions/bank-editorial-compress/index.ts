import { handleBankEditorialCompress } from "./core.ts";

Deno.serve((req: Request) => handleBankEditorialCompress(req, {
  fetch,
  env: (name: string) => Deno.env.get(name),
  now: () => Date.now(),
  resolveDns: async (host: string) => {
    const addresses: string[] = [];
    for (const record of ["A", "AAAA"] as const) {
      try { addresses.push(...await Deno.resolveDns(host, record)); } catch { /* an absent family is not a resolution failure by itself */ }
    }
    return addresses;
  },
}));
