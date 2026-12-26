"""
Fasade for statistikk-lagring og -uthenting.

Skjuler for resten av appen om dataene ligger i SQLite (primær – Raspberry Pi)
eller Supabase (backup – Fly). Appkoden (server.py) skal kun kalle funksjonene
her og trenger ikke vite noe om hvilken backend som er i bruk.

Skriving: dobbeltskriving til begge backends. SQLite skrives alltid; Supabase
er en no-op hvis den ikke er konfigurert (tom SUPABASE_URL/KEY). Dermed har
Pi (SQLite) og Fly (Supabase) hver sitt komplette datasett.

Lesing: velger automatisk kilden med mest data («richest source wins»).
Dermed leser Pi fra SQLite (Supabase er ukonfigurert der) og Fly fra Supabase
(som har den eldre historikken fra da Fly var hovedplassen) – uten miljø-
spesifikk konfigurasjon.
"""
import logging

from src import sqlite_log, supabase_log

logger = logging.getLogger('fugleobs')

# Hendelsestyper i `exports`-tabellen. Den het opprinnelig bare «eksporter», men
# er i praksis en generell hendelseslogg — vi gjenbruker den i stedet for å lage
# enda en tabell for to tellere.
EKSPORT_KOPIER = 'copy_open'       # kopiert til utklippstavla, åpnet AOs importside
EKSPORT_DIREKTE = 'direct'         # sendt direkte til AO fra appen
BILDE_VED_SENDING = 'photo_send'   # bilde fulgte med selve sendingen
BILDE_ETTERPA = 'photo_later'      # bilde lagt på et allerede publisert funn

KJENTE_HENDELSER = (EKSPORT_KOPIER, EKSPORT_DIREKTE, BILDE_VED_SENDING, BILDE_ETTERPA)


def log_view(ip: str, user_agent: str, device_id: str = '') -> bool:
    """Logg en sidevisning til alle tilgjengelige backends.

    Returnerer True hvis primærbackend (SQLite) lyktes.
    """
    ok = False
    try:
        ok = sqlite_log.log_view(ip, user_agent, device_id=device_id)
    except Exception as e:
        logger.warning(f"[stats] SQLite-logging feilet: {e}")
    try:
        supabase_log.log_view_to_supabase(ip, user_agent, device_id=device_id)
    except Exception as e:
        logger.warning(f"[stats] Supabase-logging feilet: {e}")
    return ok


def log_export(export_type: str, device_id: str = '') -> bool:
    """Logg en eksport-hendelse til alle tilgjengelige backends."""
    ok = False
    try:
        ok = sqlite_log.log_export(export_type, device_id=device_id)
    except Exception as e:
        logger.warning(f"[stats] SQLite-eksportlogging feilet: {e}")
    try:
        supabase_log.log_export_to_supabase(export_type)
    except Exception as e:
        logger.warning(f"[stats] Supabase-eksportlogging feilet: {e}")
    return ok


def log_ai(bruker: str, funksjon: str, modell: str, inn: int, ut: int, ms: int = 0) -> bool:
    """Ett modellkall i AI-regnskapet. Bare SQLite: regnskapet hører til der AI-en kjører."""
    try:
        return sqlite_log.log_ai(bruker, funksjon, modell, inn, ut, ms)
    except Exception as e:
        logger.warning(f"[stats] AI-logging feilet: {e}")
        return False


def antall_ai_i_dag(funksjon: str) -> int:
    """Modellkall i dag. 0 når tallet ikke kan leses: tale skal ikke dø av en låst base."""
    try:
        return sqlite_log.antall_ai_i_dag(funksjon)
    except Exception as e:
        logger.warning(f"[stats] AI-bruken i dag kunne ikke leses: {e}")
        return 0


def get_ai_regnskap():
    """AI-regnskapet fra SQLite, eller None når det ikke kan leses."""
    try:
        return sqlite_log.get_ai_regnskap()
    except Exception as e:
        logger.warning(f"[stats] AI-regnskapet kunne ikke leses: {e}")
        return None


def get_stats():
    """Hent aggregert statistikk.

    Returnerer (stats_dict, kilde) der kilde er "SQLite" eller "Supabase",
    eller (None, None) hvis ingen backend har data. Velger kilden med flest
    sidevisninger, slik at hvert miljø leser fra sin rikeste backend.
    """
    sqlite_stats = None
    try:
        sqlite_stats = sqlite_log.get_stats()
    except Exception as e:
        logger.warning(f"[stats] SQLite-uthenting feilet: {e}")

    supa = None
    try:
        supa = supabase_log.get_stats_from_supabase()  # None hvis ukonfigurert
    except Exception as e:
        logger.warning(f"[stats] Supabase-uthenting feilet: {e}")

    sqlite_total = sqlite_stats.get("total", 0) if sqlite_stats else 0
    supa_total = supa.get("total", 0) if supa else 0

    # Velg backend med mest data
    if supa and supa_total > sqlite_total:
        return supa, "Supabase"
    if sqlite_stats is not None:
        return sqlite_stats, "SQLite"
    if supa:
        return supa, "Supabase"
    return None, None
