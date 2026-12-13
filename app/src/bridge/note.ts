// A note's letters: capitals this tall, mm (school handwriting).
import { MM } from './page';

export const NOTE_SIZE = 4;
const UNITS_PER_EM = 1000;
const CAP_HEIGHT = 700;

/** Letter size (px per em) for capitals `mm` tall. */
export const noteFontSize = (mm: number) => (Math.min(Math.max(mm || NOTE_SIZE, 2), 12) * MM * UNITS_PER_EM) / CAP_HEIGHT;
