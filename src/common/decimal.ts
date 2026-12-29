import { Prisma } from '@prisma/client';

export const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
export type Dec = Prisma.Decimal;
export const ZERO = D(0);
export const sum = (values: Dec[]) => values.reduce((a, b) => a.plus(b), ZERO);
export const money = (v: Dec) => v.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
