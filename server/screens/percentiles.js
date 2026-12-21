"use strict";

// A high value is favorable for sign=1, a low value for sign=-1. Tied rows
// receive the average of their one-based ranks, divided by the pool size.
function scorePercentiles(pool, factors, format) {
  const sorted = pool.slice();
  for (const { pick } of pool) if (pick) pick.factors = [];
  factors.forEach(({ label, weight, sign }, k) => {
    sorted.sort((a, b) => sign * (a.metrics[k] - b.metrics[k]));
    for (let i = 0; i < sorted.length; ) {
      const raw = sorted[i].metrics[k];
      let end = i + 1;
      while (end < sorted.length && sorted[end].metrics[k] === raw) end++;
      const q = (i + 1 + end) / (2 * sorted.length);
      for (let j = i; j < end; j++) {
        const row = sorted[j].pick;
        if (!row) continue;
        const value = format(raw, k) + " · 分位 " + (100 * q).toFixed(2) + "%";
        row.factors.push({ label, value, weight, points: weight * q });
      }
      i = end;
    }
  });
  for (const { pick } of pool) {
    if (!pick) continue;
    const total = pick.factors.reduce((sum, f) => sum + f.points, 0);
    pick.score = Number(total.toFixed(8));
  }
}

module.exports = scorePercentiles;
