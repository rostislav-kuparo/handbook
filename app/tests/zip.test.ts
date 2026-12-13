import { describe, expect, it } from 'vitest';
import { crc32, zip } from '../src/util/zip';

describe('zip', () => {
  it('crc32 of a known text', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
  it('a stored archive: local headers, the directory and its end', () => {
    const z = zip([{ name: 'Іваненко_ІДЗ.pdf', bytes: new Uint8Array([1, 2, 3]) }, { name: 'b.jpg', bytes: new Uint8Array(10) }]);
    const v = new DataView(z.buffer);
    expect(v.getUint32(0, true)).toBe(0x04034b50);
    expect(v.getUint32(z.length - 22, true)).toBe(0x06054b50);
    expect(v.getUint16(z.length - 12, true)).toBe(2);
    const dir = v.getUint32(z.length - 6, true);
    expect(v.getUint32(dir, true)).toBe(0x02014b50);
  });
});
