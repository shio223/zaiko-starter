import { register } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";

register(import.meta.url, import.meta.url);

const srcRoot = path.resolve(process.cwd(), "src");

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const mapped = path.join(srcRoot, specifier.slice(2));
    const withTs = mapped.endsWith(".ts") || mapped.endsWith(".tsx") ? mapped : `${mapped}.ts`;
    return nextResolve(pathToFileURL(withTs).href, context);
  }
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    !path.extname(specifier)
  ) {
    try {
      return await nextResolve(`${specifier}.ts`, context);
    } catch {
      return nextResolve(specifier, context);
    }
  }
  return nextResolve(specifier, context);
}
