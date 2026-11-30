import assert from 'node:assert/strict';
import { renderEmail } from '../supabase/functions/padel-notifications/email.ts';

const payload={date:'2026-12-01',time:'18:00',duration:90,club:'Any',group:'Crew'};
const full=renderEmail('full',payload);
assert.match(full.text,/18:00–19:30 \(Málaga time\)/);
assert.match(full.text,/total price for 90 minutes/);
assert.match(full.html,/href="https:\/\/app\.playtomic\.com\/availability"/);
for(const kind of ['reminder','court']){
  const email=renderEmail(kind,payload);
  assert.doesNotMatch(email.text,/Playtomic/);
  assert.doesNotMatch(email.html,/Playtomic/);
}
console.log('PASS: full-match email includes match time, price comparison and Playtomic link');
