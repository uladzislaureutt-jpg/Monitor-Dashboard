import {control} from './control.js'
import {bankAdmin} from './bank_auth.js'
// Boolean only in project-private logs; never log or expose a credential.
// A cold-start audit can confirm whether the dedicated secret was supplied.
console.info('bank-social credential configured='+Boolean(Deno.env.get('BANK_SOCIAL_GITHUB_TOKEN')))
Deno.serve(req=>control(req,(name:string)=>Deno.env.get(name),fetch,bankAdmin))
