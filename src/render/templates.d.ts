// Bun and esbuild import these script templates with { type: "text" }.
declare module "*.mjs" {
  const source: string;
  export default source;
}
