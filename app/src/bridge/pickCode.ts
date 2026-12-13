// Millimetres of a sheet, as written in a drawing's commands.
export interface SheetMm {
  x: number;
  y: number;
}

export const mmText = (v: number) => {
  const r = Math.round(v * 10) / 10;
  return String(Object.is(r, -0) ? 0 : r);
};
