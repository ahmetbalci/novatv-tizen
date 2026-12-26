// Keep equal scores in provider order. Home only needs the first 10–18 items.
export function keepTop<T>(rows: T[], value: T, limit: number, compare: (a: T, b: T) => number) {
  if (rows.length === limit && compare(value, rows[limit - 1]) >= 0) return;
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compare(value, rows[mid]) < 0) hi = mid;
    else lo = mid + 1;
  }
  rows.splice(lo, 0, value);
  if (rows.length > limit) rows.pop();
}

// Sort small runs, then merge them in batches. The caller can yield to
// remote input between batches or discard unfinished work on a catalog change.
export function* sortInBatches<T, M>(
  items: T[], metadata: (item: T) => M, compare: (a: M, b: M) => number
): Generator<void, T[]> {
  const block = 128;
  let source: { item: T; meta: M }[] = [];
  for (let i = 0; i < items.length; i += block) {
    const run = items.slice(i, i + block).map(item => ({ item, meta: metadata(item) }));
    run.sort((a, b) => compare(a.meta, b.meta));
    source.push(...run);
    yield;
  }
  let target = new Array<(typeof source)[number]>(source.length);
  for (let width = block; width < source.length; width *= 2) {
    for (let left = 0; left < source.length; left += 2 * width) {
      const middle = Math.min(left + width, source.length);
      const end = Math.min(middle + width, source.length);
      let a = left;
      let b = middle;
      for (let k = left; k < end; k++) {
        target[k] = b >= end || (a < middle && compare(source[a].meta, source[b].meta) <= 0)
          ? source[a++] : source[b++];
        if ((k + 1) % 512 === 0) yield;
      }
    }
    [source, target] = [target, source];
  }
  const sorted: T[] = [];
  for (const row of source) {
    sorted.push(row.item);
    if (sorted.length % 512 === 0) yield;
  }
  return sorted;
}
