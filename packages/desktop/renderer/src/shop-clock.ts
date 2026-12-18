/**
 * The one place the renderer reaches the shop's calendar (core `dates.ts`).
 *
 * Core has no `@tillbase/core/dates` export yet, so this file imports the source
 * file directly (it has no imports of its own, so the bundle stays small and has
 * no Node code). When core adds that export, change only the line below.
 */
export {
  addDays,
  dayEndISO,
  dayStartISO,
  endOfMonth,
  getBusinessCalendar,
  localDate,
  setBusinessCalendar,
  startOfMonth,
  wallClock,
} from "../../../core/src/dates";
