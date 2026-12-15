/**
 * Picks the objects a visually-related response returns.
 *
 * `sorted` is the candidate pool ordered by visual distance, nearest first. `dissimilarPercent`
 * is where the slider sits: 0 is "More similar", 100 is "More surprising". The result is a
 * window of `resultSize` candidates slid that far through the pool, so every position shows a
 * different set and the set changes gradually as the slider moves.
 *
 * Taking a share from each end instead looks stuck: the nearest candidates keep leading the
 * list, and only its tail changes until the slider reaches the very end.
 *
 * The pool must be larger than `resultSize`, or the window has nowhere to slide and every
 * position returns the same objects.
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
  const start = Math.round(((sorted.length - size) * percent) / 100);

  // One contiguous window, so an object can never appear twice.
  return sorted.slice(start, start + size);
};

module.exports = { pickRelated };
