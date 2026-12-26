"""
SQLite-logging for fugleobservasjoner — erstatning for Supabase.
Databasefil: DB_PATH (env), default /data/stats.db
"""
import logging
import os
import sqlite3
import threading
from src.utils import parse_user_agent

logger = logging.getLogger('fugleobs')

DB_PATH = os.environ.get('DB_PATH', '/data/stats.db')
_lock = threading.Lock()

# Radene som teller som enheter på /stats. Filtreres ved lesing, så historikken blir
# riktig uten å slette noe. Utenfor holdes:
# - roboter. «bot/» og ikke «bot», som også treffer telefonmerket Cubot
# - iPhone-appens rader fra før den sendte egen ID. Den fikk da en ny UUID (36 tegn)
#   ved hver start, så hver ID har nøyaktig én visning. ID-en fra appen har 32 tegn
_IKKE_ROBOT = " AND ".join(
    f"COALESCE(user_agent, '') NOT LIKE '{m}'"
    for m in ('%compatible;%', '%bot/%', '%headless%', '%externalhit%', '%crawler%'))
_ENGANGS_ID = ("(browser = 'Mobile Safari UI/WKWebView' AND length(device_id) = 36 AND device_id IN "
               "(SELECT device_id FROM stats GROUP BY device_id HAVING COUNT(*) = 1))")
_EKTE_ENHET = f"device_id != '' AND {_IKKE_ROBOT} AND NOT {_ENGANGS_ID}"


def _connect():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with _connect() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS stats (
                id        INTEGER PRIMARY KEY AUTOINCREMENT,
                ip        TEXT,
                device_id TEXT,
                device_type TEXT,
                os        TEXT,
                browser   TEXT,
                user_agent TEXT,
                ts        DATETIME DEFAULT (datetime('now'))
            )
        """)
        conn.execute("CREATE INDEX IF NOT EXISTS idx_ip ON stats(ip)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_device ON stats(device_id)")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS exports (
                id    INTEGER PRIMARY KEY AUTOINCREMENT,
                type  TEXT,
                ts    DATETIME DEFAULT (datetime('now'))
            )
        """)
        # device_id kom til senere (v1.84.4). Eldre rader har tom ID.
        if 'device_id' not in [r['name'] for r in conn.execute("PRAGMA table_info(exports)")]:
            conn.execute("ALTER TABLE exports ADD COLUMN device_id TEXT DEFAULT ''")
        # AI-regnskapet: ett modellkall per rad, med AO-brukernavnet i klartekst.
        # Tokens som leverandøren rapporterer dem, og svartiden i ms.
        conn.execute("""
            CREATE TABLE IF NOT EXISTS ai_bruk (
                id       INTEGER PRIMARY KEY AUTOINCREMENT,
                bruker   TEXT NOT NULL,
                funksjon TEXT NOT NULL,
                modell   TEXT NOT NULL,
                inn      INTEGER NOT NULL,
                ut       INTEGER NOT NULL,
                ms       INTEGER NOT NULL DEFAULT 0,
                ts       DATETIME DEFAULT (datetime('now'))
            )
        """)
        conn.execute("CREATE INDEX IF NOT EXISTS idx_ai_bruk_ts ON ai_bruk(ts)")
        conn.commit()


def log_view(ip: str, user_agent: str, device_id: str = '') -> bool:
    try:
        ua_info = parse_user_agent(user_agent)
        with _lock:
            with _connect() as conn:
                conn.execute(
                    "INSERT INTO stats (ip, device_id, device_type, os, browser, user_agent) VALUES (?,?,?,?,?,?)",
                    (ip, device_id, ua_info["device_type"], ua_info["os"], ua_info["browser"], user_agent)
                )
                conn.commit()
        return True
    except Exception as e:
        logger.warning(f"[SQLite] Feil ved logging: {e}")
        return False


def log_export(export_type: str, device_id: str = '') -> bool:
    """Logg en eksport-hendelse ('copy_open' eller 'direct')."""
    try:
        with _lock:
            with _connect() as conn:
                conn.execute("INSERT INTO exports (type, device_id) VALUES (?, ?)", (export_type, device_id))
                conn.commit()
        return True
    except Exception as e:
        logger.warning(f"[SQLite] Feil ved logging av eksport: {e}")
        return False


