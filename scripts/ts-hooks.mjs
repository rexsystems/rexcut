// Lets `node --test` load the app's TypeScript modules as they are: imports in src/ leave out the
// ".ts" extension (Vite resolves them), so try it here. Node itself strips the types.
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (e) {
    if ((specifier.startsWith(".") || specifier.startsWith("/")) && !/\\.[cm]?[jt]sx?$/.test(specifier)) {
      for (const ext of [".ts", ".tsx", "/index.ts"]) {
        try { return await next(specifier + ext, context); } catch {}
      }
    }
    throw e;
  }
}`),
);
