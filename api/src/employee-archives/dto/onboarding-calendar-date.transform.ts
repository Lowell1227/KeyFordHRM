import { Transform } from 'class-transformer';

/** Keep impossible calendar days invalid after the Date conversion normalizes them. */
export const PreserveInvalidCalendarDay = () => Transform(({ value, obj, key }) => {
  const raw = obj[key];
  if (typeof raw !== 'string') return value;
  const parts = /^(\d{4})-(\d{1,2})-(\d{1,2})(?=$|[Tt\s])/.exec(raw.trim());
  if (!parts) return value;
  const [, year, month, dayOfMonth] = parts;
  const day = `${year}-${month.padStart(2, '0')}-${dayOfMonth.padStart(2, '0')}`;
  const date = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) return new Date(NaN);
  return parts[0] === raw.trim() ? date : value;
});
