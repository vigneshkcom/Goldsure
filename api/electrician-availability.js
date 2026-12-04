import {availableDates,dataforcePendingWorkers,scheduleDates,getAvailabilityStartDate,dailyLimits,bookingLimit,bookingRule,bookingWindowLimits,unavailableFor} from '../electrician-availability/availability.js';
import {lookupArea,suggestRoutes,appointmentWindow,routeIsBlocked,buildAreaRoutePreview,localitiesForArea,sameOrAdjoiningLocality} from '../lib/electrician-route-suggestions.js';
import {readScheduleCache,savedSchedule} from '../lib/electrician-schedule-cache.js';
import {syncSchedule} from '../lib/electrician-schedule-sync.js';
const requestLimits=new Map();
function enforceRateLimit(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const key = forwarded || String(req.headers['x-real-ip'] || 'local');
  const now = Date.now();
  for (const [ip, limit] of requestLimits) {
    if (now - limit.startedAt >= 60 * 1000) requestLimits.delete(ip);
  }
  const current = requestLimits.get(key);
  if (!current || now - current.startedAt >= 60 * 1000) {
    requestLimits.set(key, { startedAt: now, count: 1 });
    return;
  }
  current.count += 1;
  if (current.count > 20) throw Object.assign(new Error('Too many availability checks. Please wait a minute and try again.'), { status: 429 });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  const area = String(req.body?.area || '').trim();
  const refresh = req.body?.refresh === true;
  if (refresh && area) return res.status(400).json({error:'Refresh the calendar before searching an area.'});
  const alarmType = req.body?.alarmType ?? 'battery';
  const durationMinutes = Number(req.body?.durationMinutes ?? 60);
  if (![30, 60, 90, 120].includes(durationMinutes)) return res.status(400).json({ error: 'Select a valid job duration.' });
  if (!['battery', 'hardwired'].includes(alarmType)) {
    return res.status(400).json({ error: 'Select battery-only or hardwired / mixed alarms.' });
  }
  const target = area ? lookupArea(area) : null;
  if (area && (area.length > 100 || !target)) {
    return res.status(400).json({ error: 'Enter a suburb name or a four-digit postcode.' });
  }

  try {
    enforceRateLimit(req);
    const start = getAvailabilityStartDate();
    if (!scheduleDates.some(day => day.date >= start)) {
      return res.status(200).json({ matches: [], incomplete: false });
    }
    // One worker per request keeps live refresh within the serverless time limit.
    // Use the same database lease and retry cooldown as the background worker.
    const refreshResult = refresh ? await syncSchedule({enrich:false}) : null;
    const snapshot = savedSchedule(await readScheduleCache(), scheduleDates);
    const schedule = snapshot.schedule.filter(row => row.date >= start);
    const metadata = {updatedAt:snapshot.updatedAt, stale:snapshot.stale, retryAt:snapshot.retryAt,
      ...(refresh ? {refresh:{...refreshResult,workers:[...new Set(availableDates.flatMap(day=>day.electricians))]
        .filter(name=>!dataforcePendingWorkers.includes(name))}} : {})};
    // Counts and suggestions must come from the same fresh Dataforce snapshot.
    const counts = schedule.map(({ date, name, appointments, stale }) => ({
      date, name, stale, unavailableReason: unavailableFor(date, name) || null,
      bookedAreas: [...new Set((appointments || []).map(item => {
        const place = snapshot.locations.get(item.customerId);
        return place ? [place.suburb, place.postcode].filter(Boolean).join(' ') : 'Area awaiting sync';
      }))],
      jobCount: appointments?.length ?? null,
      windowCounts: appointments ? {
        AM: appointments.filter(item => appointmentWindow(item.scheduledDate) === 'AM').length,
        PM: appointments.filter(item => appointmentWindow(item.scheduledDate) === 'PM').length,
        unknown: appointments.filter(item => !appointmentWindow(item.scheduledDate)).length
      } : null
    }));
    if (!area) {
      return res.status(200).json({ matches: counts, incomplete: counts.some(row => row.jobCount === null), ...metadata });
    }

    const upcoming = schedule.filter(row => !unavailableFor(row.date, row.name) && !row.stale && row.date >= start && (
      row.appointments === null || (bookingLimit(row.date, row.name) != null
        
        && row.appointments.length < bookingLimit(row.date, row.name))
    ));
    const locations = snapshot.locations;
    const targetLocalities = localitiesForArea(target);
    const suggestions = suggestRoutes(upcoming, target, locations, dailyLimits, {
      alarmType, durationMinutes, maxOptions: 36
    });
    // Only the configured browser Maps key can verify driving routes.
    // Candidates remain explicitly unverified until the page checks both legs.
    return res.status(200).json({
      bookedRoutes: schedule.flatMap(row => {
        if (routeIsBlocked(row.name, row.date, target)) return [];
        const windows = new Map();
        for (const appointment of row.appointments || []) {
          const place = locations.get(appointment.customerId);
          if (!place) continue;
          const exact = (!target.postcode || place.postcode === target.postcode)
            && (!target.suburb || lookupArea(place.suburb)?.suburb === target.suburb);
          const adjoining = !exact && targetLocalities.some(locality=>sameOrAdjoiningLocality(locality,place));
          if (!exact && !adjoining) continue;
          const window = appointmentWindow(appointment.scheduledDate);
          if (window) {
            if (!windows.has(window)) windows.set(window,{areas:new Set(),exact:false});
            const group = windows.get(window);
            group.areas.add([place.suburb,place.postcode].join(' '));
            group.exact ||= exact;
          }
        }
        return [...windows].map(([window,{areas,exact}]) => {
          const unavailableReason=unavailableFor(row.date,row.name);
          const limit=bookingLimit(row.date,row.name);
          const windowsLimit=bookingWindowLimits(row.date,row.name);
          const dailyFull=row.appointments.length>=limit;
          const windowFull=row.appointments.filter(a=>appointmentWindow(a.scheduledDate)===window).length>=windowsLimit?.[window];
          return {name:row.name,date:row.date,window,nearby:!exact,routePreview:unavailableReason ? null : buildAreaRoutePreview(row,target,locations,window),bookedArea:[...areas].join(' / '),
            unavailable:!!unavailableReason, full:dailyFull || windowFull,
            unavailableReason:unavailableReason || (row.stale ? 'Awaiting recent sync' : dailyFull ? 'Daily limit reached' :
              windowFull ? window+' limit reached' : 'No verified slot')};
        });
      }),
      matches: [], candidates: suggestions.matches.map(candidate=>({ ...candidate,
        routePreview:buildAreaRoutePreview(schedule.find(row=>row.name===candidate.name && row.date===candidate.date),target,locations,candidate.window)
      })), routeVerificationRequired: true,
      incomplete: suggestions.incomplete || snapshot.stale, counts, ...metadata
    });
  } catch (error) {
    console.error('Electrician availability lookup failed:', error);
    return res.status(error.status || 502).json({ error: 'Availability could not be checked. Please try again.' });
  }
}
