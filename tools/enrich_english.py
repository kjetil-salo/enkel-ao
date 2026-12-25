#!/usr/bin/env python3
"""
Legg engelske artsnavn (`nameEng`) inn i public/data/norske_arter.json.

Kilde: IOC World Bird List, flerspråklig utgave (CC BY 3.0, krediteres i om.html):
https://www.worldbirdnames.org/new/ioc-lists/master-list-2/

    python3 tools/enrich_english.py "Multiling IOC 15.2.xlsx" --dry-run
    python3 tools/enrich_english.py "Multiling IOC 15.2.xlsx"

Et VERKTØY som kjøres ved behov, ikke et API. Må kjøres på nytt etter
tools/sync_species_groups.py, som bygger gruppe-radene fra bunnen av.
Engelsk navn er bare til visning og søk. AO får alltid det norske navnet.
Se docs/engelske-artsnavn.md.
"""

import argparse
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ARTSFIL = Path(__file__).resolve().parent.parent / 'public/data/norske_arter.json'
NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'

# Går foran IOC. Nøkkelen er AOs norske navn.
EGNE_NAVN = {
    # AO slår sammen kråke og svartkråke under Corvus corone, som IOC kaller
    # Carrion Crow. Fuglen folk ser i Norge, er Hooded Crow.
    'kråke': 'Hooded Crow',
    'svartkråke': 'Carrion Crow',
    'jomfrutrane': 'Demoiselle Crane',
    'svartgumptrupial': 'Black-vented Oriole',
    'bydue': 'Feral Pigeon',
    'moskusand': 'Domestic Muscovy Duck',
    'latterdue': 'Barbary Dove',
    'brunsisik': 'Lesser Redpoll',
    'konge-/høvdingterne': 'Royal/West African Crested Tern',
    'poseidon-/portugiserlire': "Scopoli's/Cory's Shearwater",
    'madeira-/kappverde-/desertaspetrell': "Zino's/Fea's/Desertas Petrel",
    'hage-/lundbrillefugl': "Warbling/Indian White-eye",
    # Underarter med eget navn
    'svartbuket ringgås': 'Black Brant',
    'mørkbuket ringgås': 'Dark-bellied Brent Goose',
    'lysbuket ringgås': 'Pale-bellied Brent Goose',
    'grønlandsk tundragås': 'Greenland White-fronted Goose',
    'amerikakrikkand': 'Green-winged Teal',
    'svalbardrype': 'Svalbard Rock Ptarmigan',
    'smølalirype': 'Smøla Willow Ptarmigan',
    'kanada-/sibirlo': 'American/Pacific Golden Plover',
    'rødbryst-/steppelo': 'Caspian/Oriental Plover',
    'tibet-/kamtsjatka-/ørkenlo': 'Tibetan/Siberian/Greater Sand Plover',
    'islandsk svarthalespove': 'Icelandic Black-tailed Godwit',
    'lang-/kortnebbekkasinsnipe': 'Long-billed/Short-billed Dowitcher',
    'islandsk rødstilk': 'Icelandic Common Redshank',
    'sørlig myrsnipe': 'Southern Dunlin',
    'svalbardteist': "Mandt's Black Guillemot",
    'eskimomåke': "Thayer's Gull",
    'gulnese-/svartbrynalbatross': 'Yellow-nosed/Black-browed Albatross',
    'balearlire': 'Balearic Shearwater',
    'mellomskarv': 'Continental Great Cormorant',
    'mørkbrystet tårnugle': 'Dark-breasted Barn Owl',
    'stor-/småskrikørn': 'Greater/Lesser Spotted Eagle',
    'steppevarsler': 'Steppe Grey Shrike',
    'isabella-/rødhalevarsler': 'Isabelline/Red-tailed Shrike',
    'sibirnøttekråke': 'Slender-billed Nutcracker',
    'salt-/flekk-/turkestandverglerke': 'Asian/Mediterranean/Turkestan Short-toed Lark',
    'rama-/bleksanger': "Sykes's/Eastern Olivaceous Warbler",
    'bro-/tempelsvale': 'European/Eastern Red-rumped Swallow',
    'eike-/furusanger': "Western/Eastern Bonelli's Warbler",
    'sibirgransanger': 'Siberian Chiffchaff',
    'sibirmøller': 'Siberian Lesser Whitethroat',
    'rødbryst-/rødsmekkesanger': 'Western/Eastern Subalpine Warbler',
    'rosen-/rødbryst-/rødsmekkesanger': "Moltoni's/Western/Eastern Subalpine Warbler",
    'brunkinn-/gråkinnskogtrost': "Swainson's/Grey-cheeked Thrush",
    'sørlig blåstrupe': 'White-spotted Bluethroat',
    'taigasvartstrupe': 'Amur Stonechat',
    'puner-/tyrkersteinskvett': 'Western/Eastern Black-eared Wheatear',
    'grønlandsk steinskvett': 'Greenland Wheatear',
    'engelsk gulerle': 'British Yellow Wagtail',
    'sørlig gulerle': 'Blue-headed Wagtail',
    'svarthodet gulerle': 'Black-headed Wagtail',
    'såerle': 'Grey-headed Wagtail',
    'svartryggerle': 'Pied Wagtail',
    'maskeerle': 'Masked Wagtail',
    'amur-/kanadapiplerke': 'Siberian/American Pipit',
    'polarsisik': 'Arctic Redpoll',
    'grønlandsk polarsisik': "Hornemann's Arctic Redpoll",
    'svarthode-/brunhodespurv': 'Black-headed/Red-headed Bunting',
    'chile-/rosen-/rødflamingo': 'Chilean/Greater/American Flamingo',
    'gråhodesultanhøne': 'Grey-headed Swamphen',
    # Familier og ordener
    'andefamilien': 'Ducks, geese and swans (family)',
    'andefugler': 'Waterfowl (order)',
    'duefamilien': 'Pigeons and doves (family)',
    'duefugler': 'Pigeons and doves (order)',
    'dykkerfamilien': 'Grebes (family)',
    'falkefamilien': 'Falcons (family)',
    'falkefugler': 'Falcons (order)',
    'finkefamilien': 'Finches (family)',
    'haukefamilien': 'Hawks, eagles and kites (family)',
    'haukefugler': 'Hawks, eagles and kites (order)',
    'hegrefamilien': 'Herons (family)',
    'lerkefamilien': 'Larks (family)',
    'lomfamilien': 'Loons (family)',
    'lomfugler': 'Loons (order)',
    'meisefamilien': 'Tits (family)',
    'måkefamilien': 'Gulls and terns (family)',
    'pelikan- og hegrefugler': 'Pelicans and herons (order)',
    'sangerfamilien': 'Sylviid warblers (family)',
    'snipefamilien': 'Sandpipers and snipes (family)',
    'spurvefamilien': 'Sparrows (family)',
    'spurvefugler': 'Passerines (order)',
    'svalefamilien': 'Swallows and martins (family)',
    'trostefamilien': 'Thrushes (family)',
    'uglefamilien': 'Owls (family)',
    'vade-, måke- og alkefugler': 'Waders, gulls and auks (order)',
    # Ubestemte der AO bare oppgir slekt («… sp.» er vanlig skrivemåte på engelsk)
    'ub. Anser-gås': 'Grey goose sp.',
    'ub. Branta-gås': 'Black goose sp.',
    'ub. bekkasin': 'Snipe sp.',
    'ub. bekkasinsnipe': 'Dowitcher sp.',
    'ub. bieter': 'Bee-eater sp.',
    'ub. bok-/bjørkefink': 'Chaffinch/Brambling',
    'ub. brakksvale': 'Pratincole sp.',
    'ub. brude-/mandarinand': 'Wood/Mandarin Duck',
    'ub. dykker': 'Grebe sp.',
    'ub. erle': 'Wagtail sp.',
    'ub. falk': 'Falcon sp.',
    'ub. fiskand': 'Merganser sp.',
    'ub. flamingo': 'Flamingo sp.',
    'ub. fregattfugl': 'Frigatebird sp.',
    'ub. fuglekonge': 'Goldcrest/Firecrest',
    'ub. glente/svartglente': 'Red/Black Kite',
    'ub. grønn-/gråspett': 'Green/Grey-headed Woodpecker',
    'ub. hauk': 'Hawk sp.',
    'ub. havterne': 'Sterna tern sp.',
    'ub. havørn': 'Sea eagle sp.',
    'ub. horn-/jordugle': 'Long-eared/Short-eared Owl',
    'ub. hvit hegre': 'White egret sp.',
    'ub. jernspurv': 'Accentor sp.',
    'ub. kjerrhauk': 'Harrier sp.',
    'ub. korsnebb': 'Crossbill sp.',
    'ub. kvinand': 'Goldeneye sp.',
    'ub. lire': 'Shearwater sp.',
    'ub. nattergal': 'Nightingale sp.',
    'ub. nattravn': 'Nightjar sp.',
    'ub. pelikan': 'Pelican sp.',
    'ub. piplerke': 'Pipit sp.',
    'ub. polarlomvi/lomvi': 'Common/Thick-billed Murre',
    'ub. rype': 'Ptarmigan sp.',
    'ub. rødstjert': 'Redstart sp.',
    'ub. sidensvans': 'Waxwing sp.',
    'ub. skarv': 'Cormorant sp.',
    'ub. skogtrost': 'Catharus thrush sp.',
    'ub. små-/storspove': 'Whimbrel/Curlew',
    'ub. steinskvett': 'Wheatear sp.',
    'ub. storfalk': 'Large falcon sp.',
    'ub. stork': 'Stork sp.',
    'ub. strand-/flekksnipe': 'Common/Spotted Sandpiper',
    'ub. svane': 'Swan sp.',
    'ub. svarthale-/lappspove': 'Black-tailed/Bar-tailed Godwit',
    'ub. svømmesnipe': 'Phalarope sp.',
    'ub. tartar-/mongolpiplerke': "Richard's/Blyth's Pipit",
    'ub. trekryper': 'Treecreeper sp.',
    'ub. vipe': 'Lapwing sp.',
    'ub. våk': 'Buzzard sp.',
}


