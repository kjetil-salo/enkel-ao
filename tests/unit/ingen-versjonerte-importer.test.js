import { it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PUBLIC = resolve(__dirname, '../../public');

it('ingen ?v= i public/', () => {
  // Samme modul importert med og uten ?v= blir to moduler med hver sin tilstand. Ni moduler
  // ble lastet dobbelt på forsiden før dette ble ryddet i v1.84.3. Ferske filer sikres av
  // Cache-Control i server.py og X-App-Skall i sw.js.
  const treff = readdirSync(PUBLIC, { recursive: true })
    .filter(f => /\.(html|js|css)$/.test(f))
    .filter(f => /\.(js|css)\?v=/.test(readFileSync(resolve(PUBLIC, f), 'utf8')));
  expect(treff).toEqual([]);
});
