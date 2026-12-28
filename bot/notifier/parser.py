"""Parse mob spawn, defeat, and server restart announcements.

The game edits a spawn announcement in place when the mob dies: the title
changes from "Mob Spawned!" to "Mob Defeated!" and the description gains a
killer (and optionally damage). Server restart announcements are separate
embeds with one map list per region. Crafted and lobby announcements are never
events.

Unlike the reference parser, unknown mobs, rarities and variants are accepted
and marked with ``known=False`` / ``knownRarity=False`` / ``knownVariant=False``
so new game content is still captured instead of silently dropped.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

# bot/notifier/parser.py -> project root / apps/spawn/data/catalog.json
CATALOG_PATH = (
    Path(__file__).resolve().parents[2] / "apps" / "spawn" / "data" / "catalog.json"
)
RESTART_REGIONS = {"EU", "US", "AS"}


def normalized_name(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", value.lower())


def normalized_slug(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", (value or "").lower()).strip("_")
    return slug or "unknown"


def message_texts(message) -> list[str]:
    texts = [message.content or ""]
    for embed in message.embeds:
        texts.extend([embed.title or "", embed.description or ""])
        for field in embed.fields:
            texts.extend([field.name, field.value])
    return texts


def _clean(text: str, *, keep_underscores: bool) -> str:
    """Drop custom emoji and markdown emphasis that wraps announcement text.

    Killer names are literal game usernames and may contain underscores
    (``@_DNA_``), so death parsing must not strip ``_`` from the text. For
    spawn parsing the historical behaviour (strip all emphasis characters) is
    kept.
    """
    clean = re.sub(r"<a?:\w+:\d+>", " ", text)
    if keep_underscores:
        clean = clean.replace("**", "").replace("`", "").replace("~~", "")
        clean = clean.strip().strip("*~ \t")
    else:
        clean = re.sub(r"[*_`~]", "", clean)
    return clean


def _timestamp(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


class SpawnParser:
    def __init__(self, catalog: dict | None = None) -> None:
        catalog = catalog or json.loads(CATALOG_PATH.read_text())
        self.catalog = catalog
        self.mobs = {normalized_name(m["name"]): m for m in catalog["mobs"]}
        self.rarities = {r["name"].lower(): r for r in catalog["rarities"]}
        self.variants = {v["name"].lower(): v for v in catalog["variants"]}
        # Tolerant patterns: unknown variant / rarity / mob are captured instead
        # of being dropped. Identity words are resolved against the catalog so
        # multi-word mob names are never split as variant/rarity.
        self.announce_pattern = re.compile(
            r"^\s*(?:An?\s+)?(?P<body>[^\n!]+?)\s+has\s+spawned[!.]?\s*$",
            re.IGNORECASE | re.MULTILINE,
        )
        self.death_pattern = re.compile(
            r"^\s*(?:An?\s+)?(?P<body>[^\n!]+?)\s+was\s+defeated(?P<tail>[^\n]*)$",
            re.IGNORECASE | re.MULTILINE,
        )
        self.death_tail = re.compile(
            r"^\s*(?:by\s+(?P<killer>[@＠].+?))?"
            r"(?:\s+with\s+(?P<damage>\d+(?:\.\d+)?)\s*%\s*damage)?"
            r"\s*[!.]?\s*$",
            re.IGNORECASE,
        )
        self.restart_title = re.compile(r"^\s*server\s+restarted\s*[!.]?\s*$", re.IGNORECASE)
        self.restart_count = re.compile(
            r"(\d+)\s+servers?\s+(?:has|have)\s+restarted", re.IGNORECASE
        )

    def _split_identity(self, body: str) -> tuple[str | None, str, str] | None:
        """Split "<Variant> <Rarity> <Mob>" using catalog-known words first."""
        words = body.split()
        if len(words) < 2:
            return None
        first, second = words[0], words[1]
        if first.lower() in self.rarities:
            variant, rarity, mob_words = None, first, words[1:]
        elif second.lower() in self.rarities:
            variant, rarity, mob_words = first, second, words[2:]
        elif first.lower() in self.variants and first.lower() != "normal":
            variant, rarity, mob_words = first, second, words[2:]
        else:
            # Unknown rarity: assume no variant rather than consuming the mob.
            variant, rarity, mob_words = None, first, words[1:]
        mob = " ".join(mob_words).strip()
        if not mob:
            return None
        return variant, rarity, mob

    def _identity(self, variant_raw: str | None, rarity_raw: str, mob_raw: str,
                  message_id: str, created_at: datetime,
                  source_url: str, historical: bool, source: str,
                  channel_id: str, event_type: str) -> dict:
        raw_variant = variant_raw
        variant_key = (raw_variant or "Normal").lower()
        variant = self.variants.get(variant_key)
        if variant is not None:
            variant_slug = variant["slug"]
            variant_name = variant["name"]
            known_variant = True
        else:
            variant_slug = normalized_slug(raw_variant)
            variant_name = raw_variant
            known_variant = False

        raw_rarity = rarity_raw
        rarity = self.rarities.get(raw_rarity.lower())
        if rarity is not None:
            rarity_id = rarity["id"]
            rarity_name = rarity["name"]
            known_rarity = True
        else:
            rarity_id = -1
            rarity_name = raw_rarity
            known_rarity = False

        raw_mob = mob_raw.strip()
        mob = self.mobs.get(normalized_name(raw_mob))
        if mob is not None:
            mob_slug = mob["slug"]
            mob_name = mob["name"]
            known = True
        else:
            mob_slug = normalized_slug(raw_mob)
            mob_name = raw_mob
            known = False

        prefix = "" if variant_slug == "normal" else variant_name + " "
        return {
            "messageId": str(message_id),
            "channelId": str(channel_id or ""),
            "mob": mob_slug,
            "mobName": mob_name,
            "known": known,
            "rarity": rarity_id,
            "rarityName": rarity_name,
            "knownRarity": known_rarity,
            "variant": variant_slug,
            "variantName": variant_name,
            "knownVariant": known_variant,
            "name": f"{prefix}{rarity_name} {mob_name}",
            "createdAt": _timestamp(created_at),
            "historical": historical,
            "source": source,
            "sourceUrl": source_url,
            "type": event_type,
        }

    @staticmethod
    def _identity_key(mob: str, rarity: str, variant: str | None) -> tuple:
        return (
            normalized_slug(mob),
            (rarity or "").lower(),
            (variant or "normal").lower(),
        )

    def parse(self, texts: list[str], *, message_id: str, created_at: datetime,
              source_url: str = "", historical: bool = False,
              source: str = "discord", channel_id: str = "") -> list[dict]:
        events: list[dict] = []
        seen = set()
        for text in texts:
            clean = _clean(text, keep_underscores=False)
            for match in self.announce_pattern.finditer(clean):
                split = self._split_identity(match["body"])
                if split is None:
                    continue
                variant, rarity, mob = split
                identity = self._identity_key(mob, rarity, variant)
                if identity in seen:
                    continue
                seen.add(identity)
                base = self._identity(variant, rarity, mob, message_id, created_at,
                                      source_url, historical, source, channel_id, "spawn")
                events.append({
                    "key": f"{message_id}:{len(events)}", **base,
                    "dead": False, "killedBy": None, "killedAt": None,
                    "damagePct": None,
                })
        return events

    def parse_death(self, texts: list[str], *, message_id: str, created_at: datetime,
                    edited_at: datetime | None = None, source_url: str = "",
                    historical: bool = False, source: str = "discord",
                    channel_id: str = "") -> list[dict]:
        """Parse an in-place "Mob Defeated!" edit of a spawn announcement."""
        events: list[dict] = []
        seen = set()
        for text in texts:
            clean = _clean(text, keep_underscores=True)
            for match in self.death_pattern.finditer(clean):
                tail = self.death_tail.match(match["tail"])
                if tail is None:
                    continue
                split = self._split_identity(match["body"])
                if split is None:
                    continue
                variant, rarity, mob = split
                identity = self._identity_key(mob, rarity, variant)
                if identity in seen:
                    continue
                seen.add(identity)
                base = self._identity(variant, rarity, mob, message_id, created_at,
                                      source_url, historical, source, channel_id, "death")
                killer = None
                if tail["killer"]:
                    killer = tail["killer"].strip().lstrip("@＠").strip() or None
                damage = tail["damage"]
                events.append({
                    "key": f"{message_id}:{len(events)}", **base,
                    "dead": True,
                    "killedBy": killer,
                    "killedAt": _timestamp(edited_at or created_at),
                    "damagePct": float(damage) if damage is not None else None,
                })
        return events

    @staticmethod
    def _restart_maps(value: str) -> list[str]:
        raw = re.sub(r"```[a-z]*", "", value or "", flags=re.IGNORECASE)
        maps: list[str] = []
        for line in re.split(r"[\n,]+", raw):
            name = line.strip().strip("*_`~ ")
            if name and len(name) <= 40 and name not in maps:
                maps.append(name)
        return maps

    def parse_restart(self, texts: list[str], *, message_id: str, created_at: datetime,
                      edited_at: datetime | None = None, source_url: str = "",
                      historical: bool = False, source: str = "discord",
                      channel_id: str = "") -> list[dict]:
        """Parse a "Server Restarted!" embed with per-region map lists."""
        cleaned = [_clean(text, keep_underscores=False) for text in texts]
        if not any(self.restart_title.match(text) for text in cleaned):
            return []

        count = None
        for text in cleaned:
            match = self.restart_count.search(text)
            if match:
                count = int(match.group(1))
                break

        servers: dict[str, list[str]] = {}
        for index, text in enumerate(texts):
            region = text.strip().upper()
            if region not in RESTART_REGIONS or index + 1 >= len(texts):
                continue
            maps = self._restart_maps(texts[index + 1])
            if maps:
                servers[region] = maps
        if not servers:
            return []

        total = sum(len(maps) for maps in servers.values())
        if count is None or count < 1 or count > 10000:
            count = total
        return [{
            "key": f"{message_id}:restart", "messageId": str(message_id),
            "channelId": str(channel_id or ""),
            "type": "restart", "count": count, "servers": servers,
            "createdAt": _timestamp(created_at), "editedAt": _timestamp(edited_at),
            "historical": historical, "source": source, "sourceUrl": source_url,
        }]
