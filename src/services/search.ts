/** Lower-cases and removes accents so that "istanbul", "İSTANBUL" and "Şişli"/"sisli" match each other. */
export function foldText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i');
}

// Catalogs can hold tens of thousands of entries, so fold every name only once
const foldedNames = new WeakMap<object, string>();

/** `foldedQuery` must already be passed through foldText. */
export function nameMatches(item: { name: string }, foldedQuery: string): boolean {
  let folded = foldedNames.get(item);
  if (folded === undefined) {
    folded = foldText(item.name);
    foldedNames.set(item, folded);
  }
  return folded.includes(foldedQuery);
}
