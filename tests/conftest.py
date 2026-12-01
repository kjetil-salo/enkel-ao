"""Felles pytest-oppsett."""
import sys

import pytest


@pytest.fixture(autouse=True)
def _tom_fornyelsescache():
    """Tøm cachen over nylige token-fornyelser i api_handlers mellom testene.

    Cachen er nøklet på logintokenet, og flere tester bruker samme token-streng.
    Uten tømming ville en fornyelse fra én test blitt gjenbrukt i den neste.
    Rører ikke modulen hvis testen ikke har importert den.
    """
    _tom()
    yield
    _tom()


def _tom():
    modul = sys.modules.get('src.api_handlers')
    if modul is not None and hasattr(modul, '_fornyelser'):
        with modul._fornyelse_lock:
            modul._fornyelser.clear()
