// OpenCLI 2.2.0 only exports the registry, not its bundled adapter helpers.
// Resolve against the running host so a symlinked adapter works outside the project.
const clis = new URL('../../clis/', import.meta.resolve('@jackwener/opencli/registry'));
const shared = name => import(new URL(`douyin/_shared/${name}.js`, clis));
export const { decimalId, preserveLargeId } = await import(new URL('_shared/decimal-id.js', clis));
export const { browserFetch } = await shared('browser-fetch');
export const { unwrapEvaluateResult } = await shared('evaluate-result');
export const { extractVideoId, resolveToId } = await shared('video-id');
export const { numericOrNull, requireCount, walkPages } = await shared('paging');
