/**
 * Plans created on first start only. Prices are in piastres (minor units) and are PLACEHOLDERS:
 * a platform administrator edits them through /platform/plans.
 */
export const DEFAULT_PLANS = [
  { code: 'FREE', name: 'Free', priceMonthly: 0, priceYearly: 0, maxWarehouses: 1, maxMembers: 3, maxProducts: 100 },
  { code: 'PRO', name: 'Pro', priceMonthly: 49_900, priceYearly: 499_000, maxWarehouses: 5, maxMembers: 20, maxProducts: 5_000 },
  { code: 'BUSINESS', name: 'Business', priceMonthly: 149_900, priceYearly: 1_499_000, maxWarehouses: null, maxMembers: null, maxProducts: null },
];
export const TRIAL_PLAN = 'PRO';
