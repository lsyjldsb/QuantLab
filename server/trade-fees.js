"use strict";

// Work in cents. The rate is expressed per 10,000, with at most four decimals.
// Round the commission on this order's entire same-day turnover, then deduct
// the amount already paid. A new trade date starts a new minimum.
function commission(fees, order, index) {
  const previous = order.commission?.index === index ? order.commission : null;
  const turnover = previous?.turnover ?? 0;
  const paid = previous?.paid ?? 0;
  const minimum = Math.round(fees.minimum * 100);
  const rate = BigInt(Math.round(fees.rate * 10000));
  return (cents) => {
    const total = BigInt(turnover + cents);
    const due = Number((total * rate + 50000000n) / 100000000n);
    // Optional historical charges are supplied by the execution model,
    // in units of 1/100,000. Round each component separately to cents.
    const charge = (n) => (n ? Number((total * BigInt(n) + 50000n) / 100000n) : 0);
    return Math.max(minimum, due) + charge(fees.transfer) + (order.buy ? 0 : charge(fees.stamp)) - paid;
  };
}

function quoteFill(fees, order, index, gross) {
  if (!fees?.enabled || !gross) return { amount: gross, fee: 0 };
  const cents = Math.round(gross * 100);
  const due = commission(fees, order, index)(cents);
  const prior = order.commission?.index === index ? order.commission : null;
  return {
    amount: (cents + (order.buy ? due : -due)) / 100,
    fee: due / 100,
    commission: {
      index,
      turnover: (prior?.turnover ?? 0) + cents,
      paid: (prior?.paid ?? 0) + due,
    },
  };
}

// Largest affordable gross value before share/lot rounding. A division by
// (1 + rate) alone can overspend around the minimum and half-cent boundaries.
function buyingPower(fees, order, index, budget) {
  if (!fees?.enabled) return budget;
  const fee = commission(fees, order, index);
  const cents = Math.round(budget * 100);
  let low = 0,
    high = cents;
  while (low < high) {
    const mid = low + Math.ceil((high - low) / 2);
    if (mid + fee(mid) <= cents) low = mid;
    else high = mid - 1;
  }
  return low / 100;
}

module.exports = { quoteFill, buyingPower };
