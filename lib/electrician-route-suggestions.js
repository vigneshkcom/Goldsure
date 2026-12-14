import { appointmentMinutes, insertionCandidates } from './electrician-route-fit.js';
import centroids from './queensland-locality-centroids.js';
import localityNeighbors from './queensland-locality-neighbors.js';
import { shiftFor, bookingRule, bookingLimit, bookingWindowLimits, unavailableFor, fieldworkerIds } from '../electrician-availability/availability.js';

const MAX_OPTIONS = 6;
const NEARBY_KM = 12;
const ON_ROUTE_KM = 18;
const JOSH_PRIORITY_KM = 50;
const MAX_EXTRA_KM = 4;

const startingAreas = {
  Alex: ["D'Aguilar", '4514'],
  Gurdip: ['Mango Hill', '4509'],
  Josh: ['Bray Park', '4500'],
  Mason: ['Elanora', '4221'],
  Nigel: ['Brassall', '4305'],
  Peter: ['East Brisbane', '4169'],
  John: ['Manly West', '4179'],
  Bradley: ['Greenbank', '4124'],
  Matthew: ['Cornubia', '4130'],
  Munesh: ['Greenbank', '4124']
};

// Exact starting/ending addresses for workers whose routes must return towards home.
const homeAddresses = {
  Bradley: '11 Jackson Place, Greenbank QLD 4124, Australia',
  Matthew: '6 Barina Court, Cornubia QLD 4130, Australia'
};

const normalise = value => String(value || '').toLowerCase().trim().replace(/\u2019/g, "'").replace(/\s+/g, ' ');

export function lookupArea(value) {
  const text = value.trim();
  const match = text.match(/^(?:(.*?)\s*[, ]\s*)?(\d{4})$/);
  const suburb = normalise(match ? match[1] : text);
  const postcode = match?.[2] || '';
  if ((!suburb && !postcode) || !/^[\p{L}\p{M}\s.'\u2019()-]*$/u.test(suburb)) return null;
  return { suburb, postcode };
}

const bySuburbAndPostcode = new Map();
const bySuburb = new Map();
const byPostcode = new Map();
for (const [suburb, postcode, weight, lat, lon] of centroids) {
  const name = normalise(suburb);
  const point = { lat, lon };
  const key = name + '/' + postcode;
  if (!bySuburbAndPostcode.has(key)) bySuburbAndPostcode.set(key, point);
  if (!bySuburb.has(name)) bySuburb.set(name, point);
  const total = byPostcode.get(postcode) || { count: 0, lat: 0, lon: 0 };
  total.count += weight;
  total.lat += lat * weight;
  total.lon += lon * weight;
  byPostcode.set(postcode, total);
}

function position({ suburb, postcode }) {
  const name = normalise(suburb);
  if (name && postcode) return bySuburbAndPostcode.get(name + '/' + postcode);
  if (name) return bySuburb.get(name);
  const total = byPostcode.get(postcode);
  return total && { lat: total.lat / total.count, lon: total.lon / total.count };
}

function distanceKm(from, to) {
  const rad = Math.PI / 180;
  const dLat = (to.lat - from.lat) * rad;
  const dLon = (to.lon - from.lon) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(from.lat * rad) * Math.cos(to.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, a)));
}

// Dataforce's scheduled time is authoritative. Never infer window bookings
// from distance, route position, or unused daily capacity.
export function appointmentWindow(value) {
  const text = String(value || '').trim();
  const twelveHour = text.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)\b/i);
  if (twelveHour) {
    const hour = Number(twelveHour[1]);
    return hour >= 1 && hour <= 12 && Number(twelveHour[2]) < 60
      ? twelveHour[3].toUpperCase() : null;
  }
  const clock = text.match(/(?:T|\s)(\d{1,2}):(\d{2})(?::\d{2})?/);
  if (!clock || Number(clock[1]) > 23 || Number(clock[2]) > 59) return null;
  // Midnight is Dataforce's date-only / unallocated-time placeholder.
  if (Number(clock[1]) === 0 && Number(clock[2]) === 0) return null;
  return Number(clock[1]) < 12 ? 'AM' : 'PM';
}

