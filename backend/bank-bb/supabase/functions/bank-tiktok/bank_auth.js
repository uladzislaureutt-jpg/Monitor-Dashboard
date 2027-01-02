// One bounded cache per warm Edge worker. Never use a decoded claim as proof.
const room = 'https://kcmmnngcjfmyjzzczvko.supabase.co'
const cache = new Map()
const pending = new Map()
const limit = 128

async function verify(auth, key, send) {
  try {
    const opts = {headers:{Authorization:auth, apikey:key}, redirect:'error'}
    const user = await send(room+'/auth/v1/user', opts)
    if (!user.ok) return null
    const uid = (await user.json()).id
    if (typeof uid !== 'string' || !/^[a-f0-9-]{36}$/i.test(uid)) return null
    const r = await send(room+'/rest/v1/monitor_profiles?select=id,status,is_admin,password_change_required&id=eq.'+uid, opts)
    if (!r.ok) return null
    const [p] = await r.json()
    return p?.id===uid && p.is_admin===true && p.status==='active' &&
      p.password_change_required===false ? {uid} : null
  } catch { return null }
}

function expiry(auth) {
  try {
    const parts = auth.slice(7).split('.')
    if (parts.length !== 3) return 0
    const {exp} = JSON.parse(atob(parts[1].replace(/-/g,'+').replace(/_/g,'/')))
    return Number.isSafeInteger(exp) && exp > 0 ? exp*1000 : 0
  } catch { return 0 }
}

export async function bankAdmin(req, send, readOnly=false) {
  const auth = req.headers.get('authorization') || ''
  const key = req.headers.get('x-monitor-key')
  if (!key || !/^Bearer [\w.-]+$/.test(auth)) return null
  if (/^(1|true|yes|on)$/i.test(globalThis.Deno?.env.get('BANK_AUTH_CACHE_DISABLED') || '')) {
    cache.clear()
    pending.clear()
    return verify(auth,key,send)
  }
  const exp = expiry(auth)
  if (!exp) return verify(auth,key,send)
  const input = new TextEncoder().encode(JSON.stringify([auth,key]))
  const id = String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256',input)))
  const now = Date.now()
  if (!readOnly || exp <= now) {
    cache.delete(id)
    pending.delete(id)
    if (exp <= now) return null
    const result = await verify(auth,key,send)
    if (!result) { cache.delete(id); pending.delete(id) }
    return exp > Date.now() ? result : null
  }
  const hit = cache.get(id)
  if (hit && now < hit.until && now >= hit.start) return {uid:hit.uid}
  cache.delete(id)
  if (pending.has(id)) return pending.get(id)
  if (pending.size >= limit) return null
  const until = Math.min(exp, now + 120000)
  const task = verify(auth,key,send).then(user => {
    if (pending.get(id) !== task || !user || Date.now() >= until) return null
    if (cache.size >= limit) cache.delete(cache.keys().next().value)
    cache.set(id,{uid:user.uid, start:now, until})
    return user
  }).finally(() => { if (pending.get(id) === task) pending.delete(id) })
  pending.set(id,task)
  return task
}

// Content permission is deliberately checked fresh for every request. The
// existing bankAdmin function is retained unchanged for administrative tools.
// A successful identity check alone is not a bank content grant.
export async function bankContentAccess(req, send) {
  const auth = req.headers.get('authorization') || ''
  const key = req.headers.get('x-monitor-key')
  if (!key || !/^Bearer [\w.-]+$/.test(auth)) return null
  try {
    const opts = {headers:{Authorization:auth, apikey:key}, redirect:'error', cache:'no-store'}
    const user = await send(room+'/auth/v1/user', opts)
    if (!user.ok) return null
    const uid = (await user.json()).id
    if (typeof uid !== 'string' || !/^[a-f0-9-]{36}$/i.test(uid)) return null
    const r = await send(room+'/rest/v1/rpc/monitor_bank_content_access', {
      ...opts, method:'POST', headers:{...opts.headers,'Content-Type':'application/json'}, body:'{}'
    })
    if (!r.ok) return null
    const p = await r.json()
    return p?.uid===uid && (p.role==='admin'||p.role==='operator') ? {uid, role:p.role} : null
  } catch { return null }
}
