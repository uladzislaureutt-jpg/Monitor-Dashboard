import {createRemoteJWKSet, jwtVerify} from 'npm:jose@5.10.0'
import {bankContentAccess} from './bank_auth.js'
import {handle} from './handler.js'
const issuer='https://token.actions.githubusercontent.com'
const jwks=createRemoteJWKSet(new URL(issuer+'/.well-known/jwks'))
async function writer(jwt:string) {
  const {payload}=await jwtVerify(jwt,jwks,{issuer,audience:'bank-tiktok-caskauzffgfjxiwiexhf',algorithms:['RS256'],maxTokenAge:'5m',requiredClaims:['iat','exp']})
  return payload
}
Deno.serve(req=>handle(req,{writer,admin:bankContentAccess,send:fetch,base:Deno.env.get('SUPABASE_URL'),key:Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}))
