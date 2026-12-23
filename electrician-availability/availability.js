export const year = 2026;
export const months = [
  { name: "November 2026", month: 11, firstDay: 28, days: 28 },
  { name: "December 2026", month: 12, days: 31 },
  { name: "January 2027", year: 2027, month: 1, days: 31, showUnrosteredBookings: true }
];

export const areaSearchStartDate = '2026-12-01';

const extraSaturday = '2026-11-28';
const brisbaneDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Australia/Brisbane', year: 'numeric', month: '2-digit', day: '2-digit'
});

export function getAvailabilityStartDate(now = new Date()) {
  const today = brisbaneDate.format(now);
  if (today <= extraSaturday) return extraSaturday;
  return today > areaSearchStartDate ? today : areaSearchStartDate;
}

// Keep unavailable workers visible for existing bookings, but never offer new slots.
export const unavailableDays = {};
const hiddenUnavailableDays = {
  '2026-12-17': { Peter: 'Not available' },
  '2026-12-29': { Matthew: 'Not available' }
};
const hasNoJanuaryShift = (date, name) =>
  date.startsWith('2027-01-') && !availability['1-' + Number(date.slice(-2))]?.includes(name);
export const unavailableFor = (date, name) => unavailableDays[date]?.[name] ??
  hiddenUnavailableDays[date]?.[name] ?? (hasNoJanuaryShift(date, name) ? 'No rostered shift' : undefined);

export const dailyLimits = { Gurdip: 7, Alex: 13, Mason: 9, Nigel: 8, Peter: 8, John: 6, Bradley: 12, Matthew: 7 };
export const fieldworkerIds = { Alex: 1009, Gurdip: 1011, Josh: 1013, Mason: 1012, Nigel: 1014, Peter: 1015, John: 1016, Bradley: 1017, Matthew: 1018 };

// Workers without a confirmed fieldworker ID remain visible without booking sync.
export const dataforcePendingWorkers = [];

// Mason has three bookings on 30 November: offer one more before 2 December.
export const bookingPriorities = {
  '2026-11-30/Mason': { rank: 0, limit: 4, southGoldCoast: true },
  '2026-12-02/Mason': { rank: 1, southGoldCoast: true },
  '2026-11-26/Josh': { rank: 2, limit: 5, batteryOnly: true },
  '2026-11-26/Gurdip': { rank: 3, batteryOnly: true },
  '2026-11-27/Gurdip': { rank: 4, batteryOnly: true }
};

export const bookingRule = (date, name) => bookingPriorities[date + '/' + name];
const shifts = {
  '2027-01-04/John': { limit: 7 },
  '2027-01-18/Mason': { limit: 8 },
  '2027-01-20/Mason': { limit: 8 },
  '2027-01-22/Mason': { limit: 8 },
  '2026-12-16/Bradley': { limit: 4, startHour: 14, endHour: 18, label: '2 pm - 6 pm' },
  '2026-12-17/Bradley': { limit: 4, startHour: 14, endHour: 18, label: '2 pm - 6 pm' },
  '2026-12-18/Bradley': { limit: 4, startHour: 14, endHour: 18, label: '2 pm - 6 pm' },
  '2026-12-19/Gurdip': { limit: 6 },
  '2026-12-21/Bradley': { limit: 10 },
  '2026-12-21/Gurdip': { limit: 6 },
  '2026-12-21/Peter': { limit: 7 },
  '2026-12-22/Bradley': { limit: 9 },
  '2026-12-23/Bradley': { limit: 13 },
  '2026-12-24/Bradley': { limit: 10 },
  '2026-12-08/Peter': { limit: 4 },
  '2026-12-12/Mason': { limit: 6 },
  '2026-12-22/Gurdip': { limit: 6 },
  '2026-12-22/Mason': { limit: 8, startHour: 7 },
  '2026-12-28/Gurdip': { limit: 6 },
  '2026-12-28/Matthew': { limit: 5 },
  '2026-12-30/Gurdip': { limit: 5 }
};
export const shiftFor = (date, name) => shifts[date + '/' + name];
export const bookingLimit = (date, name) => hasNoJanuaryShift(date, name) ? undefined :
  shiftFor(date, name)?.limit ?? bookingRule(date, name)?.limit ?? dailyLimits[name];