# Britiske navn som er i vanlig bruk, men som ikke er IOCs. Vises ikke, men gir
# treff i søket (`nameEngAlt`). Nøkkelen er latinsk navn.
BRITISKE_NAVN = {
    'Gavia stellata': 'Red-throated Diver',
    'Gavia arctica': 'Black-throated Diver',
    'Gavia pacifica': 'Pacific Diver',
    'Gavia immer': 'Great Northern Diver',
    'Gavia adamsii': 'White-billed Diver',
    'Uria aalge': 'Common Guillemot',
    'Uria lomvia': "Brünnich's Guillemot",
    'Stercorarius pomarinus': 'Pomarine Skua',
    'Stercorarius parasiticus': 'Arctic Skua',
    'Stercorarius longicaudus': 'Long-tailed Skua',
    'Podiceps auritus': 'Slavonian Grebe',
    'Eremophila alpestris': 'Shore Lark',
    'Riparia riparia': 'Sand Martin',
    'Calcarius lapponicus': 'Lapland Bunting',
    'Buteo lagopus': 'Rough-legged Buzzard',
    'Mergus merganser': 'Goosander',
    'Loxia curvirostra': 'Common Crossbill',
    'Lagopus lagopus': 'Willow Grouse',
    'Phalaropus fulicarius': 'Grey Phalarope',
    'Pluvialis squatarola': 'Grey Plover',
    'Aegolius funereus': "Tengmalm's Owl",
    'Corvus corone': 'Carrion Crow',
}


