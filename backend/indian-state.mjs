const STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat',
  'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh',
  'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab',
  'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh',
  'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh',
  'Lakshadweep', 'Puducherry',
];

const compact = (value) => String(value || '').toLowerCase().normalize('NFKD')
  .replace(/[^a-z]/g, '');
const names = new Map(STATES.map((name) => [compact(name), name]));
const aliases = {
  ap: 'Andhra Pradesh', andhra: 'Andhra Pradesh', apradesh: 'Andhra Pradesh', andhrap: 'Andhra Pradesh', andharprasha: 'Andhra Pradesh', anadharpradesh: 'Andhra Pradesh',
  ar: 'Arunachal Pradesh', arunachal: 'Arunachal Pradesh', assam: 'Assam', as: 'Assam', br: 'Bihar', cg: 'Chhattisgarh',
  chattisgarh: 'Chhattisgarh', chhatishgar: 'Chhattisgarh', chattishgard: 'Chhattisgarh', ct: 'Chhattisgarh',
  ga: 'Goa', gj: 'Gujarat', guj: 'Gujarat', gujrat: 'Gujarat', hr: 'Haryana',
  hp: 'Himachal Pradesh', himachal: 'Himachal Pradesh', jh: 'Jharkhand', ka: 'Karnataka', karnat: 'Karnataka', karantka: 'Karnataka', kl: 'Kerala', mp: 'Madhya Pradesh',
  mh: 'Maharashtra', maharastra: 'Maharashtra', maharashtr: 'Maharashtra', marashatra: 'Maharashtra', mn: 'Manipur', ml: 'Meghalaya', mz: 'Mizoram',
  nl: 'Nagaland', od: 'Odisha', or: 'Odisha', orissa: 'Odisha', oddisa: 'Odisha', pb: 'Punjab', rj: 'Rajasthan', sk: 'Sikkim',
  tn: 'Tamil Nadu', tamil: 'Tamil Nadu', tamilnadu: 'Tamil Nadu', ts: 'Telangana', tg: 'Telangana', telengana: 'Telangana', telanga: 'Telangana', talangana: 'Telangana', telanganatelangana: 'Telangana', telanganastate: 'Telangana', tr: 'Tripura', up: 'Uttar Pradesh', utreroradesh: 'Uttar Pradesh',
  uk: 'Uttarakhand', ua: 'Uttarakhand', uttaranchal: 'Uttarakhand', wb: 'West Bengal', westbengal: 'West Bengal', westbangla: 'West Bengal', wbbangal: 'West Bengal', an: 'Andaman and Nicobar Islands', andaman: 'Andaman and Nicobar Islands',
  ch: 'Chandigarh', nd: 'Dadra and Nagar Haveli and Daman and Diu', dn: 'Dadra and Nagar Haveli and Daman and Diu',
  dd: 'Dadra and Nagar Haveli and Daman and Diu', dadraandnagarhaveli: 'Dadra and Nagar Haveli and Daman and Diu',
  dl: 'Delhi', dli: 'Delhi', deli: 'Delhi', newdelhi: 'Delhi', delhincr: 'Delhi', nctdelhi: 'Delhi', jk: 'Jammu and Kashmir', jnk: 'Jammu and Kashmir', jammu: 'Jammu and Kashmir', kashmir: 'Jammu and Kashmir', jammukashmir: 'Jammu and Kashmir',
  la: 'Ladakh', ld: 'Lakshadweep', py: 'Puducherry', pondicherry: 'Puducherry',
  maharashtrabharat: 'Maharashtra', maharashtradistbhandaratasakoliatdharmapuri: 'Maharashtra',
  kotarajasthan: 'Rajasthan', raipurchhattisgarh: 'Chhattisgarh', noidaup: 'Uttar Pradesh',
  westbengalkolkata: 'West Bengal', tamilnaduindia: 'Tamil Nadu',
  utofdadranagarhaveli: 'Dadra and Nagar Haveli and Daman and Diu', biharmuz: 'Bihar',
};
const localNames = {
  'महाराष्ट्र': 'Maharashtra', 'राजस्थान': 'Rajasthan',
  'उत्तर प्रदेश': 'Uttar Pradesh', 'बिहार': 'Bihar', 'हरियाणा': 'Haryana',
  'తెలంగాణ': 'Telangana',
};

function withinDistance(a, b, maxDistance) {
  if (Math.abs(a.length - b.length) > maxDistance) return false;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) current[j] = Math.min(
      current[j - 1] + 1, previous[j] + 1,
      previous[j - 1] + Number(a[i - 1] !== b[j - 1]),
    );
    previous = current;
  }
  return previous[b.length] <= maxDistance;
}

export function normalizeIndianState(value) {
  const original = String(value || '').trim();
  if (localNames[original]) return localNames[original];
  const key = compact(original);
  if (!key) return original;
  if (names.has(key)) return names.get(key);
  if (aliases[key]) return aliases[key];
  const words = ` ${original.toLowerCase().replace(/[^a-z]+/g, ' ').trim()} `;
  const embedded = STATES.filter((name) => words.includes(` ${name.toLowerCase()} `));
  if (embedded.length === 1) return embedded[0];
  if (key.length < 5) return original;
  const matches = STATES.filter((name) => withinDistance(key, compact(name), key.length >= 8 ? 2 : 1));
  return matches.length === 1 ? matches[0] : original;
}
