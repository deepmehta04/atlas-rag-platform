export const DEFAULT_FUSION_K = 60;

function candidateKey(match) {
  if (match && typeof match.chunkId === 'string' && match.chunkId.length > 0) {
    return match.chunkId;
  }

  return `${match?.documentId ?? 'unknown'}::${match?.chunkIndex ?? 'unknown'}`;
}

export function reciprocalRankFusion(lists, { k = DEFAULT_FUSION_K, weights = null } = {}) {
  if (!Number.isFinite(k) || k < 0) {
    throw new Error('fusion k must be a non-negative finite number.');
  }

  const aggregated = new Map();

  for (let listIndex = 0; listIndex < lists.length; listIndex += 1) {
    const list = Array.isArray(lists[listIndex]) ? lists[listIndex] : [];
    const weight = Array.isArray(weights) ? Number(weights[listIndex] ?? 1) : 1;

    if (!Number.isFinite(weight)) {
      throw new Error('fusion weights must be finite numbers.');
    }

    for (let rankIndex = 0; rankIndex < list.length; rankIndex += 1) {
      const match = list[rankIndex];
      const key = candidateKey(match);

      if (key === 'unknown::unknown') {
        continue;
      }

      const entry = aggregated.get(key) ?? {
        key,
        match,
        score: 0,
        bestRank: Number.POSITIVE_INFINITY,
        bestListIndex: Number.POSITIVE_INFINITY,
        sourceLists: []
      };

      entry.score += weight / (k + rankIndex + 1);
      entry.sourceLists.push({ listIndex, rank: rankIndex + 1, score: weight / (k + rankIndex + 1) });

      if (rankIndex + 1 < entry.bestRank || (rankIndex + 1 === entry.bestRank && listIndex < entry.bestListIndex)) {
        entry.bestRank = rankIndex + 1;
        entry.bestListIndex = listIndex;
        entry.match = match;
      }

      aggregated.set(key, entry);
    }
  }

  return [...aggregated.values()]
    .sort((a, b) => b.score - a.score || a.bestRank - b.bestRank || a.key.localeCompare(b.key))
    .map((entry, index) => ({
      ...entry.match,
      rrfScore: entry.score,
      fusionBestRank: entry.bestRank,
      fusionSourceLists: entry.sourceLists,
      fusionRank: index + 1
    }));
}
