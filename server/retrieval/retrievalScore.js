export function retrievalScore(match) {
  const score = Number(match?.relevanceScore ?? match?.similarity ?? 0);
  return Number.isFinite(score) ? score : 0;
}

export function topRetrievalScore(sources = []) {
  return sources.length > 0 ? retrievalScore(sources[0]) : 0;
}