def les_ioc(xlsx: Path) -> dict:
    """{latinsk navn med små bokstaver: engelsk navn} fra første ark."""
    with zipfile.ZipFile(xlsx) as z:
        delt = [''.join(t.text or '' for t in si.iter(NS + 't'))
                for si in ET.fromstring(z.read('xl/sharedStrings.xml')).iter(NS + 'si')]
        ark = ET.fromstring(z.read('xl/worksheets/sheet1.xml'))
    rader = []
    for row in ark.iter(NS + 'row'):
        rad = {}
        for c in row.iter(NS + 'c'):
            v = c.find(NS + 'v')
            if v is not None:
                rad[re.match('[A-Z]+', c.get('r')).group()] = (
                    delt[int(v.text)] if c.get('t') == 's' else v.text).strip()
        rader.append(rad)
    topp = {navn: kol for kol, navn in rader[0].items()}
    latin = next(kol for navn, kol in topp.items() if navn.startswith('IOC_'))
    engelsk = topp['English']
    return {r[latin].lower(): r[engelsk] for r in rader[1:] if r.get(latin) and r.get(engelsk)}


def slaa_sammen(navn: list) -> str:
    """['Siberian Sand Plover', 'Greater Sand Plover'] -> 'Siberian/Greater Sand Plover'."""
    ord_ = [n.split() for n in navn]
    felles = []
    while all(len(o) > 1 for o in ord_) and len({o[-1] for o in ord_}) == 1:
        felles.insert(0, ord_[0][-1])
        ord_ = [o[:-1] for o in ord_]
    return ' '.join(['/'.join(' '.join(o) for o in ord_), *felles])


