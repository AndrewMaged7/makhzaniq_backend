import { toPdf } from '../src/modules/reports/renderers';
import { atoms, isRtl, visualOrder } from '../src/modules/reports/rtl';

const drawn = (s: string) => visualOrder(atoms(s)).map((a) => a.text).join('');

describe('Arabic in PDF reports', () => {
  it('orders Arabic right to left and keeps numbers and dates readable', () => {
    expect(isRtl('مخزن القاهرة')).toBe(true);
    expect(drawn('مخزن القاهرة')).toBe('القاهرة مخزن');
    expect(drawn('مقاس ١٠')).toBe('١٠ مقاس');
    expect(drawn('بتاريخ 2026-12-28')).toBe('2026-12-28 بتاريخ');
    expect(drawn('مخزن (أ)')).toBe('(أ) مخزن');
    expect(drawn('Bolt M8')).toBe('Bolt M8');
  });

  it('builds a report with long mixed text', async () => {
    const pdf = await toPdf('تقرير المخزون', [{ product: 'وصف طويل '.repeat(60), note: 'a\nب', quantity: 5 }]);
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
  });
});
