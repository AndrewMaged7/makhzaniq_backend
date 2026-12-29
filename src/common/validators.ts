import { applyDecorators } from '@nestjs/common';
import { IsNumber, Max, Min } from 'class-validator';

/** Quantities: up to 3 decimals. */
export const IsQuantity = (min = 0.001) => applyDecorators(IsNumber({ maxDecimalPlaces: 3, allowNaN: false, allowInfinity: false }), Min(min), Max(1_000_000_000));
/** Unit prices: up to 4 decimals, never negative. */
export const IsPrice = () => applyDecorators(IsNumber({ maxDecimalPlaces: 4, allowNaN: false, allowInfinity: false }), Min(0), Max(1_000_000_000));
export const IsPercent = () => applyDecorators(IsNumber({ maxDecimalPlaces: 2 }), Min(0), Max(100));
