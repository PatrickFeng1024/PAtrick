export async function runtime({ caps }) {
  return { api: { snapshot: () => ({ caps }) }, close() {} };
}
