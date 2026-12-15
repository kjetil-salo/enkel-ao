"""
Push til iPhone-appen via Apple Push Notification service.

KOPI fra ~/git/app-bro/server/apns.py. Endre der, og kjør app-bro/tools/sjekk-kopier.sh.

iPhone-appen har ikke Web Push. Skallet (app-bro/skall/push.js) melder i stedet
telefonen inn med endepunktet `apns:<enhetstoken>` gjennom web-appens vanlige
abonner-ruter. Serveren sender slike abonnement hit i stedet for til web-push.

Oppsett (.env): APNS_KEY_FILE (sti til .p8-nøkkelen fra developer.apple.com),
APNS_KEY_ID, APNS_TEAM_ID og APNS_TOPIC (appens bundle-ID). Mangler noe, sender
`send` ingenting og svarer `(False, False, 'APNs er ikke satt opp')`.

APNs krever HTTP/2: `httpx` med `h2`. Begge importeres først ved sending, og
`cryptography` først når JWT-en lages.
"""
import base64
import json
import os
import re
import threading
import time

PREFIKS = 'apns:'
VERTER = {'prod': 'https://api.push.apple.com', 'sandbox': 'https://api.sandbox.push.apple.com'}
_TOKEN = re.compile(r'^[0-9a-f]{64,200}$')

_laas = threading.Lock()
_jwt = {'verdi': None, 'laget': 0.0}


def er_apns(endepunkt):
    return isinstance(endepunkt, str) and endepunkt.startswith(PREFIKS)


def token_fra(endepunkt):
    """Enhetstokenet i `apns:<hex>`, eller None hvis det ikke er et gyldig token."""
    if not er_apns(endepunkt):
        return None
    token = endepunkt[len(PREFIKS):].lower()
    return token if _TOKEN.match(token) else None


def _b64url(data):
    return base64.urlsafe_b64encode(data).decode('ascii').rstrip('=')


def lag_jwt(privat_pem, nokkel_id, team_id, naa=None):
    """ES256-JWT for APNs: kid = nøkkel-ID, iss = team-ID."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

    hode = _b64url(json.dumps({'alg': 'ES256', 'kid': nokkel_id}, separators=(',', ':')).encode())
    krav = _b64url(json.dumps({'iss': team_id, 'iat': int(naa if naa is not None else time.time())},
                              separators=(',', ':')).encode())
    nokkel = serialization.load_pem_private_key(privat_pem, password=None)
    der = nokkel.sign(f'{hode}.{krav}'.encode(), ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der)
    return f'{hode}.{krav}.{_b64url(r.to_bytes(32, "big") + s.to_bytes(32, "big"))}'


def lag_payload(melding):
    """Det appen mottar. `url` ligger utenfor `aps` og leses av skallet ved trykk."""
    return {'aps': {'alert': {'title': melding.get('title', ''), 'body': melding.get('body', '')},
                    'sound': 'default'},
            'url': melding.get('url') or '/'}


def oppsett():
    sti = os.environ.get('APNS_KEY_FILE')
    verdier = (os.environ.get('APNS_KEY_ID'), os.environ.get('APNS_TEAM_ID'), os.environ.get('APNS_TOPIC'))
    if not sti or not all(verdier):
        return None
    try:
        with open(sti, 'rb') as f:
            return {'pem': f.read(), 'nokkel_id': verdier[0], 'team_id': verdier[1], 'topic': verdier[2]}
    except OSError:
        return None


def _gyldig_jwt(o):
    # Apple godtar en JWT i inntil en time og avviser for hyppig fornyelse.
    with _laas:
        if not _jwt['verdi'] or time.time() - _jwt['laget'] > 50 * 60:
            _jwt['verdi'] = lag_jwt(o['pem'], o['nokkel_id'], o['team_id'])
            _jwt['laget'] = time.time()
        return _jwt['verdi']


def send(endepunkt, melding, ttl=24 * 3600, tag=None):
    """
    Send ett varsel. Returnerer `(ok, ugyldig, grunn)`. `ugyldig` betyr at
    telefonen ikke lenger tar imot (appen slettet), og at abonnementet skal fjernes.
    Et token fra en utviklerbygd app (Xcode) gjelder bare i sandkassen, så avvist
    token i prod prøves der før det regnes som ugyldig.
    """
    o = oppsett()
    if not o:
        return False, False, 'APNs er ikke satt opp'
    token = token_fra(endepunkt)
    if not token:
        return False, True, 'BadDeviceToken'
    import httpx

    headers = {
        'authorization': f'bearer {_gyldig_jwt(o)}',
        'apns-topic': o['topic'],
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': str(int(time.time()) + ttl),
    }
    if tag:
        headers['apns-collapse-id'] = str(tag)[:64]
    data = json.dumps(lag_payload(melding), ensure_ascii=False).encode()
    with httpx.Client(http2=True, timeout=10) as klient:
        def post(vert):
            svar = klient.post(f'{vert}/3/device/{token}', headers=headers, content=data)
            try:
                grunn = svar.json().get('reason', '') if svar.content else ''
            except ValueError:
                grunn = ''
            return svar.status_code, grunn

        status, grunn = post(VERTER['prod'])
        if status == 400 and grunn == 'BadDeviceToken':
            status, grunn = post(VERTER['sandbox'])
    if status == 200:
        return True, False, ''
    return False, status == 410 or (status == 400 and grunn == 'BadDeviceToken'), f'{status} {grunn}'.strip()
