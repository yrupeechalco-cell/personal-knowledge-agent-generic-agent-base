// Keep newline characters attached to their lines. Treat all changes by one
// editor as one range: a false conflict is preferable to interleaving edits.
function lines(text: string) {
  return text.split(/(?<=\n)/);
}

function edit(base: string[], next: string[]) {
  let start = 0;
  while (start < base.length && base[start] === next[start]) start++;
  let end = base.length;
  let tail = next.length;
  while (end > start && tail > start && base[end - 1] === next[tail - 1]) {
    end--;
    tail--;
  }
  return { start, end, insert: next.slice(start, tail) };
}

export function mergeDraft(original: string, local: string, disk: string): string | undefined {
  if (!original || !local || !disk || original === local || original === disk || local === disk) return;
  const base = lines(original);
  const [first, second] = [edit(base, lines(local)), edit(base, lines(disk))].sort((a, b) => a.start - b.start);
  if (first.end >= second.start) return;
  return base.slice(0, first.start).concat(first.insert, base.slice(first.end, second.start),
    second.insert, base.slice(second.end)).join("");
}