def log_ai(bruker: str, funksjon: str, modell: str, inn: int, ut: int, ms: int = 0) -> bool:
    """Ett modellkall i AI-regnskapet. Tom bruker føres som «ukjent»."""
    try:
        with _lock:
            with _connect() as conn:
                conn.execute(
                    "INSERT INTO ai_bruk (bruker, funksjon, modell, inn, ut, ms) VALUES (?,?,?,?,?,?)",
                    ((bruker or '').strip().lower()[:80] or 'ukjent', funksjon, modell, int(inn), int(ut), int(ms)))
                conn.commit()
        return True
    except Exception as e:
        logger.warning(f"[SQLite] Feil ved logging av AI-bruk: {e}")
        return False


def antall_ai_i_dag(funksjon: str) -> int:
    """Modellkall for funksjonen siden midnatt UTC."""
    with _connect() as conn:
        return conn.execute("SELECT COUNT(*) FROM ai_bruk WHERE funksjon = ? AND ts >= date('now')",
                            (funksjon,)).fetchone()[0]


def get_ai_regnskap() -> dict:
    """Tokens (inn + ut) og kall per bruker i dag, siste 30 dager og totalt, med fordeling
    på funksjon siste 30 dager, og svartid per funksjon og modell siste 30 dager.
    Tidene er UTC, som resten av tabellene her."""
    with _connect() as conn:
        rader = conn.execute("""
            SELECT bruker, funksjon,
                   SUM(date(ts) = date('now')), SUM(CASE WHEN date(ts) = date('now') THEN inn + ut ELSE 0 END),
                   SUM(ts >= datetime('now', '-30 days')),
                   SUM(CASE WHEN ts >= datetime('now', '-30 days') THEN inn + ut ELSE 0 END),
                   COUNT(*), SUM(inn + ut)
            FROM ai_bruk GROUP BY bruker, funksjon
        """).fetchall()
        tider = conn.execute("""
            SELECT funksjon, modell, ms FROM ai_bruk
            WHERE ts >= datetime('now', '-30 days') AND ms > 0 ORDER BY funksjon, modell, ms
        """).fetchall()
    brukere: dict[str, dict] = {}
    for bruker, funksjon, kall_dag, tok_dag, kall_30, tok_30, kall, tok in rader:
        b = brukere.setdefault(bruker, {'bruker': bruker, 'kall_i_dag': 0, 'tokens_i_dag': 0, 'kall_30d': 0,
                                        'tokens_30d': 0, 'kall': 0, 'tokens': 0, 'funksjoner': {}})
        for k, v in (('kall_i_dag', kall_dag), ('tokens_i_dag', tok_dag), ('kall_30d', kall_30),
                     ('tokens_30d', tok_30), ('kall', kall), ('tokens', tok)):
            b[k] += v or 0
        if kall_30:
            b['funksjoner'][funksjon] = kall_30
    grupper: dict[tuple, list[int]] = {}
    for funksjon, modell, ms in tider:
        grupper.setdefault((funksjon, modell), []).append(ms)
    return {
        'brukere': sorted(brukere.values(), key=lambda b: (-b['tokens_30d'], -b['tokens'])),
        'svartid': [(f, m, len(v), v[len(v) // 2], v[min(len(v) - 1, int(len(v) * 0.9))])
                    for (f, m), v in grupper.items()],
    }


def get_stats() -> dict:
    """Returnerer statistikk for /stats-siden."""
    try:
        with _connect() as conn:
            total = conn.execute("SELECT COUNT(*) FROM stats").fetchone()[0]
            total_unique_ips = conn.execute("SELECT COUNT(DISTINCT ip) FROM stats").fetchone()[0]
            total_unique_devices = conn.execute(f"SELECT COUNT(DISTINCT device_id) FROM stats WHERE {_EKTE_ENHET}").fetchone()[0]
            devices_30d = conn.execute(
                f"SELECT COUNT(DISTINCT device_id) FROM stats WHERE {_EKTE_ENHET} AND ts >= DATE('now', '-29 days')"
            ).fetchone()[0]
            exporting_devices_30d = conn.execute(
                "SELECT COUNT(DISTINCT device_id) FROM exports WHERE device_id != '' "
                "AND type IN ('copy_open', 'direct') AND ts >= DATE('now', '-29 days')"
            ).fetchone()[0]

            recent_ips = [
                (row["ip"], row["cnt"])
                for row in conn.execute(
                    "SELECT ip, COUNT(*) as cnt FROM stats GROUP BY ip ORDER BY MAX(ts) DESC LIMIT 10"
                ).fetchall()
            ]

            per_browser = {
                row["browser"]: row["cnt"]
                for row in conn.execute(
                    "SELECT browser, COUNT(*) as cnt FROM stats GROUP BY browser ORDER BY cnt DESC"
                ).fetchall()
            }

            per_os = {
                row["os"]: row["cnt"]
                for row in conn.execute(
                    "SELECT os, COUNT(*) as cnt FROM stats GROUP BY os ORDER BY cnt DESC"
                ).fetchall()
            }

            exports = {
                row["type"]: row["cnt"]
                for row in conn.execute(
                    "SELECT type, COUNT(*) as cnt FROM exports GROUP BY type"
                ).fetchall()
            }

            from datetime import date, timedelta
            today = date.today()
            trend_map = {(today - timedelta(days=i)).isoformat(): 0 for i in range(29, -1, -1)}
            for row in conn.execute(
                "SELECT DATE(ts) as dato, COUNT(*) as cnt FROM stats "
                "WHERE ts >= DATE('now', '-29 days') GROUP BY dato ORDER BY dato"
            ).fetchall():
                d = row["dato"]
                if d in trend_map:
                    trend_map[d] = row["cnt"]
            trend_30d = list(trend_map.items())

            # Unike enheter (device_id fra UUID-cookie) per dag – mer nyttig enn sidevisninger
            unique_map = {(today - timedelta(days=i)).isoformat(): 0 for i in range(29, -1, -1)}
            for row in conn.execute(
                "SELECT DATE(ts) as dato, COUNT(DISTINCT device_id) as cnt FROM stats "
                f"WHERE {_EKTE_ENHET} AND ts >= DATE('now', '-29 days') GROUP BY dato ORDER BY dato"
            ).fetchall():
                d = row["dato"]
                if d in unique_map:
                    unique_map[d] = row["cnt"]
            unique_devices_per_day = list(unique_map.items())

            # Ukentlige unike brukere (device_id, fallback IP) – siste 26 uker, ISO-uke (mandag)
            weeks = 26
            this_monday = today - timedelta(days=today.weekday())
            week_counts = {}
            for row in conn.execute(
                "SELECT DATE(ts, '-' || ((strftime('%w', ts) + 6) % 7) || ' days') AS uke, "
                f"COUNT(DISTINCT CASE WHEN {_EKTE_ENHET} THEN device_id ELSE 'ip:' || ip END) AS cnt "
                f"FROM stats WHERE {_IKKE_ROBOT} AND ip NOT IN ('127.0.0.1', '::1', 'localhost') "
                "AND ts >= DATE('now', '-' || ? || ' days') GROUP BY uke ORDER BY uke",
                (weeks * 7,)
            ).fetchall():
                week_counts[row["uke"]] = row["cnt"]
            unique_users_per_week = [
                ((this_monday - timedelta(weeks=weeks - 1 - i)).isoformat(),
                 week_counts.get((this_monday - timedelta(weeks=weeks - 1 - i)).isoformat(), 0))
                for i in range(weeks)
            ]

            # Eksporter per dag, delt på de to veiene: via Excel-import (kopier til
            # utklippstavla + AOs importside, den tungvinte veien) og direkte fra
            # knappen i appen. Samme 30-dagers vindu som de andre dagsgrafene.
            export_day_map = {
                (today - timedelta(days=i)).isoformat(): {'copy_open': 0, 'direct': 0}
                for i in range(29, -1, -1)
            }
            for row in conn.execute(
                "SELECT DATE(ts) as dato, type, COUNT(*) as cnt FROM exports "
                "WHERE ts >= DATE('now', '-29 days') AND type IN ('copy_open', 'direct') "
                "GROUP BY dato, type ORDER BY dato"
            ).fetchall():
                d = row["dato"]
                if d in export_day_map:
                    export_day_map[d][row["type"]] = row["cnt"]
            exports_per_day = [
                (dato, verdier['copy_open'], verdier['direct'])
                for dato, verdier in export_day_map.items()
            ]

        return {
            "total": total,
            "total_unique_ips": total_unique_ips,
            "total_unique_devices": total_unique_devices,
            "devices_30d": devices_30d,
            "exporting_devices_30d": exporting_devices_30d,
            "recent_ips": recent_ips,
            "per_browser": per_browser,
            "per_os": per_os,
            "exports": exports,
            "trend_30d": trend_30d,
            "unique_devices_per_day": unique_devices_per_day,
            "unique_users_per_week": unique_users_per_week,
            "exports_per_day": exports_per_day,
        }
    except Exception as e:
        logger.warning(f"[SQLite] Feil ved henting av stats: {e}")
        return None


# Initialiser databasen ved import
try:
    init_db()
except Exception as e:
    logger.warning(f"[SQLite] Klarte ikke initialisere database: {e}")
