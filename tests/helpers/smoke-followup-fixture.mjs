export function followupFixture() {
  const state = {rows: new Map(), failEnqueue: false};
  state.handles = url => new URL(url).pathname.endsWith('/smoke_payment_followups');
  state.fetch = async (url, init = {}) => {
    const p = new URL(url).searchParams;
    const json = (body, status = 200) => new Response(JSON.stringify(body), {status});
    const body = init.body ? JSON.parse(init.body) : {};
    if (init.method === 'POST') {
      if (state.failEnqueue) return json({}, 503);
      if (!state.rows.has(body.quote_token)) state.rows.set(body.quote_token, {
        attempts: 0, next_attempt_at: new Date(0).toISOString(), completed_at: null,
        lock_token: null, locked_until: null, ...body,
      });
      return json([]);
    }
    let rows = [...state.rows.values()];
    if (p.has('quote_token')) rows = rows.filter(r => 'eq.' + r.quote_token === p.get('quote_token'));
    if (p.has('lock_token')) rows = rows.filter(r => 'eq.' + r.lock_token === p.get('lock_token'));
    if (p.has('completed_at')) rows = rows.filter(r => !r.completed_at);
    if (p.has('next_attempt_at')) rows = rows.filter(r => Date.parse(r.next_attempt_at) <= Date.parse(p.get('next_attempt_at').slice(4)));
    if (p.has('or')) rows = rows.filter(r => !r.locked_until || Date.parse(r.locked_until) < Date.now());
    rows.sort((a, b) => Date.parse(a.next_attempt_at) - Date.parse(b.next_attempt_at));
    if (p.has('limit')) rows = rows.slice(0, Number(p.get('limit')));
    if (init.method === 'PATCH') rows.forEach(r => Object.assign(r, body));
    return json(rows);
  };
  return state;
}