// The extra job on an odd-capacity day belongs to the morning.
export function bookingWindowLimits(date, name) {
  const total = bookingLimit(date, name);
  if (total == null) return null;
  if (shiftFor(date, name)?.startHour >= 12) return { AM: 0, PM: total };
  return { AM: Math.ceil(total / 2), PM: Math.floor(total / 2) };
}

export const availability = {
  // November
  "11-23":["Gurdip"],
  "11-24":["Gurdip","Alex"],
  "11-25":["Gurdip"],
  "11-26":["Gurdip","Alex","Josh"],
  "11-27":["Gurdip","Josh"],
  "11-28":["Gurdip"],
  "11-30":["Gurdip","Mason"],
  // December
  "12-1":["Gurdip"],
  "12-2":["Gurdip","Mason"],
  "12-3":["Gurdip"],
  "12-4":["Gurdip","Nigel"],
  "12-5":["Gurdip"],
  "12-7":["Gurdip","Alex","Mason","Peter","John"],
  "12-8":["Gurdip","Alex","Mason","Peter","John"],
  "12-9":["Gurdip","John"],
  "12-10":["Gurdip","John"],
  "12-11":["Gurdip","Alex","Nigel","John"],
  "12-12":["Mason","Gurdip","Nigel"],
  "12-14":["Gurdip","Alex","Mason","John"],
  "12-15":["Gurdip","Alex","Mason","John"],
  "12-16":["Gurdip","Mason","John","Bradley"],
  "12-17":["Gurdip","John","Bradley","Nigel"],
  "12-18":["Gurdip","Alex","Nigel","John","Bradley"],
  "12-19":["Gurdip","Nigel"],
  "12-21":["Gurdip","Alex","Peter","John","Bradley","Matthew","Nigel"],"12-22":["Gurdip","Mason","John","Bradley","Matthew","Nigel"],"12-23":["Gurdip","John","Bradley","Matthew"],"12-24":["Gurdip","Bradley"],
  "12-25":"Closed","12-26":"Closed",
  "12-28":["Gurdip","Matthew"],"12-29":["Gurdip"],"12-30":["Gurdip"],
  // January
  "1-4":["Mason","John"],
  "1-18":["Gurdip","John","Nigel","Mason"],
  "1-19":["Gurdip","John","Nigel"],
  "1-20":["Gurdip","John","Mason"],
  "1-21":["Gurdip","John"],
  "1-22":["Gurdip","John","Nigel","Mason"],
  "1-23":["Nigel"],
  "1-25":["Gurdip","John"],
  "1-26":["Gurdip","John"],
  "1-27":["Gurdip","John"],
  "1-28":["Gurdip","John"],
  "1-29":["Gurdip","John","Nigel"],
  "1-30":["Nigel"]
};

export const dateKey = (month, day) =>
  [months.find(entry => entry.month === Number(month))?.year ?? year, String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');

export const availableDates = Object.entries(availability)
  .filter(([, electricians]) => Array.isArray(electricians))
  .map(([day, electricians]) => ({ date: dateKey(...day.split('-')), electricians }))
  .filter(({ date }) => date === extraSaturday || date >= areaSearchStartDate)
  .sort((a, b) => a.date.localeCompare(b.date));


// Read existing bookings for all linked workers, including outside rostered shifts.
export const syncWorkerNames = [...new Set([
  ...availableDates.flatMap(day => day.electricians),
  ...Object.keys(fieldworkerIds)
])];
const fullMonthDates = months.filter(month => month.showUnrosteredBookings).flatMap(month =>
  Array.from({length: month.days}, (_, i) => ({
    date: dateKey(month.month, i + 1), electricians: syncWorkerNames
  })));
export const scheduleRangeEnd = '2027-02-01'; // Exclusive upper bound.

// Include unavailable workers when reading booked jobs so they remain visible.
export const scheduleDates = [
  ...availableDates.filter(day => !day.date.startsWith('2027-01-')).map(day => ({
    ...day,
    electricians: [...new Set([
      ...day.electricians,
      ...Object.keys(unavailableDays[day.date] || {}),
      ...Object.keys(hiddenUnavailableDays[day.date] || {})
    ])]
  })),
  ...fullMonthDates
];
