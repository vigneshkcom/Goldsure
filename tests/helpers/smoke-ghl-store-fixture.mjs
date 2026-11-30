// In-memory implementation of the service-only sync RPC contract for HTTP tests.
export function smokeGhlStoreFixture() {
  const states = new Map(), links = new Map();
  const json = body => new Response(JSON.stringify(body));
  return {
    states, links,
    handles: url => /\/rest\/v1\/(smoke_ghl_quote_links|rpc\/(claim|save)_smoke_ghl_sync)/.test(String(url)),
    async fetch(url, init = {}) {
      const u = new URL(url);
      if (u.pathname.endsWith('/smoke_ghl_quote_links')) {
        const token = u.searchParams.get('quote_token').slice(3);
        return json(links.has(token) ? [links.get(token)] : []);
      }
      const b = JSON.parse(init.body);
      if (u.pathname.endsWith('/claim_smoke_ghl_sync')) {
        const link = links.get(b.p_quote_token) || {location_id:b.p_location_id,pipeline_id:b.p_pipeline_id,contact_id:b.p_contact_id};
        links.set(b.p_quote_token,link);
        const key = [link.location_id,link.pipeline_id,link.contact_id].join('|');
        const state = states.get(key) || {...link,opportunity_id:null,creation_started_at:null,highest_level:0};
        states.set(key,state);
        if (state.lease_owner && state.lease_owner !== b.p_owner) return json({claimed:false});
        state.lease_owner=b.p_owner;
        return json({claimed:true,state:structuredClone(state)});
      }
      const key = [b.p_location_id,b.p_pipeline_id,b.p_contact_id].join('|'), state=states.get(key);
      if (state?.lease_owner!==b.p_owner) return json(false);
      const level=Math.max(state.highest_level,b.p_patch.highest_level||0);
      Object.assign(state,b.p_patch,{highest_level:level});
      if(b.p_release)state.lease_owner=null;
      return json(true);
    },
  };
}
