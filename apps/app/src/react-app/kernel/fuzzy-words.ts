export const normalizeSearchText = (value: string) =>
  value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

export function nameWords(value: string): string[] {
  return normalizeSearchText(value)
    .split(/[\s/_:()[\],]+|-(?!\d)|(?<=[a-z])-(?=\d)/)
    .flatMap((word) => {
      const trimmed = word.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
      if (!trimmed) return [];
      const parts = trimmed.match(/[a-z]+|\d+(?:\.\d+)*/g) ?? [];
      return parts.length > 1 ? [trimmed, ...parts] : [trimmed];
    });
}

function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let older: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, older[j - 2] + 1);
      current.push(value);
    }
    if (Math.min(...current) > limit) return limit + 1;
    older = previous;
    previous = current;
  }
  return previous[b.length];
}

function isSubsequence(query: string, word: string): boolean {
  let index = 0;
  for (const char of word) if (char === query[index]) index++;
  return index === query.length;
}

export function wordScore(query: string, word: string): number {
  if (query === word) return 100;
  if (/\d/.test(query)) {
    return word.startsWith(query) && (word.length === query.length || word[query.length] === ".") ? 85 : 0;
  }
  if (word.startsWith(query)) return query.length >= 2 || word.length <= 3 ? 80 : 50;
  if (query.length < 3) return 0;
  if (word.includes(query)) return 55;
  const limit = query.length >= 8 ? 2 : query.length >= 4 ? 1 : 0;
  if (limit && editDistance(query, word, limit) <= limit) return 60;
  if (limit && word.length > query.length && editDistance(query, word.slice(0, query.length), limit) <= limit) return 50;
  if (query.length >= 4 && isSubsequence(query, word)) return 40;
  return 0;
}