function routeWindows(stops, limits) {
  if (stops.some(stop => !stop.window)) return null;
  const groups = {
    AM: stops.filter(stop => stop.window === 'AM'),
    PM: stops.filter(stop => stop.window === 'PM')
  };
  return Object.entries(groups).map(([window, stops]) => ({
    window, stops, remaining: Math.max(0, limits[window] - stops.length)
  })).filter(group => group.remaining > 0);
}

// Southern Gold Coast: Robina / Burleigh and suburbs farther south.
// Coordinates also include nearby hinterland; northern Gold Coast stays on normal routes.
export function isSouthGoldCoast(area) {
  if (!area.suburb && ['4213', '4220', '4221', '4223', '4224', '4225', '4226', '4227', '4228'].includes(area.postcode)) return true;
  const point = position(area);
  return !!point && point.lat <= -28.065 && point.lat >= -28.20
    && point.lon >= 153.28 && point.lon <= 153.56;
}


// Gurdip cannot take work towards Ipswich on this rostered day.
export function isIpswichDirection(area) {
  const postcode = Number(area.postcode);
  if (postcode === 4124 || (postcode >= 4300 && postcode <= 4347)) return true;
  const name = normalise(area.suburb);
  if (['ipswich','greenbank','new beith','springfield','springfield lakes','spring mountain',
    'redbank','redbank plains','goodna','camira','bellbird park','brookwater',
    'augustine heights','collingwood park','ripley','south ripley'].includes(name)) return true;
  const point = position(area);
  // Include the western Brisbane approach as well as Ipswich itself.
  return !!point && point.lat <= -27.48 && point.lon <= 153.00;
}

export function routeIsBlocked(name, date, area) {
  return name === 'Gurdip' && date === '2026-12-08' && isIpswichDirection(area);
}


export function localitiesForArea(area) {
  return centroids.filter(([name,postcode]) =>
    (!area.suburb || normalise(name) === normalise(area.suburb)) &&
    (!area.postcode || postcode === area.postcode)
  ).map(([name,postcode,,lat,lon]) => ({
    suburb:name,postcode,key:normalise(name)+'/'+postcode,point:{lat,lon}
  }));
}
export function sameOrAdjoiningLocality(target, booked) {
  const key=normalise(booked.suburb)+'/'+booked.postcode;
  return target.key===key || (localityNeighbors[key] || []).includes(target.key);
}


export function buildAreaRoutePreview(row, area, locations, window) {
  const workerId=row.workerId || fieldworkerIds[row.name];
  const stops=(row.appointments || []).map(appointment=>({
    ...appointment,minute:appointmentMinutes(appointment.scheduledDate),place:locations.get(appointment.customerId)
  })).sort((a,b)=>a.minute-b.minute);
  const [suburb,postcode]=startingAreas[row.name] || [];
  const base=position({suburb,postcode});
  const homeAddress=homeAddresses[row.name] || [suburb,'QLD',postcode,'Australia'].join(' ');
  if(!workerId || !base || row.appointments == null || stops.some(stop=>stop.minute==null || !stop.appointmentId || !stop.place || !position(stop.place)))return null;
  const targets=localitiesForArea(area);
  if(!stops.length) {
    const target=targets.filter(target=>sameOrAdjoiningLocality(target,{suburb,postcode}))
      .sort((a,b)=>distanceKm(a.point,base)-distanceKm(b.point,base))[0];
    return target ? {date:row.date,workerId,address:[target.suburb,'QLD',target.postcode,'Australia'].join(' '),
      insertPosition:0,slot:window,availabilityVerified:false,appointmentIds:[],
      homeAddress,createdAt:Date.now()} : null;
  }
  const anchors=stops.filter(stop=>appointmentWindow(stop.scheduledDate)===window);
  const target=targets.sort((a,b)=>
    Math.min(...anchors.map(stop=>distanceKm(a.point,position(stop.place))))-
    Math.min(...anchors.map(stop=>distanceKm(b.point,position(stop.place))))
  )[0];
  if(!target)return null;
  let best={position:0,extra:Infinity};
  for(let index=0;index<=stops.length;index++){
    const beforeWindow=index?appointmentWindow(stops[index-1].scheduledDate):null;
    const afterWindow=index<stops.length?appointmentWindow(stops[index].scheduledDate):null;
    if(beforeWindow!==window && afterWindow!==window)continue;
    const before=index?position(stops[index-1].place):base;
    const after=index<stops.length?position(stops[index].place):base;
    const extra=distanceKm(before,target.point)+distanceKm(target.point,after)-distanceKm(before,after);
    if(extra<best.extra)best={position:index,extra};
  }
  return {date:row.date,workerId,address:[target.suburb,'QLD',target.postcode,'Australia'].join(' '),
    insertPosition:best.position,slot:window,availabilityVerified:false,
    appointmentIds:stops.map(stop=>String(stop.appointmentId)),
    ...(homeAddresses[row.name] ? {homeAddress} : {}),createdAt:Date.now()};
}

