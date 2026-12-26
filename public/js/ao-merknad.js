/**
 * AOs forekomstvurdering kommer alltid på norsk. I engelsk modus oversettes de
 * faste setningene vi kjenner (målt mot AO 24.12.2026). Alt annet står uendret,
 * så en ny formulering hos AO vises på norsk framfor å bli borte.
 */
import { getLanguage } from './i18n.js?v=v1.83.0';

const KATEGORIER = {
  'ekstremt sjelden': 'Extremely rare',
  'meget sjelden': 'Very rare',
  'sjelden/lokalt forekommende': 'Rare/local',
  'sjelden': 'Rare',
  'sparsom(t)': 'Scarce',
  'uregelmessig': 'Irregular',
  'ikke funnet': 'Not recorded',
};

const MAANEDER = {
  jan: 'Jan', feb: 'Feb', mar: 'Mar', apr: 'Apr', mai: 'May', jun: 'Jun',
  jul: 'Jul', aug: 'Aug', sep: 'Sep', okt: 'Oct', nov: 'Nov', des: 'Dec',
};
const NUMMER = Object.values(MAANEDER);

/** «15. okt», «15. oktober» og «1.12» -> «15 Oct», «1 Dec». */
function dato(tekst) {
  const [, dag, mnd] = tekst.match(/^0?(\d{1,2})\.\s*(\S+)$/) || [];
  const navn = NUMMER[Number(mnd) - 1] || MAANEDER[String(mnd).slice(0, 3).toLowerCase()];
  return navn ? `${dag} ${navn}` : tekst;
}

const D = '(\\d{1,2}\\.\\s*(?:\\d{1,2}|[a-zæøå]+))';

export function aoMerknad(tekst, sprak = getLanguage()) {
  if (!tekst || sprak !== 'en') return tekst || '';
  return tekst
    .replace(/Forekomst: ([^\d\n]+?)( \([\d-]+\))? i (?=[A-ZÆØÅ])/g, (hele, kategori, antall) => {
      const engelsk = KATEGORIER[kategori.toLowerCase()];
      return engelsk ? `Status: ${engelsk}${antall || ''} in ` : hele;
    })
    // AO 3 skriver det samme som en setning
    .replace(/Arten er ([^\d\n]+?)( \([\d-]+\))? i (?=[A-ZÆØÅ])/g, (hele, kategori, antall) => {
      const engelsk = KATEGORIER[kategori.toLowerCase()];
      return engelsk ? `Status: ${engelsk}${antall || ''} in ` : hele;
    })
    .replace(new RegExp(` mellom ${D} - ${D}`, 'gi'), (_, a, b) => ` between ${dato(a)} and ${dato(b)}`)
    .replace(/Observasjonen er (veldig )?interessant/g, (_, veldig) => `This is ${veldig ? 'a very' : 'an'} interesting record`)
    .replace(new RegExp(`Funn (i|utenfor) perioden ${D} til ${D} (?:må|skal) beskrives for godkjenning( av LRSK)?`, 'gi'),
      (_, hvor, a, b, lrsk) => `Records ${hvor.toLowerCase() === 'i' ? 'from' : 'outside'} ${dato(a)} to ${dato(b)} need a description for approval${lrsk ? ' by the regional rarities committee (LRSK)' : ''}`);
}
