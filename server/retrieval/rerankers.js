function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value) {
  const normalized = normalizeText(value);
  return normalized.length === 0 ? [] : normalized.split(' ').filter((term) => term.length >= 3);
}

export function termOverlapScore(query, match) {
  const terms = [...new Set(tokenize(query))];

  if (terms.length === 0) {
    return 0;
  }

  const context = normalizeText([match?.fileName, match?.chunkText].filter(Boolean).join(' '));
  const contextTerms = new Set(context.split(' ').filter(Boolean));
  const overlap = terms.filter((term) => contextTerms.has(term)).length;
  const phraseBonus = context.includes(normalizeText(query)) ? 0.1 : 0;

  return Math.min(1, overlap / terms.length + phraseBonus);
}

export function createTermOverlapReranker() {
  return {
    name: 'term-overlap-v1',
    rerank(query, matches = []) {
      return matches
        .map((match, index) => {
          const score = termOverlapScore(query, match);
          return {
            ...match,
            rerankScore: score,
            originalRank: index + 1
          };
        })
        .sort((a, b) => b.rerankScore - a.rerankScore
          || Number(b.relevanceScore ?? b.similarity ?? 0) - Number(a.relevanceScore ?? a.similarity ?? 0)
          || a.originalRank - b.originalRank);
    }
  };
}