export function suggestRoutes(schedule, area, locations, dailyLimits, { alarmType = 'battery', checkRoute = true, durationMinutes = 60, maxOptions = MAX_OPTIONS } = {}) {
  let incomplete = schedule.some(row => row.appointments === null);
  const target = position(area);
  const south = isSouthGoldCoast(area);
  const options = [];
  for (const row of schedule) {
    if (unavailableFor(row.date, row.name) || routeIsBlocked(row.name, row.date, area)) continue;
    const rule = bookingRule(row.date, row.name);
    if (alarmType === 'hardwired' && ((row.date < '2026-12-01' && row.date !== '2026-11-28') || rule?.batteryOnly)) continue;
    if (rule?.southGoldCoast && !south) continue;
    if (row.appointments === null) {
      continue;
    }
    const limit = bookingLimit(row.date, row.name) ?? dailyLimits[row.name];
    if (limit == null || row.appointments.length >= limit) continue;
    const [suburb, postcode] = startingAreas[row.name] || [];
    const base = position({ suburb, postcode });
    if (!base) { incomplete = true; continue; }
    const stops = [];
    for (const appointment of row.appointments) {
      const place = locations.get(appointment.customerId);
      const point = place && position(place);
      if (!point) { incomplete = true; continue; }
      const exact = (!area.suburb || normalise(place.suburb) === area.suburb)
        && (!area.postcode || place.postcode === area.postcode);
      stops.push({ ...place, exact, point, window: appointmentWindow(appointment.scheduledDate), minute: appointmentMinutes(appointment.scheduledDate), duration: Number(appointment.duration) });
    }
    // Every booked job must participate in the route split.
    if (stops.length !== row.appointments.length) { incomplete = true; continue; }
    const radial = stops.map(stop => ({ ...stop, distance: distanceKm(stop.point, base) }))
      .sort((a, b) => b.distance - a.distance);
    const windowLimits = bookingWindowLimits(row.date, row.name)
      ?? { AM: Math.ceil(limit / 2), PM: Math.floor(limit / 2) };
    const windows = routeWindows(radial, windowLimits);
    if (windows === null) { incomplete = true; continue; }
    if (!windows.length) continue;
    if (checkRoute && stops.some(stop => stop.minute == null || !Number.isFinite(stop.duration) || stop.duration <= 0)) {
      incomplete = true;
      continue;
    }
    // Keep new Bradley and Matthew stops heading towards their home bases without moving existing jobs.
    const plansForShift = (...args) => insertionCandidates(...args).filter(plan => {
      if (!homeAddresses[row.name]) return true;
      const ordered = [...stops].sort((a,b) => a.minute - b.minute);
      const previous = ordered[plan.insertPosition - 1], next = ordered[plan.insertPosition];
      const targetDistance = distanceKm(plan.target, base);
      return (!previous || distanceKm(previous.point, base) >= targetDistance)
        && (!next || targetDistance >= distanceKm(next.point, base));
    });
    const priorityWindow = windows.map(group => group.window).join(' / ');
    const remaining = limit - row.appointments.length;
    // Fill Josh's battery-only Brisbane day before assigning nearby November alternatives.
    // An empty route must not restrict him to suburbs around his home base.
    if (!checkRoute && row.name === 'Josh' && rule?.batteryOnly && target
        && distanceKm(target, base) <= JOSH_PRIORITY_KM) {
      options.push({ date: row.date, name: row.name, window: priorityWindow,
        bookedArea: 'Brisbane priority area', nearby: false,
        proximity: distanceKm(target, base), remaining, rank: rule.rank,
        batteryOnly: true, exact: false });
      continue;
    }
    // Reserve the southern area for Mason even when his day has no route yet.
    if (!checkRoute && rule?.southGoldCoast && south) {
      options.push({ date: row.date, name: row.name, window: priorityWindow,
        bookedArea: 'South Gold Coast', nearby: false, proximity: 0,
        remaining, rank: rule.rank, batteryOnly: false, exact: false });
      continue;
    }
    // Josh's priority day can be started around his base before it has bookings.
    if (!checkRoute && !row.appointments.length && rule && target && distanceKm(target, base) <= ON_ROUTE_KM) {
      options.push({ date: row.date, name: row.name, window: priorityWindow,
        bookedArea: [suburb, postcode].join(' '), nearby: true,
        proximity: distanceKm(target, base), remaining, rank: rule.rank,
        batteryOnly: !!rule.batteryOnly, exact: false });
      continue;
    }
    // A freshly synced empty day can start in the home suburb or one adjoining
    // suburb. It is a proposed first booking, never an existing booked route.
    if (checkRoute && !stops.length) {
      const targets=localitiesForArea(area).filter(locality=>sameOrAdjoiningLocality(locality,{suburb,postcode}));
      for (const group of windows) {
        const startHour=shiftFor(row.date,row.name)?.startHour ?? 8;
        const plans=targets.flatMap(locality=>plansForShift([],locality.point,base,group.window,durationMinutes,true,startHour,shiftFor(row.date,row.name)?.endHour)
          .map(plan=>({...plan,previousEnd:startHour*60,nextStart:(shiftFor(row.date,row.name)?.endHour ?? 16)*60,
            targetAddress:[locality.suburb,'QLD',locality.postcode,'Australia'].join(' ')})));
        if (!plans.length) continue;
        options.push({date:row.date,name:row.name,window:group.window,
          bookedArea:[suburb,postcode].join(' '),nearby:true,startingRoute:true,
          proximity:Math.min(...targets.map(locality=>distanceKm(locality.point,base))),
          remaining,windowRemaining:group.remaining,rank:rule?.rank,
          batteryOnly:!!rule?.batteryOnly,exact:targets.some(locality=>normalise(locality.suburb)===normalise(suburb)),
          routePlans:plans});
      }
      continue;
    }
    if (!stops.length) continue;
    // Match the enquiry against the route in a window that still has capacity.
    // A nearby morning stop cannot justify an afternoon booking in a distant area.
    const candidates = [];
    for (const group of windows) {
      if (checkRoute) {
        const targets=localitiesForArea(area);
        for (const booked of group.stops) {
          for (const locality of targets.filter(target => sameOrAdjoiningLocality(target,booked))) {
            const same=locality.key===normalise(booked.suburb)+'/'+booked.postcode;
            const plans=plansForShift(stops,locality.point,base,group.window,durationMinutes,true,
              shiftFor(row.date,row.name)?.startHour,shiftFor(row.date,row.name)?.endHour).map(plan=>({...plan,targetAddress:[locality.suburb,'QLD',locality.postcode,'Australia'].join(' ')}));
            if (!plans.length) continue;
            candidates.push({
              date:row.date,name:row.name,window:group.window,
              bookedArea:[booked.suburb,booked.postcode].join(' '),nearby:!same,
              proximity:distanceKm(locality.point,booked.point),remaining,
              windowRemaining:Math.min(remaining,group.remaining),rank:rule?.rank,
              batteryOnly:!!rule?.batteryOnly,exact:same,routePlans:plans
            });
          }
        }
        const ordered=[...stops].sort((a,b)=>a.minute-b.minute);
        const last=ordered.at(-1);
        for (const locality of targets) {
          if (distanceKm(locality.point,base)>=distanceKm(last.point,base)) continue;
          const plans=plansForShift(stops,locality.point,base,group.window,durationMinutes,true,
            shiftFor(row.date,row.name)?.startHour,shiftFor(row.date,row.name)?.endHour)
            .filter(plan=>plan.insertPosition===ordered.length && plan.addedKm<=MAX_EXTRA_KM)
            .map(plan=>({...plan,requiresHomeCheck:true,targetAddress:[locality.suburb,'QLD',locality.postcode,'Australia'].join(' ')}));
          if (!plans.length) continue;
          candidates.push({
            date:row.date,name:row.name,window:group.window,
            bookedArea:[last.suburb,last.postcode].join(' '),nearby:false,routeHome:true,
            proximity:Math.min(...plans.map(plan=>plan.addedKm)),remaining,
            windowRemaining:Math.min(remaining,group.remaining),rank:rule?.rank,
            batteryOnly:!!rule?.batteryOnly,exact:false,routePlans:plans
          });
        }
        continue;
      }
      if (!group.stops.length) continue;
      const exact = group.stops.some(stop => stop.exact);
      if (!exact && !target) continue;
      const nearby = group.stops.map(stop => ({
        ...stop, proximity: exact ? Number(!stop.exact) : distanceKm(stop.point, target)
      })).sort((a, b) => a.proximity - b.proximity);
      const anchor = exact ? nearby.find(stop => stop.exact) : nearby[0];
      const furthest = group.stops[0];
      const targetHome = exact ? anchor.distance : distanceKm(target, base);
      const onWayHome = !exact && targetHome <= furthest.distance
        && distanceKm(furthest.point, target) + targetHome - furthest.distance <= MAX_EXTRA_KM;
      if (!exact && anchor.proximity > NEARBY_KM
          && !(onWayHome && anchor.proximity <= ON_ROUTE_KM)) continue;
      const plans = checkRoute ? plansForShift(stops, target, base, group.window, durationMinutes, exact, shiftFor(row.date, row.name)?.startHour, shiftFor(row.date, row.name)?.endHour) : [];
      if (checkRoute && !plans.length) continue;
      candidates.push({
        date: row.date, name: row.name, window: group.window,
        bookedArea: [anchor.suburb, anchor.postcode].join(' '), nearby: !exact,
        proximity: anchor.proximity, remaining, windowRemaining: Math.min(remaining, group.remaining),
        rank: rule?.rank, batteryOnly: !!rule?.batteryOnly, exact,
        ...(checkRoute ? { routePlans: plans } : {})
      });
    }
    candidates.sort((a, b) => Number(b.exact) - Number(a.exact) || a.proximity - b.proximity);
    if (candidates.length) options.push(...(checkRoute ? candidates : candidates.slice(0,1)));
  }

  // Priorities rank results; they must not hide the following available dates.
  const selected = options;
  selected.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity)
    || a.proximity - b.proximity || a.remaining - b.remaining
    || a.date.localeCompare(b.date));
  const groups = new Map();
  const matches = [];
  for (const option of selected) {
    const key=checkRoute ? option.date+'/'+option.name+'/'+option.window : option.date;
    const { date, name, window, bookedArea, nearby, batteryOnly, rank, remaining, windowRemaining, routePlans, routeHome, startingRoute } = option;
    // A postcode can cover several adjoining suburbs. Verify every alternative
    // before deciding this electrician/window has no suitable route.
    const plans = routePlans?.map(plan=>({...plan,matchDetails:{
      bookedArea,nearby,routeHome:!!routeHome,startingRoute:!!startingRoute
    }}));
    if (groups.has(key)) {
      if (checkRoute && plans) groups.get(key).routePlans.push(...plans);
      continue;
    }
    if (matches.length >= maxOptions) continue;
    const match = { date, name, window, bookedArea, nearby, batteryOnly,
      priority: rank != null, remaining, ...(routeHome ? {routeHome:true} : {}), ...(startingRoute ? {startingRoute:true} : {}), ...(windowRemaining != null ? { windowRemaining } : {}), ...(plans ? { routePlans:plans } : {}) };
    groups.set(key,match);
    matches.push(match);
  }
  return { matches, incomplete };
}
