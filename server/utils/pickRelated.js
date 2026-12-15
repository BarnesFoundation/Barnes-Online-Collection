/**
 * Picks the objects a visually-related response returns.
 *
 * `sorted` is the candidate pool ordered by visual distance, nearest first. `dissimilarPercent`
 * is where the slider sits: 0 is "More similar", 100 is "More surprising". That share of the
 * result comes off the far end of the pool and the rest off the near end.
 *
 * The pool must be larger than `resultSize`. When it is not, the near and far slices meet and
 * cover the whole pool, so every slider position returns the same objects.
 *
 * @param {Array} sorted - candidates, nearest first
 * @param {number|string} dissimilarPercent - 0..100; anything unparseable falls back to 50,
 *   the position the slider starts at
 * @param {number} resultSize - how many objects to return
 * @returns {Array}
 */
const pickRelated = (sorted, dissimilarPercent, resultSize) => {
  const raw = Number(dissimilarPercent);
  const percent = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 50;

  const size = Math.max(0, Math.min(resultSize, sorted.length));
  const dissimilarCount = Math.round((size * percent) / 100);
  const similarCount = size - dissimilarCount;

  // slice(-0) is slice(0), the whole array, so the most-similar end has to short-circuit.
  const dissimilar = dissimilarCount > 0 ? sorted.slice(-dissimilarCount) : [];

  // The two counts add up to `size`, which is never more than the pool, so the slices cannot
  // overlap and no object can appear twice.
  return sorted.slice(0, similarCount).concat(dissimilar);
};

module.exports = { pickRelated };