def navn_for_flere(latin: str, ioc: dict, epitet: dict):
    """«Larus argentatus/fuscus» og «Uria aalge/Alca torda» -> samlet engelsk navn."""
    if '/' not in latin:
        return None
    slekt, funnet = '', []
    for del_ in latin.split('/'):
        ord_ = del_.split()
        if len(ord_) == 2:
            slekt = ord_[0]
        navn = ioc.get(f'{slekt} {ord_[-1]}'.lower()) or epitet.get(ord_[-1].lower())
        if not navn:
            return None
        funnet.append(navn)
    return slaa_sammen(funnet)


def berik(arter: list, ioc: dict) -> list:
    """Setter nameEng på alle rader. Returnerer navnene som mangler treff."""
    mangler = []
    epitet = {}
    for art in arter:
        latin = (art.get('latinName') or art['latin']).lower()
        if not art.get('erGruppe') and latin in ioc:
            epitet[latin.split()[-1]] = ioc[latin]
    for art in arter:
        latin = art.get('latinName') or art['latin']
        art['nameEng'] = (EGNE_NAVN.get(art['norwegian']) or ioc.get(latin.lower())
                          or navn_for_flere(latin, ioc, epitet))
        if not art['nameEng']:
            mangler.append(art['norwegian'])
            del art['nameEng']
            continue
        alt = BRITISKE_NAVN.get(latin)
        if alt and alt != art['nameEng']:
            art['nameEngAlt'] = alt
        for sub in art.get('subspecies') or []:
            sub['nameEng'] = (EGNE_NAVN.get(sub['norwegian'])
                              or f"{art['nameEng']}, subspecies {sub['latinName'].split()[-1]}")
    return mangler


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('xlsx', type=Path, help='IOCs flerspråklige liste')
    ap.add_argument('--dry-run', action='store_true', help='ikke skriv fila')
    args = ap.parse_args()

    raatekst = ARTSFIL.read_text(encoding='utf-8')
    arter = json.loads(raatekst)
    mangler = berik(arter, les_ioc(args.xlsx))
    print(f'{len(arter) - len(mangler)} av {len(arter)} rader har engelsk navn')
    if mangler:
        print('Uten treff:', ', '.join(mangler), file=sys.stderr)
    for art in arter:
        if art.get('erGruppe'):
            print(f"  {art['norwegian']}  ->  {art.get('nameEng')}")
    if not args.dry_run:
        ARTSFIL.write_text(json.dumps(arter, ensure_ascii=False, indent=2)
                           + ('\n' if raatekst.endswith('\n') else ''), encoding='utf-8')
    return 1 if mangler else 0


if __name__ == '__main__':
    raise SystemExit(main())
